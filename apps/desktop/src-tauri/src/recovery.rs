use anyhow::{bail, Result};
use carbon_proto::DeliveryState;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    events::{AgentEventPayload, ApprovalPolicy},
    orchestration::{inbox, receipts, tasks},
    session::{manager, Harness},
    sink::Sink,
    store,
};

pub(crate) const CONTINUATION: &str = "Continue the interrupted work. First reconcile the current files, repository state and any external side effects with the conversation. Verify what already completed before repeating any action. The previous process's permission and question callbacks have expired; request fresh approval if needed.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "snake_case")]
pub enum RecoveryKind {
    Session,
    Delivery,
    Task,
    Operation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "snake_case")]
pub enum RecoveryAction {
    Resume,
    Retry,
    Inspect,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct RecoveryItem {
    pub id: String,
    pub kind: RecoveryKind,
    pub session_id: String,
    pub session_exists: bool,
    pub title: String,
    pub reason: String,
    pub action: RecoveryAction,
    pub details: serde_json::Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum HandoffKind {
    Login,
    Interruption,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Handoff {
    kind: HandoffKind,
    id: String,
    mode: ApprovalPolicy,
    allow_access: bool,
}

impl Handoff {
    fn operation(&self) -> String {
        match self.kind {
            HandoffKind::Login => format!("login-{}", self.id),
            HandoffKind::Interruption => format!("resume-{}", self.id),
        }
    }

    /// Check the mode the destination actually enforces before starting its process.
    pub(crate) fn check_access(&self, source: ApprovalPolicy, harness: Harness, mode: ApprovalPolicy) -> Result<()> {
        let effective = harness.controls().effective(mode);
        let limit = source.narrowest(self.mode);
        let external = matches!(harness, Harness::Acp(_));
        if limit == ApprovalPolicy::Plan && (external || effective != ApprovalPolicy::Plan) {
            bail!("The destination cannot continue in Plan mode.");
        }
        if !self.allow_access && (external || effective.rank() > limit.rank()) {
            bail!("Confirm the destination agent’s permissions before continuing.");
        }
        Ok(())
    }

    /// Startup may wait for a trust decision. Recheck the original failure before accepting mail.
    pub(crate) async fn check(&self, item: &store::SessionIndexItem, from: Harness) -> Result<()> {
        let session = &item.session_id;
        if item.archived || item.status == store::SessionStatus::InProgress {
            bail!("The conversation is no longer available for handoff.");
        }
        if inbox::find(&self.operation()).await?.is_some() {
            bail!("This continuation was already submitted. Check work recovery.");
        }
        let visible = list_work_recovery(Some(session.clone())).await?;
        match self.kind {
            HandoffKind::Login => {
                if !visible.is_empty() || inbox::awaiting_submission(session).await? {
                    bail!("Recovery has changed. Inspect the work recovery card before continuing.");
                }
                let page = store::read_session_page(session, None, 1).await?;
                let last = page.events.iter().rev().find(|event|
                    event.subagent.is_none() && matches!(event.payload, AgentEventPayload::TurnCompleted { .. }));
                if !last.is_some_and(|event| event.harness == from && event.id == self.id &&
                    matches!(event.payload, AgentEventPayload::TurnCompleted { auth_failed: true, .. })) {
                    bail!("The login failure has changed. Reopen the conversation.");
                }
            }
            HandoffKind::Interruption => check_resume(item, &self.id, &visible)?,
        }
        Ok(())
    }

    /// The caller holds the session lock from the source check through durable acceptance.
    pub(crate) async fn accept(&self, item: &store::SessionIndexItem, from: Harness) -> Result<()> {
        self.check(item, from).await?;
        let prompt = match self.kind {
            HandoffKind::Login => "Continue the interrupted work. Check the current files and any completed actions before repeating them.",
            HandoffKind::Interruption => CONTINUATION,
        };
        accept_continuation(&item.session_id, self.operation(), prompt).await?;
        Ok(())
    }
}

/// An interruption cannot be resumed while another delivery needs inspection.
pub(crate) fn check_resume(item: &store::SessionIndexItem, id: &str, visible: &[RecoveryItem]) -> Result<()> {
    check_interruption(item, id)?;
    if !visible.iter().any(|row| row.kind == RecoveryKind::Session && row.id == id && row.action == RecoveryAction::Resume) {
        bail!("This session has pending or uncertain work. Inspect its recovery details before continuing.");
    }
    Ok(())
}

/// Both recovery paths use the same delivery identity and cancellation fence.
pub(crate) async fn accept_continuation(session_id: &str, operation_id: String, prompt: &str) -> Result<carbon_proto::DeliverySummary> {
    let _fence = tasks::acceptance(session_id, &operation_id).await?;
    inbox::accept(&carbon_proto::OperationReceipt {
        request_id: operation_id.clone(), operation_id, session_id: session_id.into(), worktree_name: None,
    }, prompt, None).await
}

/// Read durable outcomes without conflating them with session read/unread status.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn list_work_recovery(
    session_id: Option<String>,
) -> Result<Vec<RecoveryItem>, crate::Fail> {
    // Narrowed to the session first: this runs each time one is opened, and what
    // follows costs a file read per item.
    let wanted = |id: &str| session_id.as_ref().is_none_or(|wanted| wanted == id);
    let sessions = store::cached_index().await?;
    let deliveries = inbox::recovery_deliveries().await.unwrap_or_else(|error| {
        eprintln!("[recovery inbox] {error:#}");
        Default::default()
    });
    let deliveries = deliveries.iter().filter(|d| wanted(&d.session_id)).collect::<Vec<_>>();
    let tasks = tasks::interrupted_tasks(session_id.as_deref()).await.unwrap_or_else(|error| {
        eprintln!("[recovery tasks] {error:#}");
        vec![]
    });
    let operations = receipts::interruptions().await.unwrap_or_else(|error| {
        eprintln!("[recovery receipts] {error:#}");
        vec![]
    });
    let title = |id: &str| {
        sessions
            .iter()
            .find(|s| s.session_id == id)
            .map(|s| s.title.clone())
            .unwrap_or_else(|| "Reserved or removed session".into())
    };
    let exists = |id: &str| sessions.iter().any(|s| s.session_id == id);
    let mut acknowledged = std::collections::HashSet::new();
    for delivery in deliveries.iter().filter(|d| d.state == DeliveryState::Uncertain) {
        if is_acknowledged(&delivery.session_id, &delivery.message_id).await {
            acknowledged.insert(delivery.message_id.clone());
        }
    }
    let mut items = vec![];
    for session in sessions.iter().filter(|s| wanted(&s.session_id)) {
        let Some(interruption) = session
            .interruption
            .as_ref()
            .filter(|i| i.resumed_at.is_none())
        else {
            continue;
        };
        let pending = deliveries.iter().any(|d| {
            d.session_id == session.session_id
                && matches!(d.state, DeliveryState::Accepted | DeliveryState::Submitting)
        }) || deliveries.iter().any(|d| {
            d.session_id == session.session_id
                && d.state == DeliveryState::Uncertain
                && !acknowledged.contains(&d.message_id)
        });
        items.push(RecoveryItem {
            id: interruption.id.clone(),
            kind: RecoveryKind::Session,
            session_id: session.session_id.clone(),
            session_exists: true,
            title: session.title.clone(),
            reason: interruption.message.clone(),
            action: if pending || session.archived {
                RecoveryAction::Inspect
            } else {
                RecoveryAction::Resume
            },
            details: serde_json::to_value(interruption).map_err(anyhow::Error::from)?,
        });
    }
    for delivery in deliveries
        .iter()
        .filter(|d| matches!(d.state, DeliveryState::Uncertain | DeliveryState::Failed))
    {
        let tracked = tasks::is_tracked(&delivery.message_id).await.unwrap_or(false);
        items.push(RecoveryItem {
            id: delivery.message_id.clone(),
            kind: RecoveryKind::Delivery,
            session_id: delivery.session_id.clone(),
            session_exists: exists(&delivery.session_id),
            title: title(&delivery.session_id),
            reason: delivery
                .detail
                .clone()
                .unwrap_or_else(|| "Message delivery did not complete.".into()),
            action: if delivery.state == DeliveryState::Failed
                && !tracked
                && exists(&delivery.session_id)
            {
                RecoveryAction::Retry
            } else {
                RecoveryAction::Inspect
            },
            details: serde_json::to_value(delivery).map_err(anyhow::Error::from)?,
        });
    }
    for task in &tasks {
        items.push(RecoveryItem {
            id: task.task_id.clone(),
            kind: RecoveryKind::Task,
            session_id: task.child_session_id.clone(),
            session_exists: exists(&task.child_session_id),
            title: title(&task.child_session_id),
            reason: task
                .result
                .as_ref()
                .map(|r| r.text.clone())
                .unwrap_or_else(|| "Delegated work was interrupted.".into()),
            action: RecoveryAction::Inspect,
            details: serde_json::to_value(task).map_err(anyhow::Error::from)?,
        });
    }
    for (receipt, reason) in operations.into_iter().filter(|(receipt, _)| wanted(&receipt.session_id)) {
        items.push(RecoveryItem {
            id: receipt.operation_id.clone(),
            kind: RecoveryKind::Operation,
            session_id: receipt.session_id.clone(),
            session_exists: exists(&receipt.session_id),
            title: title(&receipt.session_id),
            reason,
            action: RecoveryAction::Inspect,
            details: serde_json::to_value(receipt).map_err(anyhow::Error::from)?,
        });
    }
    let mut visible = vec![];
    for item in items {
        if !is_acknowledged(&item.session_id, &item.id).await {
            visible.push(item);
        }
    }
    Ok(visible)
}

/// Resume uses a stable inbox identity, so repeated clicks or lost replies cannot send twice.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn recover_work(
    session_id: String,
    id: String,
    action: RecoveryAction,
    sink: Sink,
) -> Result<serde_json::Value, crate::Fail> {
    let delivery = match action {
        RecoveryAction::Resume => manager().accept_interruption(&session_id, &id).await?,
        RecoveryAction::Retry => {
            if tasks::is_tracked(&id).await? {
                return Err(anyhow::anyhow!("This delivery belongs to a delegated task. Inspect its immutable result before starting another task.").into());
            }
            inbox::retry_failed(&session_id, &id).await?
        }
        RecoveryAction::Inspect => {
            return Err(anyhow::anyhow!("Inspect this outcome before continuing.").into())
        }
    };
    sink.emit(
        "recovery_changed",
        &serde_json::json!({"sessionId":session_id}),
    )
    .ok();
    Ok(serde_json::to_value(delivery).map_err(anyhow::Error::from)?)
}

/// An old button must never start work against a newer interruption.
pub(crate) fn check_interruption(item: &store::SessionIndexItem, id: &str) -> Result<()> {
    if !item
        .interruption
        .as_ref()
        .is_some_and(|i| i.id == id && i.resumed_at.is_none())
    {
        bail!("This interruption has already been handled or replaced. Refresh the session before resuming.");
    }
    if item.archived {
        bail!("Unarchive the session before resuming.");
    }
    Ok(())
}

/// An acknowledgement hides a past outcome without changing its delivery fence or immutable result.
async fn acknowledgement_path(session_id: &str, id: &str) -> Result<std::path::PathBuf> {
    let key = receipts::fingerprint(&(session_id, id))?;
    Ok(store::get_home_app_dir()
        .await?
        .join("recovery-acknowledged")
        .join(format!("{key}.json")))
}

/// Whether the reader dismissed this interrupted work.
pub(crate) async fn is_acknowledged(session_id: &str, id: &str) -> bool {
    let result: Result<bool> = async {
        let path = acknowledgement_path(session_id, id).await?;
        match tokio::fs::read(path).await {
            Ok(bytes) => Ok(bytes == b"acknowledged"),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error.into()),
        }
    }
    .await;
    result.unwrap_or_else(|error| {
        eprintln!("[recovery acknowledgement] {error:#}");
        false
    })
}

/// Dismiss is durable and idempotent, and never replays or cancels the underlying work.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn dismiss_work_recovery(
    session_id: String,
    id: String,
    sink: Sink,
) -> Result<bool, crate::Fail> {
    if !is_acknowledged(&session_id, &id).await {
        if !list_work_recovery(Some(session_id.clone()))
            .await?
            .iter()
            .any(|item| item.id == id)
        {
            return Err(anyhow::anyhow!(
                "This recovery outcome no longer exists. Refresh before dismissing."
            )
            .into());
        }
        let path = acknowledgement_path(&session_id, &id).await?;
        let key = receipts::fingerprint(&(session_id.as_str(), id.as_str()))?;
        let (_, lock) = receipts::locked_path(path.parent().unwrap(), &key).await?;
        tokio::task::spawn_blocking(move || -> Result<()> {
            let _lock = lock;
            store::write_private_atomic(&path, b"acknowledged")?;
            #[cfg(unix)]
            std::fs::File::open(path.parent().unwrap())?.sync_all()?;
            Ok(())
        })
        .await
        .map_err(anyhow::Error::from)??;
    }
    sink.emit(
        "recovery_changed",
        &serde_json::json!({"sessionId":session_id}),
    )
    .ok();
    Ok(true)
}
