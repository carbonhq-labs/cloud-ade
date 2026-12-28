//! What fills a session's context window, as the CLI itself counts it.
//!
//! `get_context_usage` is answered by the running child with no model call,
//! mid-turn included. Only that child holds the conversation, so a session
//! with no child has no breakdown and the reader keeps the total alone.

use super::control::{ControlLine, ControlRequest};
use super::parser::{self, ClaudeCodeEvent, StreamFrame, SystemEvent};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{HashMap, VecDeque},
    sync::Mutex,
    time::Duration,
};
use tokio::io::{AsyncBufRead, Lines};
use tokio::sync::oneshot;
use ts_rs::TS;

/// One slice of the window. `kind` is the CLI's own word — `used`, `deferred`,
/// `buffer` or `free` — kept a string so one it adds later costs nothing here.
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct ContextCategory {
    pub id: String,
    pub name: String,
    pub tokens: u64,
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct ContextBreakdown {
    pub categories: Vec<ContextCategory>,
    /// The `used` categories summed; the buffer and deferred tools are outside it.
    pub used_tokens: u64,
    pub max_tokens: u64,
}

/// Callers waiting on a `control_response`, by the request id each minted.
/// Process-wide because the ids are unique and the read loop that delivers
/// holds no `Session`.
static WAITING: Mutex<Option<HashMap<String, oneshot::Sender<Value>>>> = Mutex::new(None);

/// Registers before the request is written, so a fast reply cannot beat it.
pub fn wait_for(request_id: &str) -> oneshot::Receiver<Value> {
    let (tx, rx) = oneshot::channel();
    let mut waiting = WAITING.lock().expect("context waiters mutex poisoned");
    waiting.get_or_insert_default().insert(request_id.to_string(), tx);
    rx
}

/// Drops a waiter whose reply never came, or the map grows by one per dead child.
pub fn forget(request_id: &str) {
    if let Some(waiting) = WAITING.lock().expect("context waiters mutex poisoned").as_mut() {
        waiting.remove(request_id);
    }
}

/// Hands a `control_response` to whoever asked. Most are acks nobody waits on.
pub fn deliver(response: &Value) {
    let Some(id) = response["request_id"].as_str() else { return };
    let waiter = WAITING
        .lock()
        .expect("context waiters mutex poisoned")
        .as_mut()
        .and_then(|waiting| waiting.remove(id));
    if let Some(tx) = waiter {
        let _ = tx.send(response.clone());
    }
}

/// Reads the reply field by field: an odd category costs that row, never the
/// answer. `None` for an error reply or one with no window size.
pub fn parse(response: &Value) -> Option<ContextBreakdown> {
    if response["subtype"] != "success" {
        return None;
    }
    let body = &response["response"];
    let categories = body["categories"]
        .as_array()?
        .iter()
        .filter_map(|category| {
            let kind = match category["kind"].as_str() {
                Some(kind) => kind,
                None if category["isDeferred"] == true => "deferred",
                None => "used",
            };
            Some(ContextCategory {
                id: category["id"].as_str()?.to_string(),
                name: category["name"].as_str()?.to_string(),
                tokens: category["tokens"].as_u64()?,
                kind: kind.to_string(),
            })
        })
        .collect();

    Some(ContextBreakdown {
        categories,
        used_tokens: body["totalTokens"].as_u64()?,
        max_tokens: window(response)?,
    })
}

/// The window size alone. `None` for a plain ack.
fn window(response: &Value) -> Option<u64> {
    if response["subtype"] != "success" {
        return None;
    }
    response["response"]["maxTokens"].as_u64().filter(|max| *max > 0)
}

/// The most stdout, in bytes, a held close lets pile up.
const MAX_BACKLOG: usize = 1024 * 1024;

/// The window the CLI compacts against, kept for the turn log by asking for a
/// report of its own.
///
/// Asked at a turn's first main-thread `message_start`, not at `init`: the
/// server settles the limit with the first model response, so a new child asked
/// any earlier answers with the model's own window. For the same reason only
/// the reply to that request counts, never one the panel asked for.
#[derive(Debug, Default)]
pub struct WindowWatch {
    /// The model `init` last named, and the one that last answered, kept across
    /// turns: a turn can end on another model than it began on. The two spell one
    /// model differently, so each is compared only with its own kind.
    session_model: Option<String>,
    answering: Option<String>,
    asked: bool,
    pending: Option<String>,
    reported: Option<u64>,
    /// This model's last report failed to come in time, so its turns are not held
    /// again until one does.
    slow: bool,
}

impl WindowWatch {
    /// The request to send on this line, if it is one to ask at: once a turn,
    /// and again when another model takes the turn over.
    pub fn due(&mut self, event: &ClaudeCodeEvent) -> Option<ControlLine<'static>> {
        match event {
            ClaudeCodeEvent::System(SystemEvent::Init { model, .. }) => {
                if self.session_model.as_ref() != Some(model) {
                    self.forget();
                    self.answering = None;
                    self.session_model = Some(model.clone());
                }
                self.asked = false;
                None
            }
            ClaudeCodeEvent::StreamEvent {
                event: StreamFrame::MessageStart { message },
                parent_tool_use_id: None,
                ..
            } => {
                if let Some(model) = &message.model {
                    if self.answering.as_ref().is_some_and(|before| before != model) {
                        self.forget();
                        self.asked = false;
                    }
                    self.answering = Some(model.clone());
                }
                if std::mem::replace(&mut self.asked, true) {
                    return None;
                }
                let ask = ControlLine::new(ControlRequest::GetContextUsage);
                self.pending = Some(ask.request_id.clone());
                Some(ask)
            }
            _ => None,
        }
    }

    /// Another model has another window, and a reply still on its way is about
    /// the old one.
    fn forget(&mut self) {
        self.reported = None;
        self.pending = None;
        self.slow = false;
    }

    /// Reads a `control_response`. True when it answered the request now open.
    pub fn take(&mut self, response: &Value) -> bool {
        if self.pending.is_none() || response["request_id"].as_str() != self.pending.as_deref() {
            return false;
        }
        self.pending = None;
        self.slow = false;
        self.reported = window(response).or(self.reported);
        true
    }

    pub fn reported(&self) -> Option<u64> {
        self.reported
    }

    pub fn answering(&self) -> Option<&str> {
        self.answering.as_deref()
    }

    /// Whether a turn closing now would log a window nobody has confirmed.
    pub fn unsettled(&self) -> bool {
        self.pending.is_some() && self.reported.is_none() && !self.slow
    }

    /// Holds a turn's `result` until its report lands, since a short turn beats
    /// it and the log is never rewritten. Stdout keeps draining into `backlog`,
    /// which the read loop takes before anything newer.
    pub async fn settle<R: AsyncBufRead + Unpin>(
        &mut self,
        lines: &mut Lines<R>,
        backlog: &mut VecDeque<String>,
        wait: Duration,
    ) {
        if !self.unsettled() {
            return;
        }
        let deadline = tokio::time::Instant::now() + wait;
        let mut held = 0;
        // Both checked here, since `timeout_at` lets a line that is ready through
        // past its deadline.
        while held < MAX_BACKLOG && tokio::time::Instant::now() < deadline {
            match tokio::time::timeout_at(deadline, lines.next_line()).await {
                Ok(Ok(Some(line))) => match parser::parse_line(&line) {
                    Ok(ClaudeCodeEvent::ControlResponse { response }) => {
                        let ours = self.take(&response);
                        deliver(&response);
                        if ours {
                            return;
                        }
                    }
                    _ => {
                        held += line.len();
                        backlog.push_back(line);
                    }
                },
                // The pipe closed or broke; the read loop meets that itself.
                Ok(_) => return,
                Err(_) => break,
            }
        }
        self.slow = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use serde_json::json;

    const CAPTURE: &str = include_str!("fixtures/context_usage.jsonl");

    fn capture() -> Value {
        serde_json::from_str::<Value>(CAPTURE.trim()).unwrap()["response"].clone()
    }

    #[test]
    fn parses_the_captured_reply() {
        let breakdown = parse(&capture()).unwrap();

        assert_eq!(breakdown.max_tokens, 1_000_000);
        assert_eq!(breakdown.used_tokens, 52_717);
        assert_eq!(breakdown.categories.len(), 9);
        let used: u64 = breakdown.categories.iter().filter(|c| c.kind == "used").map(|c| c.tokens).sum();
        assert_eq!(used, breakdown.used_tokens);
        let deferred = breakdown.categories.iter().find(|c| c.kind == "deferred").unwrap();
        assert_eq!((deferred.id.as_str(), deferred.tokens), ("system_tools_deferred", 20_453));
    }

    #[test]
    fn an_odd_category_costs_one_row() {
        let mut reply = capture();
        reply["response"]["categories"][0]["tokens"] = json!("many");

        assert_eq!(parse(&reply).unwrap().categories.len(), 8);
    }

    #[test]
    fn an_error_reply_is_no_breakdown() {
        assert_eq!(parse(&json!({"subtype": "error", "request_id": "r", "error": "nope"})), None);
    }

    #[test]
    fn only_a_context_report_carries_a_window() {
        assert_eq!(window(&capture()), Some(1_000_000));
        assert_eq!(window(&json!({"subtype": "success", "request_id": "r", "response": {}})), None);
        assert_eq!(window(&json!({"subtype": "error", "request_id": "r", "error": "nope"})), None);
    }

    #[tokio::test]
    async fn a_reply_reaches_only_its_asker() {
        let mine = wait_for("ctx-mine");
        let other = wait_for("ctx-other");

        deliver(&json!({"subtype": "success", "request_id": "ctx-mine", "response": {}}));

        assert_eq!(mine.await.unwrap()["request_id"], "ctx-mine");
        forget("ctx-other");
        assert!(other.await.is_err());
    }

    fn event(line: Value) -> ClaudeCodeEvent {
        parser::parse_line(&line.to_string()).unwrap()
    }

    fn start(model: &str, parent: Value) -> ClaudeCodeEvent {
        event(json!({
            "type": "stream_event", "session_id": "s", "parent_tool_use_id": parent,
            "event": { "type": "message_start", "message": { "id": "m", "model": model } },
        }))
    }

    fn init(model: &str) -> ClaudeCodeEvent {
        let line = include_str!("fixtures/compaction.jsonl")
            .lines()
            .find(|line| line.contains(r#""subtype":"init""#))
            .unwrap();
        let mut init: Value = serde_json::from_str(line).unwrap();
        init["model"] = model.into();
        event(init)
    }

    fn reply(id: &str, max: u64) -> Value {
        json!({"subtype": "success", "request_id": id, "response": {"maxTokens": max}})
    }

    #[test]
    fn a_turn_asks_once_and_again_for_another_model() {
        let mut watch = WindowWatch::default();
        for _turn in 0..2 {
            assert!(watch.due(&init("a[1m]")).is_none());
            assert!(watch.due(&start("sub", json!("toolu_1"))).is_none(), "a subagent has its own window");
            assert!(watch.due(&start("a", Value::Null)).is_some());
            assert!(watch.due(&start("a", Value::Null)).is_none());
        }
        assert!(watch.due(&start("b", Value::Null)).is_some());
        assert!(watch.due(&start("b", Value::Null)).is_none());
    }

    #[test]
    fn a_window_outlives_its_turn_but_not_its_model() {
        let mut watch = WindowWatch::default();
        watch.due(&init("a"));
        let ask = watch.due(&start("a", Value::Null)).unwrap();
        assert!(!watch.take(&reply("panel", 1_000_000)));
        assert!(watch.take(&reply(&ask.request_id, 400_000)));

        watch.due(&init("a"));
        assert_eq!(watch.reported(), Some(400_000));
        let late = watch.due(&start("a", Value::Null)).unwrap();

        assert_eq!(watch.answering(), Some("a"));
        watch.due(&init("b"));
        assert_eq!(watch.answering(), None, "the log's fallback must not name the old model");
        assert!(!watch.take(&reply(&late.request_id, 400_000)));
        assert_eq!(watch.reported(), None);
    }

    /// `init` names the same model both times, so only the answer tells.
    #[test]
    fn a_window_read_after_a_switch_does_not_reach_the_next_turns_model() {
        let mut watch = WindowWatch::default();
        watch.due(&init("a"));
        watch.due(&start("a", Value::Null)).unwrap();
        let switched = watch.due(&start("b", Value::Null)).unwrap();
        assert!(watch.take(&reply(&switched.request_id, 200_000)));

        watch.due(&init("a"));
        let back = watch.due(&start("a", Value::Null)).unwrap();
        assert_eq!(watch.reported(), None);
        assert!(watch.unsettled(), "the close waits for a's own window");
        assert!(watch.take(&reply(&back.request_id, 400_000)));
        assert_eq!(watch.reported(), Some(400_000));
    }

    fn asked() -> (WindowWatch, String) {
        let mut watch = WindowWatch::default();
        watch.due(&init("a"));
        let ask = watch.due(&start("a", Value::Null)).unwrap();
        (watch, ask.request_id)
    }

    #[tokio::test]
    async fn a_closing_turn_waits_for_its_report_and_keeps_every_other_line() {
        let (mut watch, id) = asked();
        let (mut child, stdout) = tokio::io::duplex(4096);
        let line = json!({"type": "control_response", "response": reply(&id, 400_000)});
        child.write_all(format!("one\ntwo\n{line}\nthree\n").as_bytes()).await.unwrap();
        let mut lines = BufReader::new(stdout).lines();
        let mut backlog = VecDeque::new();

        watch.settle(&mut lines, &mut backlog, Duration::from_secs(5)).await;

        assert_eq!(watch.reported(), Some(400_000));
        assert_eq!(backlog, ["one", "two"]);
        assert_eq!(lines.next_line().await.unwrap().as_deref(), Some("three"));
    }

    #[tokio::test]
    async fn a_silent_child_is_waited_for_once() {
        let (mut watch, _) = asked();
        let (_child, stdout) = tokio::io::duplex(64);
        let mut lines = BufReader::new(stdout).lines();
        let mut backlog = VecDeque::new();

        watch.settle(&mut lines, &mut backlog, Duration::from_millis(20)).await;
        assert_eq!(watch.reported(), None);

        watch.due(&init("a"));
        watch.due(&start("a", Value::Null)).unwrap();
        let second = watch.settle(&mut lines, &mut backlog, Duration::from_secs(60));
        tokio::time::timeout(Duration::from_secs(5), second).await.expect("no second wait");

        watch.due(&start("b", Value::Null)).unwrap();
        assert!(watch.unsettled(), "another model is waited for again");
    }

    #[tokio::test]
    async fn a_late_report_lets_later_turns_wait_again() {
        let (mut watch, id) = asked();
        let (_child, stdout) = tokio::io::duplex(64);
        let mut lines = BufReader::new(stdout).lines();
        watch.settle(&mut lines, &mut VecDeque::new(), Duration::from_millis(20)).await;
        assert!(watch.slow);

        assert!(watch.take(&reply(&id, 400_000)));
        assert!(!watch.slow);
    }

    #[tokio::test]
    async fn a_flood_ends_the_wait_and_loses_nothing() {
        let line = "x".repeat(1023);
        let flood = format!("{line}\n").repeat(3000);
        let (mut watch, _) = asked();
        let mut lines = BufReader::new(flood.as_bytes()).lines();
        let mut backlog = VecDeque::new();
        watch.settle(&mut lines, &mut backlog, Duration::from_secs(60)).await;
        assert!(backlog.len() * 1023 < MAX_BACKLOG + 1024);
        let mut rest = 0;
        while lines.next_line().await.unwrap().is_some() {
            rest += 1;
        }
        assert_eq!(backlog.len() + rest, 3000);

        let (mut watch, _) = asked();
        let mut lines = BufReader::new(flood.as_bytes()).lines();
        let mut backlog = VecDeque::new();
        watch.settle(&mut lines, &mut backlog, Duration::ZERO).await;
        assert!(backlog.is_empty(), "ready lines do not outrun the deadline");
    }

    #[tokio::test]
    async fn a_child_that_dies_ends_the_wait() {
        let (mut watch, _) = asked();
        let mut lines = BufReader::new(tokio::io::empty()).lines();
        let mut backlog = VecDeque::new();
        let settled = watch.settle(&mut lines, &mut backlog, Duration::from_secs(60));
        tokio::time::timeout(Duration::from_secs(5), settled).await.expect("ends with the pipe");
    }
}
