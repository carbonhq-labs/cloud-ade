//! One terminal sample per live, composer-initiated turn. See docs/product-metrics.md.

use std::{cell::Cell, future::Future, time::Instant};

use crate::{
    analytics,
    events::{AgentEventPayload as Payload, BlockType, DeltaEvent, TurnStatus},
    harness::Harness,
};
use serde_json::json;

tokio::task_local! {
    // The manager also handles agents, automations and retries. Only the command
    // can mark a send as human, and only its inline delivery can claim it.
    static COMPOSER: Cell<Option<Request>>;
}

/// Keep pre-delivery failures here until the session or queue takes ownership.
pub(crate) async fn composer<T, E>(
    harness: Harness,
    send: impl Future<Output = Result<T, E>>,
) -> Result<T, E> {
    // The reader task that finishes the turn no longer has the browser's preference.
    let allowed = analytics::CLIENT_LEVEL.try_with(|level| *level).unwrap_or_default()
        == crate::settings::AnalyticsLevel::Full;
    let request = (allowed && !analytics::client_counts()).then(|| Request::new(harness, false));
    COMPOSER
        .scope(Cell::new(request), async {
            let result = send.await;
            if result.is_err() {
                Turn::claim().finish(Outcome::Prepare);
            }
            result
        })
        .await
}

pub(crate) fn launch_failed() {
    Turn::claim().finish(Outcome::Launch);
}

#[derive(Debug, Default)]
pub(crate) struct Turn(Option<Request>);

#[derive(Debug)]
struct Request {
    family: &'static str,
    queued: bool,
    start: Instant,
    first: Option<&'static str>,
    tools: u8,
}

pub(crate) fn stranded(harness: Harness) {
    Turn::queued(harness, true).finish(Outcome::Stranded);
}

enum Outcome {
    Success,
    Interrupted,
    Prepare,
    Launch,
    Delivery,
    Stranded,
    ProcessExit,
    Auth,
    Agent,
}

// Pi's abort_and_queue fixture reports Stop as an ordinary error.
pub(crate) const PI_ABORT: &str = "This operation was aborted";

pub(crate) fn stopped(reason: &str, family: &str, failed: bool, pi_abort: bool) -> bool {
    reason.starts_with("aborted")
        || matches!(reason, "cancelled" | "canceled" | "interrupted" | "stopped")
        || (family == "pi" && failed && reason == "error" && pi_abort)
}

impl Turn {
    /// A second claim is empty, even if a snapshot read fails after submission.
    pub(crate) fn claim() -> Self {
        Self(COMPOSER.try_with(Cell::take).ok().flatten())
    }

    pub(crate) fn is_human(&self) -> bool {
        self.0.is_some()
    }

    pub(crate) fn queued(harness: Harness, human: bool) -> Self {
        Self(human.then(|| Request::new(harness, true)))
    }

    pub(crate) fn delivery_failed(&mut self) {
        self.finish(Outcome::Delivery);
    }

    pub(crate) fn completed(&mut self) {
        self.finish(Outcome::Success);
    }

    /// The caller filters subagents. A model retry or task notification cannot arm a turn.
    pub(crate) fn observe(&mut self, payload: &Payload) {
        let Some(request) = &mut self.0 else { return };
        match payload {
            Payload::Delta(DeltaEvent::BlockStart {
                block_type: BlockType::Text | BlockType::ToolUse { .. },
                ..
            })
            | Payload::AssistantText { .. } => request.output(),
            Payload::ToolCallStarted { .. } => {
                request.output();
                request.tools = request.tools.saturating_add(1);
            }
            Payload::TurnCompleted {
                status,
                stop_reason,
                auth_failed,
                final_text,
                ..
            } => {
                let reason = stop_reason.as_deref().unwrap_or_default();
                let outcome = if stopped(
                    reason,
                    request.family,
                    *status == TurnStatus::Error,
                    final_text.as_deref() == Some(PI_ABORT),
                ) {
                    Outcome::Interrupted
                } else if reason == "process_exited" {
                    Outcome::ProcessExit
                } else if *auth_failed {
                    Outcome::Auth
                } else if *status == TurnStatus::Error {
                    Outcome::Agent
                } else {
                    Outcome::Success
                };
                self.finish(outcome);
            }
            _ => {}
        }
    }

    fn finish(&mut self, outcome: Outcome) {
        let Some(request) = self.0.take() else { return };
        let elapsed = match outcome {
            Outcome::Stranded => "none",
            _ => bucket(request.start.elapsed().as_secs()),
        };
        let (outcome, failure) = match outcome {
            Outcome::Success => ("success", "none"),
            Outcome::Interrupted => ("interrupted", "none"),
            Outcome::Prepare => ("error", "prepare"),
            Outcome::Launch => ("error", "launch"),
            Outcome::Delivery => ("error", "delivery"),
            Outcome::Stranded => ("error", "stranded"),
            Outcome::ProcessExit => ("error", "process_exit"),
            Outcome::Auth => ("error", "auth"),
            Outcome::Agent => ("error", "agent"),
        };
        let properties = json!({
            "harness": request.family,
            "queued": request.queued,
            "outcome": outcome,
            "failure": failure,
            "first_output": request.first.unwrap_or("none"),
            "elapsed": elapsed,
            "tools": match request.tools {
                0 => "0",
                1 => "1",
                2..=5 => "2_5",
                6..=20 => "6_20",
                _ => "21_plus",
            },
        });
        #[cfg(not(test))]
        analytics::track("human_request_finished", properties);
        #[cfg(test)]
        tests::REPORTS.with(|reports| reports.borrow_mut().push(properties));
    }
}

impl Request {
    fn new(harness: Harness, queued: bool) -> Self {
        // ACP and unknown harnesses carry arbitrary names even though Harness is Copy.
        let family = match harness {
            Harness::ClaudeCode => "claude_code",
            Harness::Codex => "codex",
            Harness::Pi => "pi",
            Harness::Grok => "grok",
            Harness::Fx => "fx",
            Harness::Vibe => "vibe",
            Harness::Acp(_) => "acp",
            Harness::Other(_) => "other",
        };
        Self {
            family,
            queued,
            start: Instant::now(),
            first: None,
            tools: 0,
        }
    }

    fn output(&mut self) {
        self.first
            .get_or_insert_with(|| bucket(self.start.elapsed().as_secs()));
    }
}

fn bucket(seconds: u64) -> &'static str {
    match seconds {
        0 => "lt_1s",
        1..=4 => "1_5s",
        5..=14 => "5_15s",
        15..=59 => "15_60s",
        60..=299 => "1_5m",
        300..=899 => "5_15m",
        _ => "15m_plus",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    thread_local! {
        pub(super) static REPORTS: RefCell<Vec<serde_json::Value>> = const { RefCell::new(Vec::new()) };
    }

    fn reports() -> Vec<serde_json::Value> {
        REPORTS.with(|reports| reports.take())
    }

    fn result(status: TurnStatus, reason: &str) -> Payload {
        Payload::TurnCompleted {
            status,
            stop_reason: Some(reason.into()),
            final_text: Some("/private/secret-error".into()),
            auth_failed: false,
            usage: None,
            duration_ms: None,
            head: None,
        }
    }

    #[tokio::test]
    async fn a_restricted_client_cannot_arm_a_later_completion() {
        use crate::settings::AnalyticsLevel::{Minimal, Off};
        for level in [Minimal, Off] {
            let turn = analytics::CLIENT_LEVEL
                .scope(level, composer(Harness::Codex, async { Ok::<_, ()>(Turn::claim()) }))
                .await.unwrap();
            assert!(!turn.is_human());
        }
    }

    #[tokio::test]
    async fn only_the_local_composer_can_arm_a_turn() {
        assert!(!Turn::claim().is_human());
        let send = async {
            assert!(!Turn::claim().is_human());
            Err::<(), _>("private")
        };
        let _ = analytics::CLIENT_COUNTS
            .scope(true, composer(Harness::Codex, send))
            .await;
        assert!(reports().is_empty());

        let mut turn = composer(Harness::Codex, async {
            let turn = Turn::claim();
            assert!(turn.is_human());
            assert!(!Turn::claim().is_human());
            Ok::<_, ()>(turn)
        })
        .await
        .unwrap();
        composer(Harness::Codex, async { Ok::<_, ()>(()) })
            .await
            .unwrap();
        turn.observe(&result(TurnStatus::Success, "end_turn"));
        turn.observe(&result(TurnStatus::Error, "process_exited"));
        let events = reports();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["outcome"], "success");
        assert_eq!(events[0]["queued"], false);
    }

    #[tokio::test]
    async fn launch_and_preparation_errors_are_counted_once_even_without_a_child() {
        let _ = composer(Harness::Acp("private-name"), async {
            launch_failed();
            Err::<(), _>("/private/error")
        })
        .await;
        let _ = composer(Harness::Other("private-name"), async {
            Err::<(), _>("private")
        })
        .await;
        let events = reports();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["failure"], "launch");
        assert_eq!(events[0]["harness"], "acp");
        assert_eq!(events[1]["failure"], "prepare");
        assert_eq!(events[1]["harness"], "other");
        assert!(!json!(events).to_string().contains("private"));
    }

    #[test]
    fn only_a_delivered_human_batch_can_complete_and_a_failed_write_cannot_complete_twice() {
        Turn::queued(Harness::Fx, false).completed();
        let mut batch = Turn::queued(Harness::Fx, true);
        batch.delivery_failed();
        batch.completed();
        stranded(Harness::Fx);
        let events = reports();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["failure"], "delivery");
        assert_eq!(events[1]["failure"], "stranded");
        assert_eq!(events[1]["elapsed"], "none");
    }

    #[test]
    fn captures_count_main_turn_once_even_with_background_results() {
        use crate::harness::claude_code::{mapper::Mapper, parser};
        for (capture, expected) in [
            (
                include_str!("harness/claude_code/fixtures/complex.jsonl"),
                "success",
            ),
            (
                include_str!("harness/claude_code/fixtures/interrupted_tools.jsonl"),
                "interrupted",
            ),
        ] {
            let mut mapper = Mapper::default();
            let mut turn = Turn::queued(Harness::ClaudeCode, true);
            for line in capture.lines().filter(|line| !line.is_empty()) {
                if let Ok(Some(event)) = mapper.map(parser::parse_line(line).unwrap()) {
                    if event.subagent.is_none() {
                        turn.observe(&event.payload);
                    }
                }
            }
            let events = reports();
            assert_eq!(events.len(), 1);
            assert_eq!(events[0]["outcome"], expected);
            assert_ne!(events[0]["first_output"], "none");
            assert_ne!(events[0]["tools"], "0");
        }
    }

    #[test]
    fn payload_is_closed_and_first_output_survives_retries() {
        use crate::events::{BlockRef, ToolType};
        use std::time::Duration;
        let mut turn = Turn::queued(Harness::Acp("private"), true);
        turn.observe(&Payload::Delta(DeltaEvent::BlockStart {
            block: BlockRef {
                message_id: "private".into(),
                index: 0,
            },
            block_type: BlockType::Thinking,
        }));
        let request = turn.0.as_mut().unwrap();
        assert!(request.first.is_none());
        request.start = Instant::now() - Duration::from_secs(8);
        turn.observe(&Payload::AssistantText {
            text: "private".into(),
            block: None,
            started_at: None,
        });
        turn.0.as_mut().unwrap().start = Instant::now() - Duration::from_secs(100);
        turn.observe(&Payload::ModelRequestStarted);
        turn.observe(&Payload::ToolCallStarted {
            name: "private".into(),
            call_id: "private".into(),
            input: json!("private"),
            tool_type: ToolType::Other,
            raw_input: None,
            title: None,
        });
        turn.observe(&result(TurnStatus::Error, "private"));
        assert_eq!(
            reports(),
            vec![json!({
                "harness": "acp", "queued": true, "outcome": "error", "failure": "agent",
                "first_output": "5_15s", "elapsed": "1_5m", "tools": "1",
            })]
        );
    }

    #[test]
    fn stops_precede_harness_status_and_exits_are_failures() {
        for reason in ["interrupted", "cancelled", "aborted_tools", "aborted"] {
            Turn::queued(Harness::Codex, true).observe(&result(TurnStatus::Success, reason));
        }
        let mut pi = result(TurnStatus::Error, "error");
        if let Payload::TurnCompleted { final_text, .. } = &mut pi {
            *final_text = Some("This operation was aborted".into());
        }
        Turn::queued(Harness::Pi, true).observe(&pi);
        let events = reports();
        assert_eq!(events.len(), 5);
        assert!(events.iter().all(|e| e["outcome"] == "interrupted"));
        Turn::queued(Harness::Pi, true).observe(&result(TurnStatus::Error, "process_exited"));
        assert_eq!(reports()[0]["failure"], "process_exit");
    }
}
