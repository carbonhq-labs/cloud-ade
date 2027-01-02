use std::process::Stdio;

use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
};

use super::*;

/// Libraries that are in use besides the active one, as no more than one is outside tests.
pub(super) static ALSO: Mutex<Vec<Arc<Library>>> = Mutex::new(Vec::new());

const PNG: &[u8] = b"\x89PNG\r\n\x1a\nnot much of a picture";

async fn ask(library: &Arc<Library>, command: &str, args: Value) -> Result<Value, String> {
    Ok(run(library, command, args, library.sink.clone(), None).await?)
}

#[test]
fn a_title_becomes_a_safe_file_name() {
    assert_eq!(file_name("Q3 / launch: plan"), "Q3 - launch- plan");
    assert_eq!(file_name("../.."), "-----");
    assert_eq!(file_name("  "), "Untitled");
    assert!(file_name(&"é".repeat(300)).len() <= 100);
}

#[test]
fn rooms_are_asked_for_the_way_the_service_counts_them() {
    let form = include_str!("../../../cloud/pageForm.mjs");
    assert!(form.contains(&format!("export const pageVersion = {};", live::ROOMS)));
}

/// The Node 24 Cloud fixture: a workspace with an owner and a member.
struct Cloud {
    process: tokio::process::Child,
    data: Value,
}

impl Cloud {
    async fn start() -> Self {
        let mut process = Command::new("node")
            .current_dir("../../cloud")
            .arg("fixture-board.mjs")
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(process.stdout.take().unwrap()).lines();
        let data = serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
        Self { process, data }
    }

    fn endpoint(&self) -> String {
        text(&self.data["endpoint"])
    }

    fn person(&self, who: &str, home: PathBuf, endpoint: &str) -> Arc<Library> {
        let (token, member) = (text(&self.data[who]["token"]), text(&self.data[who]["member"]));
        Arc::new(Library::new(endpoint, token, text(&self.data["workspace"]), member, &home, Sink::new(|_, _| {})).unwrap())
    }
}

fn text(value: &Value) -> String {
    value.as_str().unwrap().to_owned()
}

fn own_home() -> PathBuf {
    let home = std::env::temp_dir().join(format!("spaces-{}", uuid::Uuid::now_v7()));
    std::env::set_var("CARBON_HOME", &home);
    home
}

/// What happens to the next request with this command on its way to the service.
#[derive(Clone, Copy, PartialEq)]
enum Fault {
    NeverSent,
    ReplyLost,
    ProxyRefuses,
}

type Faults = Arc<Mutex<Vec<(&'static str, Fault)>>>;

/// Passes requests on to the service, except for the ones that are to go wrong.
async fn unreliable(endpoint: String) -> (String, Faults) {
    let faults = Faults::default();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let plan = faults.clone();
    tokio::spawn(async move {
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            let (endpoint, plan) = (endpoint.clone(), plan.clone());
            tokio::spawn(async move {
                let mut stream = BufReader::new(stream);
                let (mut first, mut headers, mut length) = (String::new(), Vec::new(), 0);
                stream.read_line(&mut first).await.unwrap();
                loop {
                    let mut line = String::new();
                    if stream.read_line(&mut line).await.unwrap() <= 2 {
                        break;
                    }
                    let (name, value) = line.trim().split_once(": ").unwrap();
                    match name.to_lowercase().as_str() {
                        "content-length" => length = value.parse().unwrap(),
                        "host" => {}
                        _ => headers.push((name.to_owned(), value.to_owned())),
                    }
                }
                let mut body = vec![0; length];
                stream.read_exact(&mut body).await.unwrap();
                let command = serde_json::from_slice::<Value>(&body).ok().and_then(|v| v["command"].as_str().map(str::to_owned));
                let fault = {
                    let mut plan = plan.lock().unwrap();
                    plan.iter().position(|(name, _)| Some(*name) == command.as_deref()).map(|at| plan.remove(at).1)
                };
                let (status, answer) = match fault {
                    Some(Fault::NeverSent) => return,
                    Some(Fault::ProxyRefuses) => (403, b"<html>Blocked</html>".to_vec()),
                    _ => {
                        let mut words = first.split(' ');
                        let method = words.next().unwrap().parse().unwrap();
                        let mut request = crate::http().request(method, format!("{endpoint}{}", words.next().unwrap())).body(body);
                        for (name, value) in headers {
                            request = request.header(name, value);
                        }
                        let answer = request.send().await.unwrap();
                        (answer.status().as_u16(), answer.bytes().await.unwrap().to_vec())
                    }
                };
                if fault == Some(Fault::ReplyLost) {
                    return;
                }
                let head = format!("HTTP/1.1 {status} OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", answer.len());
                stream.write_all(head.as_bytes()).await.unwrap();
                stream.write_all(&answer).await.unwrap();
                stream.shutdown().await.unwrap();
            });
        }
    });
    (address, faults)
}

#[tokio::test]
#[ignore = "Runs the Node 24 Cloud fixture with a home of its own. Run this test alone."]
async fn a_move_cut_short_loses_nothing_and_sends_nothing_twice() {
    let home = own_home();
    let cloud = Cloud::start().await;
    let (address, faults) = unreliable(cloud.endpoint()).await;
    let member = cloud.person("member", home.clone(), &address);
    let fail = |plan: &[(&'static str, Fault)]| *faults.lock().unwrap() = plan.to_vec();
    let store = PagesStore::open().await.unwrap();
    let titles = async || {
        let items = ask(&member, "items", json!({})).await.unwrap();
        items["items"].as_array().unwrap().iter().map(|item| text(&item["title"])).collect::<Vec<_>>()
    };
    let page = store.create("Plan".into(), "One".into(), vec![]).await.unwrap();
    let picture = uuid::Uuid::now_v7().to_string();
    store.write_asset(&page.id, "shot.png".into(), &picture, 0, STANDARD.encode(PNG), true).await.unwrap();
    let link = format!("![Shot](carbon-asset://{}/{picture})", page.id);
    store.edit(&page.id, page.revision, super::super::Edit { markdown: Some(link.clone()), ..Default::default() }).await.unwrap();
    let id = json!({ "id": page.id });
    let move_page = json!({ "kind": "page", "id": page.id });

    // The workspace took it, and only the answer was lost.
    fail(&[("publish", Fault::ReplyLost)]);
    assert!(ask(&member, "move_in", move_page.clone()).await.is_err());
    assert!(store.read(&page.id).await.is_ok());
    ask(&member, "move_in", move_page.clone()).await.unwrap();
    assert!(store.read(&page.id).await.is_err());
    assert_eq!(titles().await, ["Plan"]);

    // Taken out, with the answer lost: asked again, the service says it is gone.
    fail(&[("remove", Fault::ReplyLost)]);
    ask(&member, "move_out", id.clone()).await.unwrap();
    assert_eq!(store.read(&page.id).await.unwrap().markdown, link);
    assert!(titles().await.is_empty());
    ask(&member, "move_in", move_page.clone()).await.unwrap();

    // Nobody can say whether it left, so the copy stays, and trying again finishes the same move.
    fail(&[("remove", Fault::ReplyLost), ("remove", Fault::NeverSent), ("remove", Fault::NeverSent)]);
    let unsure = ask(&member, "move_out", id.clone()).await.unwrap_err();
    assert!(unsure.contains("couldn’t confirm"), "{unsure}");
    assert_eq!(store.read(&page.id).await.unwrap().markdown, link);
    ask(&member, "move_in", move_page.clone()).await.unwrap();
    fail(&[("remove", Fault::NeverSent), ("remove", Fault::NeverSent), ("remove", Fault::NeverSent)]);
    assert!(ask(&member, "move_out", id.clone()).await.is_err());
    assert_eq!(titles().await, ["Plan"]);
    assert_eq!(ask(&member, "move_out", id.clone()).await.unwrap(), id);
    assert!(titles().await.is_empty());
    assert_eq!(store.list(None, None, false).await.unwrap().len(), 1);

    // A copy is its own Page with its own picture, so both can go in.
    ask(&member, "move_in", move_page.clone()).await.unwrap();
    let copy = text(&ask(&member, "move_out", json!({ "id": page.id, "keep": true })).await.unwrap()["id"]);
    assert_ne!(copy, page.id);
    let asset = store.list_assets(&copy).await.unwrap().remove(0);
    assert_ne!(asset.id, picture);
    assert_eq!(store.read(&copy).await.unwrap().markdown, format!("![Shot]({})", asset.url));
    ask(&member, "move_in", json!({ "kind": "page", "id": copy })).await.unwrap();
    assert_eq!(titles().await, ["Plan", "Plan"]);

    // Personal uses the id for something else by now, so what comes back takes a new one.
    store.bring_back(&member.item(&copy).await.map_err(String::from).unwrap(), &copy, "Mine".into(), &[]).await.unwrap();
    let pages = store.list(None, None, false).await.unwrap().len();
    fail(&[("remove", Fault::NeverSent), ("remove", Fault::NeverSent), ("remove", Fault::NeverSent)]);
    assert!(ask(&member, "move_out", json!({ "id": copy })).await.is_err());
    let back = text(&ask(&member, "move_out", json!({ "id": copy })).await.unwrap()["id"]);
    assert_ne!(back, copy);
    assert_eq!(store.list(None, None, false).await.unwrap().len(), pages + 1);
    assert_eq!(store.read(&copy).await.unwrap().markdown, "Mine");

    // An image sent twice after a lost answer is there once, and the same going back.
    let kept = home.join("logo.png");
    std::fs::write(&kept, PNG).unwrap();
    let path = store.adopt(images::UPLOADS, &uuid::Uuid::now_v7().to_string(), "logo.png", &kept).await.unwrap();
    let image = json!({ "kind": "image", "path": path, "name": "logo.png" });
    fail(&[("publish", Fault::ReplyLost)]);
    assert!(ask(&member, "move_in", image.clone()).await.is_err());
    let moved = ask(&member, "move_in", image).await.unwrap();
    assert_eq!(titles().await.iter().filter(|title| *title == "logo.png").count(), 1);
    fail(&[("remove", Fault::NeverSent), ("remove", Fault::NeverSent), ("remove", Fault::NeverSent)]);
    for attempt in 0..2 {
        let out = ask(&member, "move_out", json!({ "id": moved["id"] })).await;
        assert_eq!(out.is_ok(), attempt == 1);
        assert_eq!(store.asset_ids(images::UPLOADS).await.unwrap().len(), 1);
    }

    // A proxy's own refusal takes nothing from this computer. The service's does.
    ask(&member, "read_page", id.clone()).await.unwrap();
    let copies = member.cache.join("items");
    fail(&[("head", Fault::ProxyRefuses)]);
    member.look().await;
    assert_eq!((copies.exists(), ask(&member, "state", json!({})).await.unwrap()["refused"].clone()), (true, json!(false)));
    std::fs::remove_dir_all(home).unwrap();
}

#[tokio::test]
#[ignore = "Runs the Node 24 Cloud fixture with a home of its own. Run this test alone."]
async fn two_people_share_a_workspace() {
    let home = own_home();
    let mut cloud = Cloud::start().await;
    let person = |who: &str, home: PathBuf| cloud.person(who, home, &cloud.endpoint());
    // The member's home is this process's own, so moves go in and out of it.
    let (owner, member) = (person("owner", home.join("other")), person("member", home.clone()));
    let sink = member.sink.clone();

    // A Personal page with a picture moves in, and its image opens for somebody else.
    let store = PagesStore::open().await.unwrap();
    let local = store.create("Launch".into(), "One\n\nTwo".into(), vec!["/repo/a".into()]).await.unwrap();
    let picture = uuid::Uuid::now_v7().to_string();
    store.write_asset(&local.id, "shot.png".into(), &picture, 0, STANDARD.encode(PNG), true).await.unwrap();
    ask(&member, "move_in", json!({ "kind": "page", "id": local.id })).await.unwrap();
    assert!(store.read(&local.id).await.is_err());
    assert!(!store.assets.join(&local.id).exists());
    let pages = ask(&owner, "list_pages", json!({})).await.unwrap();
    assert_eq!((&pages[0]["title"], &pages[0]["shared"]["creatorName"]), (&json!("Launch"), &json!("member")));
    let assets = ask(&owner, "list_page_assets", json!({ "id": local.id })).await.unwrap();
    assert_eq!(assets[0]["url"], format!("carbon-asset://{}/{picture}", local.id));
    let file = owner.files_of(&local.id).await.map_err(String::from).unwrap().remove(0);
    assert_eq!(std::fs::read(owner.fetch(&file).await.map_err(String::from).unwrap()).unwrap(), PNG);

    // Both edit: the later one is refused rather than written over, and sees what changed.
    let first = pages[0]["revision"].as_u64().unwrap();
    let update = |revision: u64, body: &str| json!({ "id": local.id, "revision": revision, "markdown": body });
    assert_eq!(ask(&owner, "update_page", update(first, "One!\n\nTwo")).await.unwrap()["revision"], first + 1);
    let refused = ask(&member, "update_page", update(first, "One?\n\nTwo")).await.unwrap_err();
    assert!(refused.contains("Revision conflict"), "{refused}");
    assert_eq!(ask(&member, "read_page", json!({ "id": local.id })).await.unwrap()["markdown"], "One!\n\nTwo");
    assert_eq!(ask(&member, "page_history", json!({ "id": local.id })).await.unwrap().as_array().unwrap().len(), 2);

    // It comes back with the edit, its projects and its picture, on a revision its history has not used.
    ask(&member, "move_out", json!({ "id": local.id })).await.unwrap();
    let back = store.read(&local.id).await.unwrap();
    assert_eq!((back.markdown.as_str(), back.revision, back.project_paths.len()), ("One!\n\nTwo", 2, 1));
    assert_eq!(store.list_assets(&local.id).await.unwrap()[0].id, picture);
    member.look().await;
    assert_eq!(ask(&member, "list_pages", json!({})).await.unwrap(), json!([]));

    // Only who made it, or someone who runs the workspace, takes it away.
    let made = ask(&owner, "create_page", json!({ "title": "Plan", "markdown": "Text" })).await.unwrap();
    let id = text(&made["id"]);
    assert!(ask(&member, "move_out", json!({ "id": id })).await.is_err());
    assert!(ask(&member, "set_page_trashed", json!({ "id": id, "trashed": true })).await.is_err());
    let copy = ask(&member, "move_out", json!({ "id": id, "keep": true })).await.unwrap();
    assert_eq!(store.read(&text(&copy["id"])).await.unwrap().title, "Plan");

    // A file larger than one piece, read from its middle first as a player does.
    let big = home.join("clip.bin");
    let bytes: Vec<u8> = (0..PIECE + 1000).map(|n| (n % 251) as u8).collect();
    std::fs::write(&big, &bytes).unwrap();
    let video = member.add_file(&uuid::Uuid::now_v7().to_string(), "video", "Clip", "Clip.mp4", &big, json!({ "durationMs": 5 })).await;
    let video = video.map_err(String::from).unwrap();
    let file = owner.files_of(&video.id).await.map_err(String::from).unwrap().remove(0);
    let part = owner.pieces(&file, PIECE + 10, 20).await.map_err(String::from).unwrap();
    assert_eq!(std::fs::read(&part).unwrap()[PIECE as usize..], bytes[PIECE as usize..]);
    assert_eq!(part.extension().unwrap(), "part");
    let whole = owner.fetch(&file).await.map_err(String::from).unwrap();
    assert_eq!(std::fs::read(whole).unwrap(), bytes);

    // With the service gone, what was opened stays readable and nothing claims to be saved.
    ask(&member, "read_page", json!({ "id": id })).await.unwrap();
    ask(&member, "items", json!({})).await.unwrap();
    let again = person("member", home.clone());
    drop(cloud.process.stdin.take());
    cloud.process.wait().await.unwrap();
    assert_eq!(ask(&again, "read_page", json!({ "id": id })).await.unwrap()["markdown"], "Text");
    assert_eq!(ask(&again, "list_pages", json!({ "query": "plan" })).await.unwrap().as_array().unwrap().len(), 1);
    let lost = ask(&again, "update_page", json!({ "id": id, "revision": 1, "markdown": "Later" })).await.unwrap_err();
    assert!(lost.contains("can’t reach"), "{lost}");
    assert_eq!(ask(&again, "state", json!({})).await.unwrap()["online"], false);

    // Losing access takes the copies with it.
    again.clear().await;
    assert!(ask(&again, "read_page", json!({ "id": id })).await.is_err());
    drop(sink);
    std::fs::remove_dir_all(home).unwrap();
}

#[tokio::test]
#[ignore = "Runs the Node 24 Cloud fixture with a home of its own. Run this test alone."]
async fn an_open_page_hears_others_and_connects_again() {
    let home = own_home();
    let cloud = Cloud::start().await;
    let endpoint = cloud.endpoint();
    let owner = cloud.person("owner", home.join("other"), &endpoint);
    let (heard, mut events) = tokio::sync::mpsc::unbounded_channel();
    let sink = Sink::new(move |event, payload| {
        if event == "space_live" {
            let _ = heard.send(payload);
        }
    });
    let member = &cloud.data["member"];
    let session = json!({ "workspace": cloud.data["workspace"], "member": member["member"], "token": member["token"] });
    select_at(session, sink, &endpoint, &home).unwrap();
    let library = active().unwrap();
    let mut until = async |what: &str, holds: &dyn Fn(&Value) -> bool| loop {
        let event = tokio::time::timeout(Duration::from_secs(20), events.recv()).await.unwrap_or_else(|_| panic!("never heard: {what}")).unwrap();
        if holds(&event) {
            return event;
        }
    };

    let page = ask(&owner, "create_page", json!({ "title": "Plan", "markdown": "One\n\nTwo" })).await.unwrap();
    let say = |messages: Value| json!({ "version": 1, "messages": messages });
    assert_eq!(ask(&library, "live", say(json!([]))).await.unwrap()["connection"], Value::Null);
    let first = until("the connection", &|e| e["up"] == true).await["connection"].clone();
    let enter = json!({ "t": "enter", "item": page["id"], "seat": uuid::Uuid::new_v4().to_string() });
    assert_eq!(ask(&library, "live", say(json!([enter]))).await.unwrap()["connection"], first);
    let room = until("the room", &|e| e["message"]["t"] == "room").await;
    assert_eq!((&room["connection"], &room["message"]["form"]), (&first, &json!("rich")));

    // An agent of the owner's writes, and the page that is open hears it under the agent's name.
    let write = json!({ "id": page["id"], "revision": 1, "markdown": "One\n\nTwo, by an agent" });
    run(&owner, "update_page", write, owner.sink.clone(), Some("Claude")).await.map_err(String::from).unwrap();
    let here = until("the agent", &|e| e["message"]["t"] == "here").await;
    assert_eq!((&here["message"]["agent"], &here["message"]["name"]), (&json!("Claude"), &json!("owner")));
    until("its edit", &|e| e["message"]["t"] == "edit").await;

    // An app too old for this workspace is told so, and keeps trying no faster than it should.
    ACTIVE.write().unwrap().take();
    until("the end", &|e| e["up"] == false).await;
    let (heard, mut events) = tokio::sync::mpsc::unbounded_channel();
    let sink = Sink::new(move |event, payload| { if event == "space_live" { let _ = heard.send(payload); } });
    let session = json!({ "workspace": cloud.data["workspace"], "member": member["member"], "token": member["token"] });
    select_at(session, sink, &endpoint, &home).unwrap();
    active().unwrap().say(99, &[]);
    assert!(text(&events.recv().await.unwrap()["error"]).contains("Update Carbon"));
    ACTIVE.write().unwrap().take();
    std::fs::remove_dir_all(home).unwrap();
}

/// Runs Carbon's canvas editor too: build it first, in `apps/canvas`.
#[tokio::test]
#[ignore = "Runs the Node 24 Cloud fixture and carbon-canvas with a home of its own. Run this test alone."]
async fn two_people_draw_on_one_canvas() {
    let home = own_home();
    let cloud = Cloud::start().await;
    let endpoint = cloud.endpoint();
    let mut people = Vec::new();
    for who in ["owner", "member"] {
        let (heard, events) = tokio::sync::mpsc::unbounded_channel();
        let sink = Sink::new(move |event, payload| {
            if event == "canvas_live" {
                let _ = heard.send(payload);
            }
        });
        let mut library = Arc::into_inner(cloud.person(who, home.join(who), &endpoint)).unwrap();
        (library.name, library.sink) = (who.into(), sink.clone());
        let member = library.member.clone();
        canvases::belong_to(&library.shared, &member, who, &sink).await.map_err(String::from).unwrap();
        people.push((Arc::new(library), events));
    }
    ALSO.lock().unwrap().extend(people.iter().map(|(library, _)| library.clone()));
    let canvas = ask(&people[0].0, "create_canvas", json!({ "title": "Board" })).await.unwrap();
    let id = text(&canvas["id"]);
    let mut copies = Vec::new();
    for (library, _) in &people {
        copies.push(PathBuf::from(text(&ask(library, "open_canvas", json!({ "id": id })).await.unwrap()["path"])));
    }
    async fn until(events: &mut tokio::sync::mpsc::UnboundedReceiver<Value>, what: &str, holds: impl Fn(&Value) -> bool) -> Value {
        loop {
            let event = tokio::time::timeout(Duration::from_secs(20), events.recv()).await.unwrap_or_else(|_| panic!("never heard: {what}")).unwrap();
            if holds(&event) {
                return event;
            }
        }
    }
    async fn reads(path: &Path, word: &str) {
        for _ in 0..200 {
            if fs::read_to_string(path).await.unwrap().contains(word) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("{word} never reached {}", path.display());
    }
    let draw = |at: usize, html: &str| {
        let (library, id, html) = (people[at].0.clone(), id.clone(), html.to_owned());
        async move { library.draw_as(&id, "session", "Claude", "writeHtml", json!({ "html": html })).await.map_err(String::from).unwrap() }
    };
    let (first, second) = (draw(0, "<div>From the owner</div>"), draw(1, "<div>From the member</div>"));
    let both = until(&mut people[1].1, "everyone here", |e| e["online"] == true && e["people"].as_array().is_some_and(|p| !p.is_empty())).await;
    assert_eq!((&both["id"], &both["error"], &both["you"]["name"]), (&json!(id), &Value::Null, &json!("member")));
    first.await;
    second.await;
    for copy in &copies {
        reads(copy, "From the owner").await;
        reads(copy, "From the member").await;
    }
    let agent = until(&mut people[0].1, "the member's agent", |e| e["people"].as_array().is_some_and(|p| p.iter().any(|p| p["agent"] == "Claude" && p["name"] == "member"))).await;
    assert_eq!(agent["online"], true);
    people[0].0.show_canvas(&id, json!({ "at": [1, 2] }));
    until(&mut people[1].1, "the cursor", |e| e["people"].as_array().is_some_and(|p| p.iter().any(|p| p["state"]["at"] == json!([1, 2])))).await;

    // What is asked for next is whole: the service has written it, and so can it be moved.
    people[1].0.settle_canvas(&id).await.map_err(String::from).unwrap();
    let body = text(&ask(&people[0].0, "read_item", json!({ "id": id })).await.unwrap()["body"]);
    assert!(body.contains("From the owner") && body.contains("From the member"));

    // Drawn while the service is away, it waits in the copy, through a restart of the editor too.
    let (library, events) = &mut people[1];
    library.canvases.end();
    crate::canvas_host::run(&copies[1], "session", "Claude", "writeHtml", json!({ "html": "<div>Later</div>" }), &library.sink).await.unwrap();
    crate::canvas_host::stop().await;
    library.send_kept().await;
    until(events, "back in the room", |e| e["online"] == true).await;
    library.settle_canvas(&id).await.map_err(String::from).unwrap();
    assert!(text(&ask(library, "read_item", json!({ "id": id })).await.unwrap()["body"]).contains("Later"));
    // Nothing left to send, so losing access leaves nothing behind.
    library.clear().await;
    assert!(!copies[1].exists());

    // In the trash it takes no more edits, and says why.
    ask(&people[0].0, "open_canvas", json!({ "id": id })).await.unwrap();
    ask(&people[0].0, "trash", json!({ "id": id, "trashed": true })).await.unwrap();
    until(&mut people[0].1, "the reason", |e| e["online"] == false && e["error"].is_string()).await;
    ALSO.lock().unwrap().clear();
    crate::canvas_host::stop().await;
    std::fs::remove_dir_all(home).unwrap();
}

/// Passes bytes on no faster than this many a second, each way.
async fn slow(endpoint: String, rate: usize) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let to = endpoint.trim_start_matches("http://").to_owned();
    async fn pass(mut from: impl tokio::io::AsyncRead + Unpin, mut to: impl tokio::io::AsyncWrite + Unpin, rate: usize) {
        let mut piece = vec![0; rate / 10];
        while let Ok(count @ 1..) = from.read(&mut piece).await {
            tokio::time::sleep(Duration::from_secs_f64(count as f64 / rate as f64)).await;
            if to.write_all(&piece[..count]).await.is_err() {
                break;
            }
        }
        let _ = to.shutdown().await;
    }
    tokio::spawn(async move {
        loop {
            let (near, _) = listener.accept().await.unwrap();
            let (read, write) = near.into_split();
            let (back, forth) = tokio::net::TcpStream::connect(&to).await.unwrap().into_split();
            tokio::spawn(pass(read, forth, rate));
            tokio::spawn(pass(back, write, rate));
        }
    });
    address
}

#[tokio::test]
#[ignore = "Takes five minutes. Runs the Node 24 Cloud fixture and carbon-canvas with a home of its own. Run this test alone."]
async fn a_large_canvas_gets_through_a_slow_connection() {
    const RATE: usize = 40_000;
    let home = own_home();
    let cloud = Cloud::start().await;
    let near = cloud.endpoint();
    let far = slow(near.clone(), RATE).await;
    let drops = Arc::new(Mutex::new(Vec::new()));
    let mut people = Vec::new();
    for (who, endpoint) in [("owner", &near), ("member", &far)] {
        let drops = drops.clone();
        let sink = Sink::new(move |event, payload| {
            if event == "space_live" && payload["up"] == false {
                drops.lock().unwrap().push(who);
            }
        });
        let mut library = Arc::into_inner(cloud.person(who, home.join(who), endpoint)).unwrap();
        (library.name, library.sink) = (who.into(), sink.clone());
        canvases::belong_to(&library.shared, &library.member, who, &sink).await.map_err(String::from).unwrap();
        people.push(Arc::new(library));
    }
    ALSO.lock().unwrap().extend(people.iter().cloned());
    let (owner, member) = (&people[0], &people[1]);
    let id = text(&ask(owner, "create_canvas", json!({ "title": "Board" })).await.unwrap()["id"]);
    let mut copies = Vec::new();
    for library in &people {
        copies.push(PathBuf::from(text(&ask(library, "open_canvas", json!({ "id": id })).await.unwrap()["path"])));
    }
    let long = |word: &str| json!({ "html": format!("<div>{word} {}</div>", "word ".repeat(RATE * 90 / 5)) });
    let opened = |library: Arc<Library>| {
        let id = id.clone();
        tokio::spawn(async move {
            loop {
                library.show_canvas(&id, json!({}));
                tokio::time::sleep(Duration::from_secs(20)).await;
            }
        })
    };
    let windows = [opened(owner.clone()), opened(member.clone())];
    for (from, to, word) in [(0, 1, "Downward"), (1, 0, "Upward")] {
        let (library, path) = (&people[from], &copies[to]);
        crate::canvas_host::run(&copies[from], "session", "Claude", "writeHtml", long(word), &library.sink).await.unwrap();
        let began = std::time::Instant::now();
        while !fs::read_to_string(path).await.unwrap().contains(word) {
            assert!(began.elapsed() < Duration::from_secs(150), "{word} never arrived, connections lost: {:?}", drops.lock().unwrap());
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        println!("{word} after {:?}", began.elapsed());
    }
    assert!(drops.lock().unwrap().is_empty(), "connections lost: {:?}", drops.lock().unwrap());
    windows.iter().for_each(|window| window.abort());
    ALSO.lock().unwrap().clear();
    crate::canvas_host::stop().await;
    std::fs::remove_dir_all(home).unwrap();
}
