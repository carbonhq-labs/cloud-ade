use super::*;
use anyhow::{bail, ensure, Context};
use std::sync::RwLock;

#[derive(Clone)]
pub(crate) struct Organization {
    session: Arc<Session>,
    profile: Option<String>,
}

struct Session {
    client: reqwest::Client,
    ipv4: RwLock<Option<reqwest::Client>>,
    endpoint: String,
    token: String,
    workspace: String,
    member: String,
    handle: String,
}

static ACTIVE: RwLock<Option<Organization>> = RwLock::new(None);

pub(crate) fn active() -> Option<Organization> {
    ACTIVE.read().unwrap_or_else(|e| e.into_inner()).clone()
}

pub(crate) fn shared_id(id: &str) -> bool {
    id.parse::<u64>().is_ok_and(|n| n >= 1_000_000_000_000)
}

pub(crate) fn for_channel(path: &str) -> Option<Organization> {
    active().filter(|_| !path.starts_with("atoms/"))
}

pub(crate) fn current_message(message: &Message) -> bool {
    for_channel(&message.channel).map(|b| b.scope()) == message.organization
}

fn changed() {
    if let Some(engine) = crate::board::engine() {
        engine.changed([]);
    }
}

/// Only the desktop host can select a Board. The sign-in stays in memory in this server.
pub(crate) fn select(args: Value) -> Result<()> {
    select_at(args, option_env!("VITE_CARBON_CLOUD_URL").unwrap_or_default().trim_end_matches('/'))
}

fn select_at(args: Value, endpoint: &str) -> Result<()> {
    let next = if args["workspace"].is_null() {
        None
    } else {
        ensure!(
            endpoint.starts_with("https://") || endpoint.starts_with("http://127.0.0.1:") || endpoint.starts_with("http://localhost:"),
            "Cloud is not configured."
        );
        let workspace = args["workspace"].as_str().context("Choose an organization.")?;
        let token = args["token"].as_str().context("Sign in again.")?;
        if active().is_some_and(|b| {
            b.session.workspace == workspace
                && b.session.token == token
                && args["member"] == b.session.member
                && args["handle"] == b.session.handle
        }) {
            return Ok(());
        }
        let session = Session {
            client: crate::http().clone(),
            ipv4: RwLock::new(None),
            endpoint: format!("{endpoint}/board"),
            token: token.into(),
            workspace: workspace.into(),
            member: args["member"].as_str().context("Missing member.")?.into(),
            handle: args["handle"].as_str().context("Missing Board handle.")?.into(),
        };
        Some(Organization { session: Arc::new(session), profile: Some(PROFILE.into()) })
    };
    *ACTIVE.write().unwrap_or_else(|e| e.into_inner()) = next.clone();
    crate::board::reconcile();
    crate::board::settle_soon();
    tokio::spawn(crate::automations::resume_board_queue());
    crate::atoms::board::reconcile();
    changed();
    if let Some(board) = next {
        tokio::spawn(async move {
            let mut last = None;
            while board.current() {
                if crate::board::is_off() {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    continue;
                }
                let revision = board.head().await.ok();
                if revision != last {
                    changed();
                    last = revision;
                }
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
        });
    }
    Ok(())
}

impl Session {
    /// Keep a working route with this Board login, leaving the shared HTTP pool alone.
    async fn request(&self, command: &str, mut data: Value) -> Result<Value> {
        data["workspace"] = json!(self.workspace);
        data["expectedMember"] = json!(self.member);
        data["command"] = json!(command);
        let send = async |client: &reqwest::Client| -> reqwest::Result<_> {
            let response = client.post(&self.endpoint).bearer_auth(&self.token).timeout(Duration::from_secs(20)).json(&data).send().await?;
            let ipv6 = response.remote_addr().is_some_and(|peer| peer.is_ipv6());
            Ok((response.status(), response.json::<Value>().await?, ipv6))
        };
        let pinned = self.ipv4.read().unwrap_or_else(|e| e.into_inner()).clone();
        let remember = |client| *self.ipv4.write().unwrap_or_else(|e| e.into_inner()) = client;
        let (mut status, mut body, ipv6) = send(pinned.as_ref().unwrap_or(&self.client)).await.inspect_err(|_| {
            if pinned.is_some() {
                remember(None);
            }
        })?;
        // The Cloud edge refuses an unlisted IP before dispatch. Other failures may follow a committed write.
        let refused_route = status == reqwest::StatusCode::FORBIDDEN && body["message"] == "Cloud request unavailable.";
        if refused_route && pinned.is_some() {
            remember(None);
            (status, body, _) = send(&self.client).await?;
        } else if refused_route && ipv6 {
            let ipv4 = reqwest::Client::builder()
                .local_address(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED))
                .user_agent(concat!("Carbon/", env!("CARGO_PKG_VERSION")))
                .redirect(reqwest::redirect::Policy::none())
                .build()?;
            (status, body, _) = send(&ipv4).await?;
            if status.is_success() {
                remember(Some(ipv4));
            }
        }
        if !status.is_success() {
            let message = body["message"].as_str().unwrap_or("Board unavailable.");
            let code = match (status.as_u16(), message) {
                (409, "Claim lost.") => "claim_lost",
                (401 | 402 | 403 | 429 | 500..=599, _) => "unavailable",
                _ => "refused",
            };
            return Err(refused(BoardError::new(status.as_u16(), code, message)));
        }
        Ok(body)
    }
}

impl Organization {
    fn current(&self) -> bool {
        active().is_some_and(|board| Arc::ptr_eq(&self.session, &board.session))
    }

    /// A new login must restart listeners even when it opens the same Board.
    pub(crate) fn connection(&self) -> usize {
        Arc::as_ptr(&self.session) as usize
    }

    pub(crate) fn scope(&self) -> String {
        format!("{}:{}", self.session.workspace, self.session.member)
    }

    async fn call(&self, command: &str, mut data: Value) -> Result<Value> {
        ensure!(self.current(), "The active organization changed.");
        data["profile"] = json!(self.profile);
        let answer = self.session.request(command, data).await?;
        ensure!(self.current(), "The active organization changed.");
        Ok(answer)
    }

    async fn write(&self, command: &str, data: Value) -> Result<Value> {
        let answer = self.call(command, data).await?;
        changed();
        Ok(answer)
    }

    /// The desktop writes as the member. Local Atom identities never leave this server.
    pub(crate) async fn desktop(mut self, command: &str, args: Value) -> Result<Value> {
        ensure!(args["attachments"].as_array().is_none_or(Vec::is_empty), "Files stay local.");
        self.profile = None;
        let mut answer = self.call(command, args).await?;
        if matches!(command, "board_overview" | "board_channel_move") {
            let atoms = crate::atoms::board::roster().await;
            if let Some(channels) = answer["channels"].as_array_mut() {
                for channel in channels.iter_mut() {
                    channel["followers"] = json!(atoms
                        .iter()
                        .filter(|a| a.enabled && a.follows.iter().any(|c| channel["path"] == *c))
                        .map(|a| &a.id)
                        .collect::<Vec<_>>());
                }
                if let Ok(local) = crate::board::ui::board_overview().await {
                    channels.extend(local["channels"].as_array().into_iter().flatten().filter(|c| c["atomId"].is_string()).cloned());
                }
            }
        }
        if !matches!(
            command,
            "board_overview"
                | "board_feed"
                | "board_thread"
                | "board_tasks"
                | "board_task"
                | "board_inbox"
                | "board_threads"
                | "board_mentions"
                | "board_channel"
                | "board_channel_impact"
        ) {
            changed();
        }
        Ok(answer)
    }

    fn claimed(&self, mut response: Value) -> Result<Claimed> {
        response["task"]["organization"] = json!(self.scope());
        Ok(Claimed { task: read(response["task"].take())?, lease: read(response["claim"].take())? })
    }
}

#[async_trait]
impl Board for Organization {
    fn scope(&self) -> Option<String> {
        Some(self.scope())
    }
    fn principal(&self) -> String {
        format!("cloud:user:{}", self.session.member)
    }
    fn handle(&self) -> String {
        self.session.handle.clone()
    }
    fn as_profile(&self, profile: &str) -> Box<dyn Board> {
        Box::new(Self { profile: Some(profile.into()), ..self.clone() })
    }
    fn as_owner(&self) -> Box<dyn Board> {
        Box::new(Self { profile: None, ..self.clone() })
    }
    async fn channel_exists(&self, path: &str) -> Result<bool> {
        Ok(self.call("board_channel", json!({"channel": path})).await?["exists"] == true)
    }
    async fn create_private_channel(&self, _: &str) -> Result<()> {
        bail!("Private channels stay local.")
    }
    async fn may_be_private(&self, _: &str) -> Result<bool> {
        Ok(false)
    }
    async fn readers(&self, path: &str) -> Result<Vec<String>> {
        read(self.call("board_channel", json!({"channel":path})).await?["others"].take())
    }
    async fn channels(&self, archived: bool) -> Result<Value> {
        self.call("board_list", json!({"archived":archived})).await
    }
    async fn archive_channel(&self, path: &str) -> Result<Value> {
        self.write("board_archive_channel", json!({"path":path})).await
    }
    async fn restore_channel(&self, path: &str) -> Result<Value> {
        self.write("board_restore_channel", json!({"path":path})).await
    }
    async fn delete_channel(&self, path: &str) -> Result<Value> {
        self.write("board_delete_channel", json!({"path":path})).await
    }
    async fn head(&self) -> Result<String> {
        Ok(self.call("board_revision", json!({})).await?["revision"].as_u64().context("Missing revision.")?.to_string())
    }
    async fn generation(&self) -> Result<Option<String>> {
        Ok(Some(format!("org:{}", self.scope())))
    }
    async fn follow(&self, path: &str, filters: &Filters, after: &str) -> Result<Follow> {
        let (tx, events) = mpsc::channel(64);
        let board = self.clone();
        let path = path.to_owned();
        let filters = filters.clone();
        let mut cursor = after.to_owned();
        let task = tokio::spawn(async move {
            loop {
                let page = match board.call("board_events", json!({"channel":path,"after":cursor})).await {
                    Ok(page) => page,
                    Err(error) => {
                        let _ = tx.send(Err(error)).await;
                        break;
                    }
                };
                for row in page["events"].as_array().into_iter().flatten() {
                    let msg = &row["message"];
                    if !filters
                        .labels
                        .iter()
                        .all(|(k, v)| v.split('|').any(|value| msg["labels"][k] == value || row["inherited"][k] == value))
                    {
                        continue;
                    }
                    if let Some(mention) = &filters.mention {
                        let name = if mention == "me" { &board.session.handle } else { mention };
                        let text = msg["text"].as_str().unwrap_or_default();
                        let name = name.trim_start_matches('@').to_lowercase();
                        if !crate::board::blocks::mentions(text).iter().any(|token| {
                            token == &name
                                || (mention != "me" && token.starts_with(&format!("{name}/")))
                                || (mention == "me" && token == &board.principal().to_lowercase())
                        }) {
                            continue;
                        }
                    }
                    let mut event = row.clone();
                    event["message"]["organization"] = json!(board.scope());
                    event["message"]["boardRevision"] = row["cursor"].clone();
                    if tx.send(read(event)).await.is_err() {
                        return;
                    }
                }
                cursor = page["cursor"].as_str().unwrap_or(&cursor).into();
                if page["events"].as_array().is_none_or(|rows| rows.len() < 100) {
                    tokio::time::sleep(Duration::from_secs(4)).await;
                }
            }
        });
        Ok(Follow { events, _task: Aborts(task) })
    }

    async fn post(&self, channel: &str, text: &str, labels: &BTreeMap<String, String>, key: &str) -> Result<Message> {
        Ok(self.publish(Publish::Post { channel, labels }, text, &[], key).await?.0)
    }
    async fn reply(&self, id: &str, text: &str, key: &str) -> Result<Message> {
        Ok(self.publish(Publish::Reply { id }, text, &[], key).await?.0)
    }
    async fn edit(&self, _: &str, _: &str) -> Result<()> {
        bail!("Private cards stay local.")
    }
    async fn thread(&self, id: &str) -> Result<Thread> {
        read(self.call("board_history", json!({"id":id})).await?)
    }
    async fn reply_profiles_before(&self, id: &str) -> Result<BTreeSet<String>> {
        let thread = self.thread(id).await?;
        Ok(thread
            .replies
            .into_iter()
            .take_while(|r| r.id != id)
            .filter(|r| r.by.principal == self.principal())
            .filter_map(|r| r.by.profile)
            .collect())
    }
    async fn threads(&self, channel: &str, limit: usize) -> Result<Value> {
        self.call("board_roots", json!({"channel":channel, "limit":limit})).await
    }
    async fn create_task(&self, channel: &str, text: &str, labels: &BTreeMap<String, String>, key: &str) -> Result<Message> {
        Ok(self.publish(Publish::Task { channel, labels }, text, &[], key).await?.0)
    }
    async fn claim(&self, id: &str) -> Result<Claimed> {
        self.claimed(self.write("board_claim", json!({"id":id})).await?)
    }
    async fn claim_ready(&self, path: &str, labels: &[(String, String)], wait: Duration) -> Result<Option<Claimed>> {
        let labels: BTreeMap<_, _> = labels.iter().cloned().collect();
        let result = self.call("board_claim_ready", json!({"channel": path,"labels":labels})).await?;
        if result["task"].is_null() {
            tokio::time::sleep(wait.min(Duration::from_secs(5))).await;
            return Ok(None);
        }
        changed();
        self.claimed(result).map(Some)
    }
    async fn renew(&self, id: &str, lease: &Lease) -> Result<()> {
        self.call("board_renew", json!({"id":id,"lease":lease})).await?;
        Ok(())
    }
    async fn complete(&self, id: &str, lease: &Lease, result: &str) -> Result<()> {
        self.settle(id, lease, "", None, Outcome::Complete(result)).await.map(drop)
    }
    async fn hold(&self, id: &str, lease: &Lease, reason: &str) -> Result<()> {
        self.settle(id, lease, "", None, Outcome::Hold(reason)).await.map(drop)
    }
    async fn release(&self, id: &str, lease: &Lease) -> Result<()> {
        self.settle(id, lease, "", None, Outcome::Release).await.map(drop)
    }
    async fn settle(&self, id: &str, lease: &Lease, key: &str, reply: Option<&str>, outcome: Outcome<'_>) -> Result<Option<Message>> {
        let (outcome, note) = match outcome {
            Outcome::Hold(s) => ("hold", s),
            Outcome::Complete(s) => ("complete", s),
            Outcome::Release => ("release", ""),
        };
        let data = json!({"id":id,"lease":lease,"key":(!key.is_empty()).then_some(key),"reply":reply,"outcome":outcome,"note":note});
        read(self.write("board_settle", data).await?["reply"].take())
    }
    async fn lift_hold(&self, id: &str, reason: &str) -> Result<bool> {
        Ok(self.write("board_retry_task", json!({"id":id,"reason":reason})).await?["lifted"] == true)
    }
    async fn attach(&self, _: &std::path::Path) -> Result<BoardFile> {
        bail!("Files stay local.")
    }
    async fn save_attachment(&self, _: &str, _: &std::path::Path) -> Result<()> {
        bail!("Files stay local.")
    }
    async fn discard(&self, _: &str) -> Result<()> {
        Ok(())
    }
    async fn publish(&self, to: Publish<'_>, text: &str, attachments: &[String], key: &str) -> Result<(Message, Vec<Value>)> {
        ensure!(attachments.is_empty(), "Files stay local.");
        let (command, mut args) = match to {
            Publish::Post { channel, labels } | Publish::Task { channel, labels } => {
                ("board_post", json!({"channel":channel,"labels":labels,"task":matches!(to,Publish::Task {..})}))
            }
            Publish::Reply { id } => ("board_reply", json!({"id":id})),
        };
        args["key"] = json!(key);
        args["text"] = json!(text);
        Ok((read(self.write(command, args).await?["message"].take())?, vec![]))
    }
    async fn posted(&self, key: &str) -> Result<Option<Message>> {
        read(self.call("board_lookup", json!({"key":key})).await?["message"].take())
    }
}

/// Only Board operations can reach Cloud. Private Atom channels, cards and local settings stay here.
pub(crate) async fn route(command: &str, args: &Value) -> Option<Result<Value>> {
    if !matches!(
        command,
        "board_overview"
            | "board_channel"
            | "board_channel_move"
            | "board_create_channel"
            | "board_channel_impact"
            | "board_archive_channel"
            | "board_restore_channel"
            | "board_delete_channel"
            | "board_post"
            | "board_reply"
            | "board_react"
            | "board_mark_read"
            | "board_set_thread_settled"
            | "board_make_task"
            | "board_thread"
            | "board_tasks"
            | "board_task"
            | "board_feed"
            | "board_threads"
            | "board_mentions"
            | "board_inbox"
            | "board_claim"
            | "board_finish_task"
            | "board_reopen_task"
            | "board_release_task"
            | "board_retry_task"
    ) {
        return None;
    }
    if crate::board::is_off() {
        return None;
    }
    let board = active();
    if let Some(scope) = args["boardScope"].as_str() {
        if board.as_ref().map(Organization::scope).as_deref().unwrap_or("") != scope {
            return Some(Err(anyhow::anyhow!("The active Board changed. Reopen Board.")));
        }
    }
    let board = board?;
    if command == "board_retry_task" && args["id"].as_str().is_some_and(|id| id.parse::<u64>().is_err()) {
        return None;
    }
    if command != "board_create_channel"
        && ["channel", "path"].iter().any(|key| args[*key].as_str().is_some_and(|s| s.starts_with("atoms/")))
    {
        return None;
    }
    if let Some(id) = ["id", "upTo", "fromPostId"].iter().filter_map(|key| args[*key].as_str()).find(|id| !shared_id(id)) {
        let local = crate::board::board().ok()?;
        if local.thread(id).await.is_ok_and(|t| t.message.channel.starts_with("atoms/")) {
            return None;
        }
        return Some(Err(anyhow::anyhow!("This post belongs to another Board.")));
    }
    Some(board.desktop(command, args.clone()).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use carbon_proto::{BoardAction, BoardRequest};
    use std::process::Stdio;
    use tokio::{
        io::{AsyncBufReadExt, BufReader},
        process::Command,
    };

    #[tokio::test]
    async fn board_uses_ipv4_after_an_ipv6_edge_refusal_only() -> Result<()> {
        use axum::{http::StatusCode, routing::post, Json, Router};
        use tokio::net::TcpListener;

        let v6 = TcpListener::bind("[::1]:0").await?;
        let addr = v6.local_addr()?;
        let v4 = TcpListener::bind(("127.0.0.1", addr.port())).await?;
        let primary = Router::new().route(
            "/board",
            post(|Json(data): Json<Value>| async move {
                let (status, message) = match data["command"].as_str() {
                    Some("board_overview" | "board_mark_read" | "board_revision") => return (StatusCode::OK, Json(json!("ipv6"))),
                    Some("board_inbox") => (StatusCode::FORBIDDEN, "Cloud request unavailable."),
                    Some("board_reply") => (StatusCode::BAD_GATEWAY, "Cloud request unavailable."),
                    _ => (StatusCode::FORBIDDEN, "Account changed."),
                };
                (status, Json(json!({ "message": message })))
            }),
        );
        let fallback = Router::new().route(
            "/board",
            post(|Json(data): Json<Value>| async move {
                match data["command"].as_str() {
                    Some("board_overview") => (StatusCode::FORBIDDEN, Json(json!({"message":"Cloud request unavailable."}))),
                    Some("board_mark_read") => std::future::pending().await,
                    _ => (StatusCode::OK, Json(data)),
                }
            }),
        );
        tokio::spawn(async move { axum::serve(v6, primary).await });
        tokio::spawn(async move { axum::serve(v4, fallback).await });

        crate::http();
        let session = Session {
            client: reqwest::Client::builder().resolve("localhost", addr).build()?,
            ipv4: RwLock::new(None),
            endpoint: format!("http://localhost:{}/board", addr.port()),
            token: "test".into(),
            workspace: "workspace".into(),
            member: "member".into(),
            handle: String::new(),
        };
        let error = session.request("board_post", json!({})).await.unwrap_err();
        assert_eq!(error.downcast_ref::<BoardError>().unwrap().message, "Account changed.");
        let error = session.request("board_reply", json!({})).await.unwrap_err();
        assert_eq!(error.downcast_ref::<BoardError>().unwrap().status, 502);
        let inbox = session.request("board_inbox", json!({})).await?;
        assert_eq!(inbox, json!({"command":"board_inbox","workspace":"workspace","expectedMember":"member"}));
        assert_eq!(session.request("board_list", json!({})).await?["command"], "board_list");
        assert_eq!(session.request("board_overview", json!({})).await?, "ipv6");
        session.request("board_inbox", json!({})).await?;
        tokio::time::pause();
        let error = session.request("board_mark_read", json!({})).await.unwrap_err();
        tokio::time::resume();
        assert!(error.downcast_ref::<reqwest::Error>().unwrap().is_timeout());
        assert_eq!(session.request("board_revision", json!({})).await?, "ipv6");
        Ok(())
    }

    #[tokio::test]
    #[ignore = "Runs an isolated server with the Node 24 Cloud fixture. Run this test alone."]
    async fn organization_clients_share_one_board() -> Result<()> {
        let home = std::env::temp_dir().join(format!("board-{}", uuid::Uuid::now_v7()));
        let mut fixture = Command::new("node")
            .current_dir("../../cloud")
            .arg("fixture-board.mjs")
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let mut lines = BufReader::new(fixture.stdout.take().unwrap()).lines();
        let data: Value = serde_json::from_str(&lines.next_line().await?.context("Cloud did not start.")?)?;
        let endpoint = data["endpoint"].as_str().unwrap();
        let sink = crate::sink::Sink::new(|_, _| {});
        crate::board::start(&home, sink.clone(), true).await?;
        crate::atoms::start(&home, sink).await?;
        let local = crate::board::board()?;
        local.create_private_channel("general").await?;
        local.post("general", "local only", &BTreeMap::new(), "private").await?;
        let mut args = data["member"].clone();
        args["workspace"] = data["workspace"].clone();
        select_at(args, endpoint)?;
        let board = active().unwrap();
        let owner = Session {
            client: crate::http().clone(),
            ipv4: RwLock::new(None),
            endpoint: format!("{endpoint}/board"),
            token: data["owner"]["token"].as_str().unwrap().into(),
            workspace: board.session.workspace.clone(),
            member: data["owner"]["member"].as_str().unwrap().into(),
            handle: String::new(),
        };
        let empty = route("board_feed", &json!({"channel":"general"})).await.unwrap()?;
        assert_eq!(empty["posts"], json!([]));
        assert!(for_channel("atoms/private").is_none());
        assert!(route("board_thread", &json!({"id":"1"})).await.unwrap().is_err());
        assert!(route("board_post", &json!({"boardScope":"wrong","channel":"general","text":"late"})).await.unwrap().is_err());
        let cursor = board.head().await?;
        let root = owner.request("board_post", json!({"channel":"general","text":"@tester please check","labels":{"area":"web"}})).await?;
        let id = root["id"].as_str().unwrap();
        let filters = Filters { labels: vec![("area".into(), "app|web".into())], mention: Some("tester".into()) };
        let mut stream = board.follow("general", &filters, &cursor).await?;
        let event = tokio::time::timeout(Duration::from_secs(8), stream.events.recv()).await?.unwrap()?;
        assert_eq!(event.message.unwrap().id, id);
        let cli = |action| crate::atoms::board::request(BoardRequest { session_id: None, action });
        assert_eq!(cli(BoardAction::Read { target: "general".into(), limit: None }).await?["threads"][0]["message"]["id"], id);
        let atom = board.as_profile("tester");
        let reply = atom.reply(id, "Checked", "test-reply").await?;
        assert_eq!(atom.reply(id, "Checked", "test-reply").await?.id, reply.id);
        let thread = owner.request("board_thread", json!({"id":id})).await?;
        assert_eq!(thread["replies"][0]["author"]["name"], "tester");
        assert_eq!(thread["replies"].as_array().unwrap().len(), 1);
        let task =
            cli(BoardAction::TaskCreate { channel: "general".into(), text: "Run checks".into(), labels: vec![], attachments: vec![] })
                .await?;
        let claim = board.claim_ready("general", &[], Duration::ZERO).await?.unwrap();
        assert_eq!(task["task"]["id"], claim.task.id);
        assert!(atom.claim(&claim.task.id).await.is_err());
        board.renew(&claim.task.id, &claim.lease).await?;
        let result = board.settle(&claim.task.id, &claim.lease, "run-1", Some("Passed"), Outcome::Complete("Done")).await?;
        assert_eq!(result.unwrap().text, "Passed");
        assert_eq!(owner.request("board_tasks", json!({})).await?[0]["state"], "done");
        select(json!({"workspace":null}))?;
        assert!(atom.reply(id, "Stale", "late").await.is_err());
        assert_eq!(local.threads("general", 10).await?["threads"].as_array().unwrap().len(), 1);
        drop(fixture.stdin.take());
        fixture.wait().await?;
        std::fs::remove_dir_all(home)?;
        Ok(())
    }
}
