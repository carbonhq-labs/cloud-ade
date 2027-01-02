use super::receipts;
use crate::{
    events::{AgentEvent, MessageSender},
    session::{manager, Harness},
    sink::Sink,
    store,
};
use anyhow::{bail, Context, Result};
use carbon_proto::{DeliveryRef, DeliveryState, DeliverySummary, OperationReceipt, Response};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    ffi::OsString,
    path::{Path, PathBuf},
    sync::Arc,
};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub(crate) struct Requester {
    pub name: String,
    pub handle: Option<String>,
    pub scope: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Record {
    version: u32,
    summary: DeliverySummary,
    prompt: String,
    sender: Option<MessageSender>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    requester: Option<Requester>,
    #[serde(default)]
    evidence: Vec<PathBuf>,
    #[serde(default)]
    native_history: Option<NativeHistory>,
}

#[derive(Clone, Serialize, Deserialize)]
struct NativeHistory {
    harness: Harness,
    thread_id: Option<String>,
}

pub(crate) struct Dispatch {
    path: PathBuf,
    lock: Arc<std::fs::File>,
    record: Record,
}

async fn root() -> Result<PathBuf> {
    Ok(store::get_home_app_dir().await?.join("agent-inbox"))
}

/// Retain the lock through fsync even if the awaiting task is canceled.
async fn persist(path: &Path, bytes: Vec<u8>, lock: Arc<std::fs::File>) -> Result<()> {
    let path = path.to_owned();
    tokio::task::spawn_blocking(move || -> Result<()> {
        let _lock = lock;
        store::write_private_atomic(&path, &bytes)?;
        #[cfg(unix)]
        std::fs::File::open(path.parent().context("inbox record has no directory")?)?.sync_all()?;
        Ok(())
    })
    .await?
}

impl Dispatch {
    pub(crate) fn message_id(&self) -> &str {
        &self.record.summary.message_id
    }
    pub(crate) fn session_id(&self) -> &str {
        &self.record.summary.session_id
    }
    pub(crate) fn prompt(&self) -> &str {
        &self.record.prompt
    }
    pub(crate) fn sender(&self) -> Option<&MessageSender> {
        self.record.sender.as_ref()
    }

    pub(crate) fn requester(&self) -> Option<&Requester> {
        self.record.requester.as_ref()
    }

    async fn save(&self) -> Result<()> {
        persist(
            &self.path,
            serde_json::to_vec(&self.record)?,
            self.lock.clone(),
        )
        .await
    }

    async fn transition(&mut self, state: DeliveryState, detail: Option<String>) -> Result<()> {
        let previous = self.record.summary.clone();
        self.record.summary.state = state;
        self.record.summary.detail = detail;
        if let Err(error) = self.save().await {
            self.record.summary = previous;
            return Err(error);
        }
        Ok(())
    }

    /// This fence is checked while the recipient's session lock is held.
    pub(crate) async fn target_deleted(&self) -> Result<bool> {
        Ok(tokio::fs::try_exists(deleted_path(
            self.path.parent().unwrap(),
            self.session_id(),
        )?)
        .await?)
    }

    /// Pending deliveries can be retracted; submissions cannot be safely recalled.
    pub(crate) async fn cancel(&mut self, reason: &str) -> Result<()> {
        if self.record.summary.state != DeliveryState::Accepted {
            bail!("this delivery has already entered submission and cannot be canceled");
        }
        self.transition(DeliveryState::Canceled, Some(reason.into()))
            .await
    }

    /// Native-history discovery must not hold the task cancellation fence.
    async fn prepare_evidence(&mut self, harness: Harness, thread_id: Option<&str>) -> Result<()> {
        let history = NativeHistory { harness, thread_id: thread_id.map(str::to_owned) };
        self.record.evidence = evidence_paths(&history, self.session_id()).await?;
        self.record.native_history = Some(history);
        Ok(())
    }

    /// A published prompt cannot be retracted when the server restarts.
    pub(crate) async fn publish_prompt(
        &mut self,
        event: AgentEvent,
        thread_id: Option<&str>,
        app: &Sink,
    ) -> Result<()> {
        self.prepare_evidence(event.harness, thread_id).await?;
        let Some(_fence) = super::tasks::prompt(self.session_id(), self.message_id(), &event.id).await? else {
            self.cancel("The delegated task was canceled.").await?;
            bail!("the delegated task was canceled before submission");
        };
        self.transition(DeliveryState::Submitting, None).await?;
        app.emit("agent_event", &event)?;
        store::append_session_event(self.session_id(), event).await
    }

    /// Submission is distinct from observing a result or the recipient completing its turn.
    pub(crate) async fn submitted(&mut self) -> Result<()> {
        self.transition(DeliveryState::Submitted, None).await
    }

    /// Only a known pre-publication failure can re-enter the worker queue.
    pub(crate) async fn retry(&mut self) -> Result<DeliverySummary> {
        match self.record.summary.state {
            DeliveryState::Failed => self.transition(DeliveryState::Accepted, None).await?,
            DeliveryState::Accepted => {},
            _ => bail!("this delivery may already have been submitted; inspect it before continuing"),
        }
        Ok(self.record.summary.clone())
    }
}

/// The operation ID is allocated by the retry receipt and survives every forwarding hop.
pub(crate) async fn accept(
    receipt: &OperationReceipt,
    prompt: &str,
    sender: Option<MessageSender>,
) -> Result<DeliverySummary> {
    accept_from(receipt, prompt, sender, None).await
}

/// Keep the Board author with the delivery even if it waits through a restart.
pub(crate) async fn accept_from(
    receipt: &OperationReceipt, prompt: &str, sender: Option<MessageSender>, requester: Option<Requester>,
) -> Result<DeliverySummary> {
    store_delivery(&root().await?, receipt, prompt, sender, requester).await
}

async fn store_delivery(
    root: &Path,
    receipt: &OperationReceipt,
    prompt: &str,
    sender: Option<MessageSender>,
    requester: Option<Requester>,
) -> Result<DeliverySummary> {
    let (path, lock) = receipts::locked_path(root, &receipt.operation_id).await?;
    if tokio::fs::try_exists(deleted_path(root, &receipt.session_id)?).await? {
        bail!(RECIPIENT_DELETED);
    }
    if let Some(existing) = read(&path, lock.clone()).await? {
        if existing.record.prompt != prompt
            || existing.record.summary.request_id != receipt.request_id
            || existing.session_id() != receipt.session_id
        {
            bail!("delivery identity was already used for another message");
        }
        return Ok(existing.record.summary);
    }
    let dispatch = Dispatch {
        path,
        lock,
        record: Record {
            version: 1,
            summary: DeliverySummary {
                message_id: receipt.operation_id.clone(),
                request_id: receipt.request_id.clone(),
                session_id: receipt.session_id.clone(),
                from_session_id: sender.as_ref().map(|sender| sender.session_id.clone()),
                state: DeliveryState::Accepted,
                accepted_at: chrono::Utc::now().to_rfc3339(),
                detail: None,
            },
            prompt: prompt.to_owned(),
            sender,
            requester,
            evidence: Vec::new(),
            native_history: None,
        },
    };
    dispatch.save().await?;
    Ok(dispatch.record.summary)
}

async fn read(path: &Path, lock: Arc<std::fs::File>) -> Result<Option<Dispatch>> {
    let bytes = match tokio::fs::read(path).await {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let record: Record =
        serde_json::from_slice(&bytes).context("could not read durable agent message")?;
    if record.version != 1 {
        bail!("unsupported inbox version; update Carbon");
    }
    Ok(Some(Dispatch {
        path: path.to_owned(),
        lock,
        record,
    }))
}

async fn load(root: &Path, id: &str) -> Result<Option<Dispatch>> {
    let (path, lock) = receipts::locked_path(root, id).await?;
    let dispatch = read(&path, lock).await?;
    if dispatch
        .as_ref()
        .is_some_and(|dispatch| dispatch.message_id() != id)
    {
        bail!("inbox identity does not match its record");
    }
    Ok(dispatch)
}

/// Receipts are immutable; the inbox is the current delivery state behind their message ID.
pub(crate) async fn find(id: &str) -> Result<Option<DeliverySummary>> {
    let root = root().await?;
    let path = root.join(format!("{}.json", receipts::hash(id.as_bytes())));
    let bytes = match tokio::fs::read(path).await {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let record: Record = serde_json::from_slice(&bytes)?;
    if record.version != 1 || record.summary.message_id != id {
        bail!("invalid inbox record");
    }
    let mut summary = record.summary;
    if summary.state == DeliveryState::Accepted
        && tokio::fs::try_exists(deleted_path(&root, &summary.session_id)?).await?
    {
        summary.state = DeliveryState::Canceled;
        summary.detail = Some("The recipient was deleted.".into());
    }
    Ok(Some(summary))
}

/// Read-only status stays available while a harness call is blocked.
pub(crate) async fn status(reference: DeliveryRef, cancel: bool) -> Result<Response> {
    if !cancel {
        let delivery = find(&reference.message_id)
            .await?
            .context("no such delivery")?;
        if delivery.session_id != reference.session_id {
            bail!("this delivery belongs to another session");
        }
        return Ok(Response::Delivery { delivery });
    }
    let mut dispatch = load(&root().await?, &reference.message_id)
        .await?
        .context("no such delivery")?;
    if dispatch.session_id() != reference.session_id {
        bail!("this delivery belongs to another session");
    }
    if dispatch.record.summary.state == DeliveryState::Accepted && dispatch.target_deleted().await?
    {
        dispatch.cancel("The recipient was deleted.").await?;
    }
    if cancel && dispatch.record.summary.state != DeliveryState::Canceled {
        dispatch
            .cancel("Canceled explicitly by the caller.")
            .await?;
    }
    Ok(Response::Delivery {
        delivery: dispatch.record.summary,
    })
}

fn deleted_path(root: &Path, session_id: &str) -> Result<PathBuf> {
    Ok(root.join(format!("deleted-{}", receipts::fingerprint(&session_id)?)))
}

/// Deletion fences future acceptance too, before the session's index entry disappears.
pub(crate) async fn delete_target(session_id: &str) -> Result<()> {
    let root = root().await?;
    let (_, lock) = receipts::locked_path(&root, &format!("delete:{session_id}")).await?;
    persist(&deleted_path(&root, session_id)?, b"deleted".to_vec(), lock).await
}

/// The refusal a deletion record gives, and only one does: another machine's
/// push reads it as final.
pub(crate) const RECIPIENT_DELETED: &str = "the recipient was deleted";

/// Whether `session_id` was deleted here, as opposed to never living here.
pub(crate) async fn target_deleted(session_id: &str) -> Result<bool> {
    Ok(tokio::fs::try_exists(deleted_path(&root().await?, session_id)?).await?)
}

/// Every message's current state, kept in memory while the inbox folder holds still.
///
/// **A cache of the folder, never the truth in its place**, as `cached_index` is
/// of the index: every read still asks the folder for its stamp, so a message
/// another process wrote is seen. Records land by rename, which moves it.
#[derive(Default)]
struct Inbox {
    complete: bool,
    stamp: Option<store::FileStamp>,
    known: HashMap<OsString, DeliverySummary>,
    all: Arc<Vec<DeliverySummary>>,
    pending: Arc<Vec<DeliverySummary>>,
}

impl Inbox {
    async fn refresh(&mut self, root: &Path) -> Result<()> {
        // Stamped before the listing, so a message landing between the two costs
        // another listing rather than going unseen.
        let stamp = store::FileStamp::of(root).await;
        if stamp.is_some() && stamp == self.stamp {
            return Ok(());
        }
        let (root, mut known) = (root.to_owned(), std::mem::take(&mut self.known));
        self.stamp = None;
        let (found, whole) = tokio::task::spawn_blocking(move || list(&root, &mut known)).await??;
        let mut all = found.values().cloned().collect::<Vec<_>>();
        all.sort_by(|a, b| {
            a.accepted_at
                .cmp(&b.accepted_at)
                .then(a.message_id.cmp(&b.message_id))
        });
        self.pending = Arc::new(all.iter().filter(|d| is_pending(d.state)).cloned().collect());
        self.all = Arc::new(all);
        self.known = found;
        self.complete = whole;
        self.stamp = stamp.filter(|stamp| whole && stamp.settled());
        Ok(())
    }
}

fn is_pending(state: DeliveryState) -> bool {
    matches!(state, DeliveryState::Accepted | DeliveryState::Submitting | DeliveryState::Uncertain)
}

/// The folder's records, rereading only those `known` cannot vouch for: a
/// submitted or canceled message never changes state again. False beside them
/// when a file could not be read, which a later pass may find readable.
fn list(
    root: &Path,
    known: &mut HashMap<OsString, DeliverySummary>,
) -> Result<(HashMap<OsString, DeliverySummary>, bool)> {
    let (mut found, mut unread, mut whole) = (HashMap::new(), vec![], true);
    let entries = match std::fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok((found, whole)),
        Err(error) => return Err(error.into()),
    };
    for entry in entries {
        let name = entry?.file_name();
        if Path::new(&name).extension().is_none_or(|extension| extension != "json") {
            continue;
        }
        if let Some(done) = known
            .remove(&name)
            .filter(|d| matches!(d.state, DeliveryState::Submitted | DeliveryState::Canceled))
        {
            found.insert(name, done);
        } else {
            unread.push(name);
        }
    }
    let records = receipts::read_each(&unread, |name| -> Result<DeliverySummary> {
        let record: Record = serde_json::from_slice(&std::fs::read(root.join(name))?)?;
        if record.version != 1 {
            bail!("unsupported inbox version; update Carbon");
        }
        Ok(record.summary)
    });
    for (name, record) in unread.into_iter().zip(records) {
        match record {
            Ok(summary) => { found.insert(name, summary); }
            // An unreadable record is skipped without replacing its durable retry fence.
            Err(error) => {
                whole = false;
                eprintln!("[inbox record {}] {error:#}", root.join(&name).display());
            }
        }
    }
    Ok((found, whole))
}

/// This server's own inbox. The lock also makes concurrent readers share one listing.
static INBOX: std::sync::LazyLock<tokio::sync::Mutex<Inbox>> = std::sync::LazyLock::new(Default::default);

/// Unfinished transport calls are reconciled once, before a worker may dispatch accepted work.
async fn recover(root: &Path, deliveries: &[DeliverySummary]) -> Result<()> {
    for summary in deliveries {
        if summary.state != DeliveryState::Submitting {
            continue;
        }
        let recovered: Result<()> = async {
        let mut dispatch = load(root, &summary.message_id)
            .await?
            .context("inbox record vanished")?;
        let mut evidence = dispatch.record.evidence.clone();
        if let Some(history) = &dispatch.record.native_history {
            evidence.extend(evidence_paths(history, &summary.session_id).await?);
        }
        evidence.sort();
        evidence.dedup();
        let marker = format!("[Carbon delivery {}]", summary.message_id);
        let observed =
            tokio::task::spawn_blocking(move || native_evidence(&evidence, &marker)).await?;
        let (state, detail) = if observed {
            (
                DeliveryState::Submitted,
                "The harness's native history records this delivery.",
            )
        } else {
            (DeliveryState::Uncertain, "The server stopped during submission. No conclusive harness evidence was found; this message was not resubmitted.")
        };
        dispatch.transition(state, Some(detail.into())).await?;
        Ok(())
        }.await;
        if let Err(error) = recovered { eprintln!("[delivery recovery {}] {error:#}", summary.message_id); }

    }
    Ok(())
}

async fn evidence_paths(history: &NativeHistory, session_id: &str) -> Result<Vec<PathBuf>> {
    let history = history.clone();
    let session_id = session_id.to_owned();
    tokio::task::spawn_blocking(move || match history.harness {
        Harness::Codex => history
            .thread_id
            .as_ref()
            .and_then(|id| crate::harness::codex::rollout::rollouts().remove(id))
            .into_iter()
            .collect(),
        Harness::ClaudeCode => {
            let home = std::env::var_os("CLAUDE_CONFIG_DIR")
                .map(PathBuf::from)
                .or_else(|| std::env::home_dir().map(|home| home.join(".claude")));
            home.and_then(|home| std::fs::read_dir(home.join("projects")).ok())
                .into_iter()
                .flatten()
                .filter_map(|entry| entry.ok())
                .map(|entry| entry.path().join(format!("{session_id}.jsonl")))
                .filter(|path| path.is_file())
                .collect()
        }
        _ => Vec::new(),
    })
    .await
    .map_err(Into::into)
}

/// Carbon's own pre-send user event is never evidence of harness acceptance.
fn native_evidence(paths: &[PathBuf], marker: &str) -> bool {
    use std::io::BufRead;
    paths.iter().any(|path| {
        let Ok(file) = std::fs::File::open(path) else {
            return false;
        };
        std::io::BufReader::new(file)
            .lines()
            .map_while(Result::ok)
            .any(|line| {
                if !line.contains(marker) {
                    return false;
                }
                let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else {
                    return false;
                };
                let message = if value["type"] == "user" {
                    &value["message"]
                } else if value["type"] == "response_item" && value["payload"]["role"] == "user" {
                    &value["payload"]
                } else {
                    return false;
                };
                message["content"]
                    .as_str()
                    .is_some_and(|text| text.starts_with(marker))
                    || message["content"].as_array().is_some_and(|blocks| {
                        blocks.iter().any(|block| {
                            block["text"]
                                .as_str()
                                .is_some_and(|text| text.starts_with(marker))
                        })
                    })
            })
    })
}

/// Accepted follow-ups belong to the current task until the session consumes them.
pub(super) async fn pending_deliveries() -> Result<Arc<Vec<DeliverySummary>>> {
    let mut inbox = INBOX.lock().await;
    inbox.refresh(&root().await?).await?;
    Ok(inbox.pending.clone())
}

/// A switch must not redirect a message already accepted for the current agent.
pub(crate) async fn awaiting_submission(session: &str) -> Result<bool> {
    Ok(pending_deliveries().await?.iter().any(|d|
        d.session_id == session && matches!(d.state, DeliveryState::Accepted | DeliveryState::Submitting)))
}

/// The sessions with mail not yet handed over.
pub(crate) async fn recipients_waiting() -> Result<Vec<String>> {
    Ok(pending_deliveries().await?.iter().map(|d| d.session_id.clone()).collect())
}

/// Reconcile ambiguous submissions before task replay or either worker can dispatch.
/// Through the shared inbox, so the workers do not read every message again.
pub(super) async fn recover_startup() -> Result<()> { recover(&root().await?, &pending_deliveries().await?).await }

/// Retry only a failure recorded before publication; uncertain submissions stay fenced.
pub(crate) async fn retry_failed(session_id: &str, message_id: &str) -> Result<DeliverySummary> {
    let mut dispatch = load(&root().await?, message_id).await?.context("delivery not found")?;
    if dispatch.session_id() != session_id { bail!("delivery belongs to another session"); }
    manager().retry_delivery(&mut dispatch).await
}

/// An unreadable message could belong to any session. Defer expiry until it can be checked.
pub(crate) async fn expiry_deliveries() -> Result<Arc<Vec<DeliverySummary>>> {
    let mut inbox = INBOX.lock().await;
    inbox.refresh(&root().await?).await?;
    if !inbox.complete {
        bail!("Could not verify queued messages.");
    }
    Ok(inbox.all.clone())
}

/// Diagnostic reads include terminal failures without changing worker ownership.
pub(crate) async fn recovery_deliveries() -> Result<Arc<Vec<DeliverySummary>>> {
    let mut inbox = INBOX.lock().await;
    inbox.refresh(&root().await?).await?;
    Ok(inbox.all.clone())
}

/// Cancel the pending work covered by a task's durable cancellation fence.
pub(super) async fn cancel_pending(session: &str, all: bool, operation: &str) -> Result<()> {
    let root = root().await?;
    for summary in pending_deliveries().await?.iter() {
        if summary.session_id == session && (all || summary.message_id == operation) && summary.state == DeliveryState::Accepted {
            if let Some(mut dispatch) = load(&root, &summary.message_id).await? {
                if dispatch.record.summary.state == DeliveryState::Accepted { dispatch.cancel("The delegated task was canceled.").await?; }
            }
        }
    }
    Ok(())
}

/// Cancels `message_id` if it is still only accepted. False when there is no
/// such message or it already entered submission, which is not an error here:
/// a notice the recipient already read cannot be taken back.
pub(crate) async fn withdraw(message_id: &str, reason: &str) -> Result<bool> {
    let Some(mut dispatch) = load(&root().await?, message_id).await? else {
        return Ok(false);
    };
    if dispatch.record.summary.state != DeliveryState::Accepted {
        return Ok(false);
    }
    dispatch.cancel(reason).await?;
    Ok(true)
}

/// Cancels every accepted message whose request ID starts with `prefix`.
pub(super) async fn withdraw_all(prefix: &str, reason: &str) -> Result<()> {
    for summary in pending_deliveries().await?.iter() {
        if summary.state == DeliveryState::Accepted && summary.request_id.starts_with(prefix) {
            // One unreadable record must not leave every later one deliverable.
            if let Err(error) = withdraw(&summary.message_id, reason).await {
                eprintln!("[inbox withdraw {}] {error:#}", summary.message_id);
            }
        }
    }
    Ok(())
}

/// One worker per recipient preserves ordering while unrelated recipients dispatch independently.
pub(super) async fn start(app: Sink) -> Result<()> {
    let root = root().await?;
    tokio::spawn(async move {
        let mut workers = HashMap::<String, tokio::task::JoinHandle<()>>::new();
        let mut tick = tokio::time::interval(std::time::Duration::from_millis(250));
        loop {
            tick.tick().await;
            workers.retain(|_, worker| !worker.is_finished());
            let pending = match pending_deliveries().await {
                Ok(pending) => pending,
                Err(error) => {
                    eprintln!("[agent inbox err] {error:#}");
                    continue;
                }
            };
            if !pending.iter().any(|d| d.state == DeliveryState::Accepted) {
                continue;
            }
            // Mail to an archived session waits for it to be unarchived, which
            // moves the index; a worker each tick until then has nothing to do.
            let index = store::cached_index().await.unwrap_or_default();
            let archived = index
                .iter()
                .filter(|item| item.archived)
                .map(|item| item.session_id.as_str())
                .collect::<HashSet<_>>();
            for summary in pending.iter() {
                if summary.state != DeliveryState::Accepted
                    || workers.contains_key(&summary.session_id)
                    || archived.contains(summary.session_id.as_str())
                {
                    continue;
                }
                let (root, app) = (root.clone(), app.clone());
                let (session, message) = (summary.session_id.clone(), summary.message_id.clone());
                workers.insert(
                    session,
                    tokio::spawn(async move {
                        let result = async {
                            let Some(mut dispatch) = load(&root, &message).await? else {
                                return Ok(());
                            };
                            if dispatch.record.summary.state != DeliveryState::Accepted {
                                return Ok(());
                            }
                            if let Err(error) = manager().send_inbox(&mut dispatch, &app).await {
                                let state = match dispatch.record.summary.state {
                                    DeliveryState::Accepted => DeliveryState::Failed,
                                    DeliveryState::Submitted | DeliveryState::Canceled => return Ok(()),
                                    _ => DeliveryState::Uncertain,
                                };
                                dispatch
                                    .transition(state, Some(format!("{error:#}")))
                                    .await?;
                                app.emit("recovery_changed", &serde_json::json!({"sessionId": dispatch.session_id()})).ok();
                            }
                            Ok::<_, anyhow::Error>(())
                        }
                        .await;
                        if let Err(error) = result {
                            eprintln!("[agent delivery err] {error:#}");
                        }
                    }),
                );
            }
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Home(PathBuf);

    impl Home {
        fn new() -> Self {
            Self(std::env::temp_dir().join(format!("carbon-inbox-{}", uuid::Uuid::now_v7())))
        }
    }

    impl Drop for Home {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    async fn listed(root: &Path) -> Arc<Vec<DeliverySummary>> {
        let mut inbox = Inbox::default();
        inbox.refresh(root).await.unwrap();
        inbox.all
    }

    async fn accept_at(root: &Path, receipt: &OperationReceipt, prompt: &str, sender: Option<MessageSender>) -> Result<DeliverySummary> {
        store_delivery(root, receipt, prompt, sender, None).await
    }

    fn make_receipt() -> OperationReceipt {
        OperationReceipt {
            request_id: "request-from-other-machine".into(),
            operation_id: uuid::Uuid::now_v7().to_string(),
            session_id: "recipient".into(),
            worktree_name: None,
        }
    }

    #[tokio::test]
    async fn prompt_publication_is_fenced_before_the_emitter_can_crash() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let home = Home::new();
        let receipt = make_receipt();
        accept_at(&home.0, &receipt, "work", None).await.unwrap();
        let mut dispatch = load(&home.0, &receipt.operation_id).await.unwrap().unwrap();
        let path = dispatch.path.clone();
        let fenced = Arc::new(AtomicBool::new(false));
        let observed = fenced.clone();
        let sink = Sink::new(move |_, _| {
            let record: Record = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            observed.store(
                record.summary.state == DeliveryState::Submitting,
                Ordering::SeqCst,
            );
            panic!("crash after prompt publication, before appending its log");
        });
        let event = AgentEvent::mint(
            receipt.session_id,
            Harness::Grok,
            0,
            None,
            None,
            crate::events::AgentEventPayload::UserMessage {
                text: "work".into(),
                annotations: vec![],
                issues: vec![],
                mcp_servers: vec![],
                images: vec![],
                baseline: None,
                queued: false,
                from: None,
                cwd: None,
            },
        );
        let crashed =
            tokio::spawn(async move { dispatch.publish_prompt(event, None, &sink).await }).await;
        assert!(crashed.unwrap_err().is_panic());
        assert!(
            fenced.load(Ordering::SeqCst),
            "a published prompt must never remain accepted for redispatch"
        );
        recover(&home.0, &listed(&home.0).await).await.unwrap();
        assert_eq!(
            load(&home.0, &receipt.operation_id)
                .await
                .unwrap()
                .unwrap()
                .record
                .summary
                .state,
            DeliveryState::Uncertain
        );
    }

    #[tokio::test]
    async fn a_retry_after_restart_keeps_the_original_requester() {
        let home = Home::new();
        let receipt = make_receipt();
        let requester = Requester { name: "Lin".into(), handle: Some("lin".into()), scope: Some("team:ada".into()) };
        store_delivery(&home.0, &receipt, "work", None, Some(requester.clone())).await.unwrap();
        accept_at(&home.0, &receipt, "work", None).await.unwrap();
        let reopened = load(&home.0, &receipt.operation_id).await.unwrap().unwrap();
        assert_eq!(reopened.requester(), Some(&requester));
    }

    #[tokio::test]
    async fn accepted_payload_survives_reopening_and_concurrent_retries() {
        let home = Home::new();
        let receipt = make_receipt();
        let sender = MessageSender {
            session_id: "sender".into(),
            title: "Original title".into(),
            machine: Some("original-machine".into()),
        };
        let (one, two) = tokio::join!(
            accept_at(
                &home.0,
                &receipt,
                "attributed payload",
                Some(sender.clone())
            ),
            accept_at(
                &home.0,
                &receipt,
                "attributed payload",
                Some(sender.clone())
            ),
        );
        assert_eq!(one.unwrap().message_id, two.unwrap().message_id);
        recover(&home.0, &listed(&home.0).await).await.unwrap();
        let reopened = load(&home.0, &receipt.operation_id).await.unwrap().unwrap();
        assert_eq!(reopened.record.summary.state, DeliveryState::Accepted);
        assert_eq!(reopened.prompt(), "attributed payload");
        assert_eq!(
            reopened.sender().unwrap().machine.as_deref(),
            Some("original-machine")
        );
        assert_eq!(reopened.record.summary.request_id, receipt.request_id);
        drop(reopened);
        assert_eq!(listed(&home.0).await.len(), 1);
        assert!(
            accept_at(&home.0, &receipt, "another payload", Some(sender))
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn a_crash_during_submission_is_visible_and_never_returns_to_accepted() {
        let home = Home::new();
        let receipt = make_receipt();
        accept_at(&home.0, &receipt, "work", None).await.unwrap();
        let mut dispatch = load(&home.0, &receipt.operation_id).await.unwrap().unwrap();
        dispatch
            .transition(DeliveryState::Submitting, None)
            .await
            .unwrap();
        drop(dispatch);
        recover(&home.0, &listed(&home.0).await).await.unwrap();
        let dispatch = load(&home.0, &receipt.operation_id).await.unwrap().unwrap();
        assert_eq!(dispatch.record.summary.state, DeliveryState::Uncertain);
        assert!(dispatch
            .record
            .summary
            .detail
            .unwrap()
            .contains("not resubmitted"));
    }

    #[tokio::test]
    async fn native_user_evidence_recovers_the_gap_before_recording_submission() {
        let home = Home::new();
        let receipt = make_receipt();
        accept_at(&home.0, &receipt, "work", None).await.unwrap();
        let native = home.0.join("native.jsonl");
        let marker = format!("[Carbon delivery {}]", receipt.operation_id);
        std::fs::write(&native, format!("{}\n", serde_json::json!({
            "type":"response_item", "payload":{"role":"user", "content":[{"type":"input_text", "text":format!("{marker}\nwork")}]}
        }))).unwrap();
        let mut dispatch = load(&home.0, &receipt.operation_id).await.unwrap().unwrap();
        dispatch.record.evidence.push(native);
        dispatch
            .transition(DeliveryState::Submitting, None)
            .await
            .unwrap();
        drop(dispatch);
        recover(&home.0, &listed(&home.0).await).await.unwrap();
        let dispatch = load(&home.0, &receipt.operation_id).await.unwrap().unwrap();
        assert_eq!(dispatch.record.summary.state, DeliveryState::Submitted);
    }

    #[test]
    fn carbon_logs_assistant_quotes_and_partial_native_lines_are_not_submission_evidence() {
        let home = Home::new();
        std::fs::create_dir_all(&home.0).unwrap();
        let native = home.0.join("native.jsonl");
        let marker = "[Carbon delivery example]";
        let rows = [
            serde_json::json!({"type":"user_message", "text":marker}),
            serde_json::json!({"type":"response_item", "payload":{"role":"assistant","content":[{"text":marker}]}}),
            serde_json::json!({"type":"user", "message":{"content":format!("quoted {marker}")}}),
        ];
        let mut text = rows
            .iter()
            .map(|value| value.to_string())
            .collect::<Vec<_>>()
            .join("\n");
        text.push_str("\n{\"type\":\"user\",\"message\":{\"content\":\"[Carbon delivery example]");
        std::fs::write(&native, text).unwrap();
        assert!(!native_evidence(&[native.clone()], marker));
        std::fs::write(&native, serde_json::json!({"type":"user", "message":{"role":"user","content":format!("{marker}\nwork")}}).to_string()).unwrap();
        assert!(native_evidence(&[native], marker));
    }

    #[tokio::test]
    async fn cancellation_is_durable_and_refused_after_submission_begins() {
        let home = Home::new();
        let receipt = make_receipt();
        accept_at(&home.0, &receipt, "work", None).await.unwrap();
        let mut dispatch = load(&home.0, &receipt.operation_id).await.unwrap().unwrap();
        dispatch.cancel("Explicit cancellation").await.unwrap();
        drop(dispatch);
        recover(&home.0, &listed(&home.0).await).await.unwrap();
        assert_eq!(
            load(&home.0, &receipt.operation_id)
                .await
                .unwrap()
                .unwrap()
                .record
                .summary
                .state,
            DeliveryState::Canceled
        );
        let next = make_receipt();
        accept_at(&home.0, &next, "next", None).await.unwrap();
        let mut dispatch = load(&home.0, &next.operation_id).await.unwrap().unwrap();
        dispatch
            .transition(DeliveryState::Submitting, None)
            .await
            .unwrap();
        assert!(dispatch.cancel("Too late").await.is_err());
    }

    #[tokio::test]
    async fn deletion_fences_future_acceptance_and_order_survives_restart() {
        let home = Home::new();
        let first = make_receipt();
        let second = make_receipt();
        accept_at(&home.0, &first, "first", None).await.unwrap();
        accept_at(&home.0, &second, "second", None).await.unwrap();
        recover(&home.0, &listed(&home.0).await).await.unwrap();
        assert_eq!(
            listed(&home.0)
                .await
                .iter()
                .map(|s| s.message_id.clone())
                .collect::<Vec<_>>(),
            vec![first.operation_id, second.operation_id]
        );
        std::fs::write(deleted_path(&home.0, "recipient").unwrap(), b"deleted").unwrap();
        assert!(accept_at(&home.0, &make_receipt(), "late", None)
            .await
            .is_err());
    }

    /// Ages the folder past the window in which a stamp is not trusted.
    #[cfg(unix)]
    fn settle(root: &Path) {
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(60);
        std::fs::File::open(root).unwrap().set_modified(old).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_held_listing_still_sees_what_another_writer_changed() {
        let home = Home::new();
        let first = make_receipt();
        accept_at(&home.0, &first, "first", None).await.unwrap();
        let mut inbox = Inbox::default();
        inbox.refresh(&home.0).await.unwrap();
        assert!(inbox.stamp.is_none(), "a folder this fresh may be changing within one clock tick");

        settle(&home.0);
        inbox.refresh(&home.0).await.unwrap();
        let held = inbox.pending.clone();
        assert!(inbox.stamp.is_some());
        inbox.refresh(&home.0).await.unwrap();
        assert!(Arc::ptr_eq(&held, &inbox.pending), "nothing moved, so nothing is listed again");

        // Neither write goes through this `Inbox`, as another process's would not.
        accept_at(&home.0, &make_receipt(), "second", None).await.unwrap();
        inbox.refresh(&home.0).await.unwrap();
        assert_eq!(inbox.pending.len(), 2);
        settle(&home.0);
        inbox.refresh(&home.0).await.unwrap();
        load(&home.0, &first.operation_id).await.unwrap().unwrap().submitted().await.unwrap();
        inbox.refresh(&home.0).await.unwrap();
        assert_eq!((inbox.pending.len(), inbox.all.len()), (1, 2));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_retried_failure_is_pending_again() {
        let home = Home::new();
        let receipt = make_receipt();
        accept_at(&home.0, &receipt, "work", None).await.unwrap();
        let mut dispatch = load(&home.0, &receipt.operation_id).await.unwrap().unwrap();
        dispatch.transition(DeliveryState::Failed, None).await.unwrap();
        settle(&home.0);
        let mut inbox = Inbox::default();
        inbox.refresh(&home.0).await.unwrap();
        assert!(inbox.pending.is_empty());
        dispatch.retry().await.unwrap();
        inbox.refresh(&home.0).await.unwrap();
        assert_eq!(inbox.pending.len(), 1);
    }

    /// The reader `list` replaced: one file after another, remembering nothing.
    fn one_by_one(root: &Path) -> (Vec<DeliverySummary>, bool) {
        let (mut found, mut whole) = (vec![], true);
        for entry in std::fs::read_dir(root).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().is_none_or(|extension| extension != "json") { continue; }
            let record = std::fs::read(&path).ok().and_then(|bytes| serde_json::from_slice::<Record>(&bytes).ok());
            match record.filter(|record| record.version == 1) {
                Some(record) => found.push(record.summary),
                None => whole = false,
            }
        }
        found.sort_by(|a, b| a.accepted_at.cmp(&b.accepted_at).then(a.message_id.cmp(&b.message_id)));
        (found, whole)
    }

    fn json(value: &impl Serialize) -> serde_json::Value {
        serde_json::to_value(value).unwrap()
    }

    fn assert_same(inbox: &Inbox, root: &Path) {
        let (all, whole) = one_by_one(root);
        let pending = all.iter().filter(|d| is_pending(d.state)).collect::<Vec<_>>();
        assert_eq!(json(&*inbox.pending), json(&pending));
        assert_eq!(json(&*inbox.all), json(&all));
        assert_eq!(inbox.complete, whole);
    }

    #[tokio::test]
    async fn recovery_through_a_held_inbox_matches_reading_every_message_again() {
        use DeliveryState::*;
        let home = Home::new();
        std::fs::create_dir_all(&home.0).unwrap();
        let native = home.0.join("native.jsonl");
        let mut lines = String::new();
        for i in 0..4_000 {
            let id = format!("message-{i}");
            // Few are mid-submission: recovering one syncs it to disk.
            let state = if i % 100 == 7 { Submitting } else { [Accepted, Submitted, Failed, Uncertain, Canceled][i % 5] };
            if i % 200 == 7 {
                lines += &json(&serde_json::json!({"type":"user", "message":{"content":format!("[Carbon delivery {id}]")}})).to_string();
                lines.push('\n');
            }
            let bytes = serde_json::to_vec(&serde_json::json!({
                "version": if i % 211 == 0 { 2 } else { 1 },
                // Shared times, so ties fall to the ID.
                "summary": {"messageId": id, "requestId": id, "sessionId": format!("session-{}", i % 40), "fromSessionId": null,
                    "state": state, "acceptedAt": format!("2026-01-01T00:{:02}:00Z", i * 7 % 60), "detail": null},
                "prompt": "work".repeat(i % 300), "sender": null, "evidence": [native],
            })).unwrap();
            let path = home.0.join(format!("{}.json", receipts::hash(id.as_bytes())));
            match i % 97 {
                1 => std::fs::write(&path, &bytes[..bytes.len() / 2]).unwrap(),
                2 => std::fs::write(&path, b"").unwrap(),
                3 => std::fs::create_dir(&path).unwrap(),
                4 => {
                    // A crash before the rename leaves the new bytes beside the old record.
                    std::fs::write(path.with_extension("json.carbon-crashed"), &bytes[..40]).unwrap();
                    std::fs::write(&path, bytes).unwrap();
                }
                _ => std::fs::write(&path, bytes).unwrap(),
            }
        }
        std::fs::write(native, lines).unwrap();

        let mut inbox = Inbox::default();
        inbox.refresh(&home.0).await.unwrap();
        assert_same(&inbox, &home.0);
        assert!(!inbox.complete);
        recover(&home.0, &inbox.pending.clone()).await.unwrap();
        inbox.refresh(&home.0).await.unwrap();
        assert_same(&inbox, &home.0);
        assert!(inbox.pending.iter().all(|d| d.state != Submitting));
        let recovered = |state| inbox.all.iter().filter(|d| d.state == state && d.detail.is_some()).count();
        assert!(recovered(Submitted) > 0 && recovered(Uncertain) > 0);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn recovery_is_seen_through_a_listing_held_from_before_it() {
        let home = Home::new();
        let receipt = make_receipt();
        accept_at(&home.0, &receipt, "work", None).await.unwrap();
        accept_at(&home.0, &make_receipt(), "waiting", None).await.unwrap();
        load(&home.0, &receipt.operation_id).await.unwrap().unwrap().transition(DeliveryState::Submitting, None).await.unwrap();
        settle(&home.0);
        let mut inbox = Inbox::default();
        inbox.refresh(&home.0).await.unwrap();
        assert!(inbox.stamp.is_some(), "a readable, settled folder is not listed again");
        let held = inbox.pending.clone();
        inbox.refresh(&home.0).await.unwrap();
        assert!(Arc::ptr_eq(&held, &inbox.pending));

        recover(&home.0, &held).await.unwrap();
        inbox.refresh(&home.0).await.unwrap();
        assert_same(&inbox, &home.0);
        assert!(inbox.pending.iter().any(|d| d.state == DeliveryState::Uncertain));
    }
}
