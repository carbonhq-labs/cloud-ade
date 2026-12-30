//! On-demand projection of local logs. Only the existing log holds the conversation.

use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{BufRead, BufReader, Read},
    path::Path,
    sync::{LazyLock, Mutex},
};

use anyhow::Context;
use chrono::DateTime;
use serde::{Deserialize, Serialize};

use crate::{
    events::{PromptInfo, Usage},
    store::{self, SessionIndexItem, SessionStatus},
    Fail,
};

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Report {
    sessions: Vec<Session>,
    skipped: usize,
    unreadable: usize,
    unmatched: usize,
    ambiguous: usize,
}

#[derive(Default, Serialize)]
struct Session {
    title: String,
    parent: Option<String>,
    requests: Vec<Request>,
    readings: Vec<Reading>,
}

#[derive(Serialize)]
struct Reading {
    // None still advances the cumulative counters (fork, or before the window).
    request: Option<usize>,
    harness: String,
    usage: Usage,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    at: i64,
    agent: String,
    model: String,
    inferred_model: bool,
    origin: Option<String>,
    queued: bool,
    queue_ms: Option<u64>,
    permission_ms: Option<i64>,
    outcome: &'static str,
    elapsed: Option<i64>,
    first: Option<i64>,
    turns: usize,
    steers: usize,
    retries: usize,
    errors: usize,
    subagents: usize,
    tools: Vec<Call>,
}

#[derive(Serialize)]
struct Call {
    name: String,
    failed: Option<bool>,
    duration: Option<u64>,
    child: bool,
    #[serde(skip)]
    start: i64,
}

// Project before deserializing. A tool result alone can hold megabytes of text.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Line {
    id: String,
    harness: String,
    ts: String,
    seq: Option<u64>,
    turn_id: Option<String>,
    subagent: Option<Agent>,
    prompt_info: Option<PromptInfo>,
    permission_ms: Option<i64>,
    payload: Payload,
}

#[derive(Deserialize)]
struct Agent {
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Sender {
    session_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Payload {
    #[serde(rename = "type")]
    kind: String,
    from: Option<Sender>,
    queued: Option<bool>,
    cwd: Option<serde::de::IgnoredAny>,
    model: Option<String>,
    started_at: Option<String>,
    call_id: Option<String>,
    name: Option<String>,
    result: Option<ToolResult>,
    status: Option<serde_json::Value>,
    stop_reason: Option<String>,
    #[serde(default, rename = "finalText", deserialize_with = "pi_abort")]
    pi_abort: bool,
    usage: Option<Usage>,
    fatal: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToolResult {
    is_error: Option<bool>,
    exit_code: Option<i32>,
    duration_ms: Option<u64>,
}

fn timestamp(s: &str) -> Option<i64> {
    Some(DateTime::parse_from_rfc3339(s).ok()?.timestamp_millis())
}

#[derive(Default)]
struct Wait {
    pending: HashSet<String>,
    start: i64,
    elapsed: i64,
}

static WAITS: LazyLock<Mutex<HashMap<String, Wait>>> = LazyLock::new(Mutex::default);

/// Replies can bypass ingest. Only the time spent with at least one open card goes on disk.
pub(crate) fn observe_card(event: &serde_json::Value) {
    let payload = &event["payload"];
    let opening = match payload["type"].as_str() {
        Some("permission_requested" | "questions_asked") => true,
        Some("permission_decided") => false,
        _ => return,
    };
    if !event["subagent"].is_null() || payload["replyAsMessage"] == true {
        return;
    }
    let (Some(session), Some(id), Some(at)) = (
        event["sessionId"].as_str(),
        payload["requestId"].as_str(),
        event["ts"].as_str().and_then(timestamp),
    ) else { return };
    let mut waits = WAITS.lock().unwrap_or_else(|e| e.into_inner());
    if opening {
        let wait = waits.entry(session.to_owned()).or_default();
        if wait.pending.is_empty() {
            wait.start = at;
        }
        wait.pending.insert(id.to_owned());
    } else if let Some(wait) = waits.get_mut(session) {
        if wait.pending.remove(id) && wait.pending.is_empty() {
            wait.elapsed += (at - wait.start).max(0);
        }
    }
}

pub(crate) fn finish_wait(session: &str, end: &str) -> Option<i64> {
    let wait = WAITS.lock().unwrap_or_else(|e| e.into_inner()).remove(session)?;
    let open = if wait.pending.is_empty() { 0 } else { (timestamp(end)? - wait.start).max(0) };
    Some(wait.elapsed + open)
}

fn pi_abort<'de, D: serde::Deserializer<'de>>(input: D) -> Result<bool, D::Error> {
    Ok(Option::<String>::deserialize(input)?.as_deref() == Some(crate::product_metrics::PI_ABORT))
}

fn outcome(p: &Payload, harness: &str) -> &'static str {
    let reason = p.stop_reason.as_deref().unwrap_or_default();
    let status = p.status.as_ref().and_then(|s| s.as_str());
    if crate::product_metrics::stopped(reason, harness, status == Some("error"), p.pi_abort) {
        return "Stopped";
    }
    match status {
        Some("success") => "Completed",
        Some("error") => "Failed",
        _ => "Unknown",
    }
}

#[derive(Default)]
struct Log {
    session: Session,
    current: Option<usize>,
    seen: HashSet<String>,
    completed: HashSet<String>,
    before_window: bool,
    children: HashMap<String, usize>,
    calls: HashMap<(Option<String>, String), (usize, usize)>,
}

impl Log {
    fn record(&mut self, line: Line, at: i64, since: i64, item: &SessionIndexItem, report: &mut Report) {
        if !self.seen.insert(line.id) {
            return;
        }
        let p = line.payload;
        let child = line.subagent.map(|a| a.id);
        let requests = &mut self.session.requests;
        if child.is_none() && p.kind == "user_message" {
            if at < since || p.cwd.is_some() {
                self.current = None;
                self.before_window = true;
                return;
            }
            let queued = p.queued.unwrap_or(false);
            let active = self.before_window || self.current.is_some_and(|i| requests[i].outcome == "Incomplete");
            let steer = line.prompt_info.as_ref().map_or_else(
                || {
                    if active || queued {
                        report.ambiguous += 1;
                    }
                    active
                },
                |info| info.steer,
            );
            if steer && (!queued || active) {
                if let Some(i) = self.current {
                    requests[i].steers += 1;
                } else {
                    report.unmatched += 1;
                }
                return;
            }
            self.before_window = false;
            self.current = Some(requests.len());
            let queue_ms = line.prompt_info.as_ref().and_then(|info| info.queue_ms);
            let model = line.prompt_info.and_then(|info| info.model);
            requests.push(Request {
                at,
                agent: line.harness,
                inferred_model: model.is_none() && !item.model.is_unset(),
                model: model.unwrap_or_else(|| item.model.to_string()),
                origin: p.from.map(|sender| sender.session_id),
                queued,
                queue_ms,
                outcome: "Incomplete",
                ..Request::default()
            });
            return;
        }
        if child.is_none() && p.kind == "turn_completed" {
            if line.turn_id.is_some_and(|id| !id.is_empty() && !self.completed.insert(id)) {
                return;
            }
            self.before_window = false;
            // A later wake-up without a prompt must only advance cumulative usage.
            let request = self.current.take();
            if let Some(i) = request {
                let row = &mut requests[i];
                row.permission_ms = line.permission_ms;
                row.turns += 1;
                row.outcome = outcome(&p, &line.harness);
                row.elapsed = (at >= row.at).then_some(at - row.at);
            } else if at >= since {
                report.unmatched += 1;
            }
            if let Some(mut usage) = p.usage {
                if usage.model.is_none() {
                    usage.model = request.map(|i| requests[i].model.clone()).filter(|s| !s.is_empty());
                }
                self.session.readings.push(Reading { request, harness: line.harness, usage });
            }
            return;
        }
        if at < since {
            return;
        }
        // A background tool can finish after the next prompt. Its result belongs to its start.
        if p.kind == "tool_call_completed" {
            let Some(key) = p.call_id.map(|id| (child, id)) else { return };
            let Some(&(i, j)) = self.calls.get(&key) else {
                report.unmatched += 1;
                return;
            };
            let tool = &mut requests[i].tools[j];
            if let (None, Some(result)) = (tool.failed, p.result) {
                tool.failed = Some(result.is_error.unwrap_or(false) || result.exit_code.is_some_and(|n| n != 0));
                tool.duration = result.duration_ms.or_else(|| (at - tool.start).try_into().ok());
            }
            return;
        }
        let owner = if let Some(id) = &child {
            self.children.get(id).copied().or_else(|| {
                let i = self.calls.get(&(None, id.clone())).map(|&(i, _)| i).or(self.current)?;
                self.children.insert(id.clone(), i);
                requests[i].subagents += 1;
                Some(i)
            })
        } else {
            self.current
        };
        let Some(i) = owner else { return };
        let row = &mut requests[i];
        if child.is_none() && matches!(p.kind.as_str(), "assistant_text" | "tool_call_started") {
            let start = p.started_at.as_deref().and_then(timestamp).filter(|t| *t >= row.at && *t <= at).unwrap_or(at);
            if start >= row.at {
                row.first = Some(row.first.unwrap_or(i64::MAX).min(start - row.at));
            }
        }
        match p.kind.as_str() {
            "turn_started" if child.is_none() => {
                row.outcome = "Incomplete";
                row.elapsed = None;
                if let Some(model) = p.model.filter(|m| !m.is_empty()) {
                    row.model = model;
                    row.inferred_model = false;
                }
            }
            "tool_call_started" => {
                let Some(id) = p.call_id else {
                    report.unmatched += 1;
                    return;
                };
                let is_child = child.is_some();
                let key = (child, id);
                if self.calls.contains_key(&key) {
                    return;
                }
                self.calls.insert(key, (i, row.tools.len()));
                row.tools.push(Call {
                    name: p.name.unwrap_or_else(|| "Unknown".into()),
                    failed: None,
                    duration: None,
                    child: is_child,
                    start: at,
                });
            }
            "api_retry" => row.retries += 1,
            "error" => {
                row.errors += 1;
                if child.is_none() && p.fatal == Some(true) {
                    row.outcome = "Failed";
                    row.elapsed = (at >= row.at).then_some(at - row.at);
                }
            }
            _ => {}
        }
    }
}

fn scan(dir: &Path, items: &[SessionIndexItem], since: i64) -> Report {
    let mut report = Report::default();
    let titles: HashMap<_, _> = items.iter().map(|item| (&item.session_id, &item.title)).collect();
    let title =
        |id: &String| titles.get(id).filter(|s| !s.is_empty()).map_or_else(|| "Another thread".into(), |s| (*s).clone());
    let mut recent: Vec<_> = items.iter().filter(|item| timestamp(&item.modified).is_none_or(|t| t >= since)).collect();
    recent.sort_by_cached_key(|item| std::cmp::Reverse(timestamp(&item.modified)));
    let mut sessions = HashSet::new();
    let mut bytes = 128 << 20;
    let mut lines = 150_000;
    let mut reply = 8 << 20;
    'sessions: for item in recent {
        if !sessions.insert(&item.session_id) {
            continue;
        }
        let Some(created) = timestamp(&item.created) else {
            report.skipped += 1;
            continue;
        };
        let since = since.max(created);
        if sessions.len() > 256 || bytes == 0 || lines == 0 || reply == 0 {
            report.skipped += 1;
            continue;
        }
        let Ok(file) = File::open(dir.join(format!("{}.jsonl", item.session_id))) else {
            report.skipped += 1;
            continue;
        };
        let Ok(meta) = file.metadata() else {
            report.skipped += 1;
            continue;
        };
        // Never start mid-log. A missing baseline would bill the whole thread to one request.
        if meta.len() > bytes || !meta.is_file() {
            report.skipped += 1;
            continue;
        }
        bytes -= meta.len();
        let mut ordered = Vec::new();
        let mut seq = 0;
        for line in BufReader::new(file.take(meta.len())).split(b'\n') {
            if lines == 0 {
                report.skipped += 1;
                continue 'sessions;
            }
            lines -= 1;
            let Ok(line) = line else {
                report.skipped += 1;
                continue 'sessions;
            };
            if line.is_empty() {
                continue;
            }
            let Ok(event) = serde_json::from_slice::<Line>(&line) else {
                report.unreadable += 1;
                continue;
            };
            let Some(at) = timestamp(&event.ts) else {
                report.unreadable += 1;
                continue;
            };
            // Appends can race. A subagent has its own sequence, so keep it beside its main event.
            if event.subagent.is_none() {
                seq = event.seq.unwrap_or(seq);
            }
            ordered.push((seq, at, event));
        }
        let mut log = Log::default();
        ordered.sort_by_key(|(seq, _, _)| *seq);
        for (_, at, event) in ordered {
            log.record(event, at, since, item, &mut report);
        }
        let mut session = log.session;
        if session.requests.is_empty() {
            continue;
        }
        if let Some(i) = log.current {
            if item.status == SessionStatus::InProgress && session.requests[i].outcome == "Incomplete" {
                session.requests[i].outcome = "Running";
            }
        }
        session.title = item.title.clone();
        session.parent = item.parent_session_id.as_ref().map(title);
        for request in &mut session.requests {
            request.origin = request.origin.as_ref().map(title);
        }
        let size = serde_json::to_vec(&session).map_or(usize::MAX, |v| v.len());
        if size > reply {
            report.skipped += 1;
            continue;
        }
        reply -= size;
        report.sessions.push(session);
    }
    report
}

/// Reads only indexed Carbon logs on demand, independently of analytics consent.
pub(crate) async fn request_usage(since: i64) -> Result<Report, Fail> {
    let dir = store::get_sessions_dir().await?;
    let items = store::cached_index().await?;
    Ok(tokio::task::spawn_blocking(move || scan(&dir, &items, since)).await.context("could not summarize requests")?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn event(id: usize, payload: Value) -> Value {
        json!({"id": id.to_string(), "seq":id, "harness": "codex", "ts": format!("2026-12-01T10:00:{id:02}Z"), "payload": payload})
    }

    fn read(events: Vec<Value>) -> Report {
        let dir = std::env::temp_dir().join(uuid::Uuid::now_v7().to_string());
        std::fs::create_dir(&dir).unwrap();
        let mut item: SessionIndexItem = serde_json::from_value(json!({
            "sessionId":"a","harness":"codex","cwd":"/private","projectPath":"/private",
            "title":"Test","model":"gpt55","created":"2026-12-01T10:00:02Z",
            "modified":"2026-12-01T10:01:00Z","archived":true,"pinned":false,
            "parentSessionId":"b"
        }))
        .unwrap();
        let body = events.iter().map(Value::to_string).collect::<Vec<_>>().join("\n");
        std::fs::write(dir.join("a.jsonl"), body).unwrap();
        let mut items = vec![item.clone(), item.clone()];
        item.session_id = "b".into();
        item.title = "Parent".into();
        items.push(item);
        let report = scan(&dir, &items, 1);
        std::fs::remove_dir_all(dir).unwrap();
        assert_eq!(report.skipped, 1);
        assert_eq!(report.sessions.len(), 1);
        report
    }

    #[test]
    fn pi_abort_is_stopped_without_exposing_final_text_or_masking_other_errors() {
        let mut stop = event(3, json!({"type":"turn_completed","status":"error","stopReason":"error",
            "finalText":"This operation was aborted"}));
        stop["harness"] = json!("pi");
        let mut error = event(5, stop["payload"].clone());
        error["harness"] = json!("pi");
        error["payload"]["finalText"] = json!("private failure");
        let report = read(vec![
            event(2, json!({"type":"user_message"})), stop,
            event(4, json!({"type":"user_message"})), error,
        ]);
        let requests = &report.sessions[0].requests;
        assert_eq!((requests[0].outcome, requests[1].outcome), ("Stopped", "Failed"));
        let body = serde_json::to_string(&report).unwrap();
        assert!(!body.contains("private failure") && !body.contains("aborted"));
    }

    #[test]
    fn queue_and_permission_wait_are_separate_from_elapsed_time() {
        let mut held = event(2, json!({"type":"user_message","queued":true}));
        held["promptInfo"] = json!({"steer":false,"queueMs":7200});
        let sink = crate::sink::Sink::new(|_, _| {});
        let send = |id, payload| {
            let mut line = event(id, payload);
            line["sessionId"] = json!("wait-test");
            sink.emit("agent_event", line).unwrap();
        };
        send(3, json!({"type":"permission_requested","requestId":"x"}));
        send(4, json!({"type":"questions_asked","requestId":"y"}));
        send(6, json!({"type":"permission_decided","requestId":"y"}));
        send(7, json!({"type":"permission_decided","requestId":"x"}));
        let mut close = event(8, json!({"type":"turn_completed","status":"success"}));
        let end = close["ts"].as_str().unwrap();
        let wait = finish_wait("wait-test", end);
        assert!(finish_wait("wait-test", end).is_none());
        close["permissionMs"] = json!(wait);
        let report = read(vec![held, close]);
        let request = &report.sessions[0].requests[0];
        assert_eq!((request.queue_ms, request.permission_ms, request.elapsed), (Some(7200), Some(4000), Some(6000)));
    }

    #[test]
    fn copied_history_only_seeds_spend_and_new_prompts_separate_steers_from_queued_work() {
        let mut steer = event(4, json!({"type":"user_message","queued":false}));
        steer["promptInfo"] = json!({"steer":true});
        let mut held = event(8, json!({"type":"user_message","queued":true,"from":{"sessionId":"b"}}));
        held["promptInfo"] = json!({"steer":false,"model":"gpt-5.4"});
        let mut end = event(6, json!({"type":"turn_completed","status":"success","usage":{"inputTokens":20}}));
        end["turnId"] = json!("t");
        let mut duplicate = end.clone();
        duplicate["id"] = json!("other");
        let report = read(vec![
            event(0, json!({"type":"user_message"})),
            event(1, json!({"type":"turn_completed","usage":{"inputTokens":10}})),
            event(2, json!({"type":"user_message","text":"sensitive"})),
            event(3, json!({"type":"api_retry","status":529})),
            steer.clone(),
            steer,
            event(5, json!({"type":"assistant_text","startedAt":"2026-12-01T10:00:03Z","text":"sensitive"})),
            end,
            duplicate,
            held,
            event(9, json!({"type":"turn_completed","status":"success","stopReason":"interrupted"})),
        ]);
        assert!(!serde_json::to_string(&report).unwrap().contains("sensitive"));
        let session = &report.sessions[0];
        assert_eq!(session.parent.as_deref(), Some("Parent"));
        assert_eq!(session.readings.iter().map(|r| r.request).collect::<Vec<_>>(), [None, Some(0)]);
        assert_eq!(session.requests.len(), 2);
        let a = &session.requests[0];
        assert_eq!((a.steers, a.retries, a.turns, a.first, a.elapsed), (1, 1, 1, Some(1000), Some(4000)));
        let b = &session.requests[1];
        assert!(b.queued);
        assert_eq!(b.origin.as_deref(), Some("Parent"));
        assert_eq!((&*b.model, b.outcome), ("gpt-5.4", "Stopped"));
    }

    #[test]
    fn interleaved_writes_keep_the_main_sequence_and_skip_an_inherited_steer() {
        let report = read(vec![
            event(1, json!({"type":"user_message"})),
            event(2, json!({"type":"user_message","queued":true})),
            event(4, json!({"type":"user_message"})),
            event(3, json!({"type":"turn_completed","status":"success"})),
            event(5, json!({"type":"user_message","queued":false})),
            event(6, json!({"type":"turn_completed","status":"error"})),
        ]);
        let requests = &report.sessions[0].requests;
        assert_eq!(requests.len(), 1);
        assert_eq!((requests[0].steers, requests[0].elapsed), (1, Some(2000)));
        assert_eq!(report.ambiguous, 2);
    }

    #[test]
    fn child_results_follow_their_calls_and_never_close_or_bill_the_main_request() {
        let child = |id, payload| {
            let mut line = event(id, payload);
            line["subagent"] = json!({"id":"agent"});
            line
        };
        let report = read(vec![
            event(2, json!({"type":"user_message"})),
            child(3, json!({"type":"user_message"})),
            child(4, json!({"type":"tool_call_started","name":"Read","callId":"id"})),
            child(5, json!({"type":"turn_completed","status":"error","usage":{"inputTokens":10}})),
            event(6, json!({"type":"turn_completed","status":"success"})),
            event(7, json!({"type":"turn_started"})),
            event(8, json!({"type":"turn_completed","status":"error","stopReason":"aborted_by_user"})),
            event(9, json!({"type":"user_message"})),
            event(10, json!({"type":"tool_call_started","name":"Bash","callId":"id"})),
            child(11, json!({"type":"tool_call_completed","callId":"id","result":{"exitCode":1,"durationMs":123}})),
            event(12, json!({"type":"error","fatal":true})),
            json!({}),
        ]);
        assert_eq!(report.unreadable, 1);
        let session = &report.sessions[0];
        assert!(session.readings.is_empty());
        let a = &session.requests[0];
        assert_eq!((a.turns, a.outcome, a.subagents, a.first), (1, "Completed", 1, None));
        assert_eq!(a.elapsed, Some(4000));
        assert_eq!((a.tools[0].failed, a.tools[0].duration), (Some(true), Some(123)));
        let b = &session.requests[1];
        assert_eq!((b.errors, b.outcome, b.tools[0].failed), (1, "Failed", None));
    }
}
