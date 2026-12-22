use anyhow::Context;
use chrono::{DateTime, Utc};
use serde::Serialize;

use crate::{
    events::{usage::CompletedTurn, Usage},
    harness::Harness,
    session_log, store, Fail,
};

#[derive(Serialize)]
pub(crate) struct SessionUsage {
    id: String,
    title: String,
    model: String,
    turns: Vec<Reading>,
}

#[derive(Serialize)]
struct Reading {
    at: i64,
    harness: Harness,
    usage: Usage,
}

/// Keep one baseline before the window so cumulative counters exclude inherited and older turns.
fn readings(completed: &[CompletedTurn], since: i64) -> Vec<Reading> {
    let mut turns = Vec::new();
    for turn in completed.iter().filter(|turn| turn.main) {
        let (Some(at), Some(usage)) = (turn.at, &turn.usage) else {
            continue;
        };
        let at = at.timestamp_millis();
        if at < since {
            turns.clear();
        }
        turns.push((at, turn.harness, usage));
    }
    if turns.last().is_some_and(|(at, ..)| *at < since) {
        turns.clear();
    }
    turns.into_iter().map(|(at, harness, usage)| Reading { at, harness, usage: usage.clone() }).collect()
}

/// Read active and archived Carbon sessions without sending transcripts to the renderer.
pub(crate) async fn session_usage(since: i64) -> Result<Vec<SessionUsage>, Fail> {
    let dir = store::get_sessions_dir().await?;
    let items = store::cached_index().await?;
    Ok(tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let mut rows = Vec::new();
        for item in items.iter() {
            let path = dir.join(format!("{}.jsonl", item.session_id));
            let created = DateTime::parse_from_rfc3339(&item.created)
                .map_or(since, |date| date.timestamp_millis());
            let start = since.max(created);
            // Asked of the file first, so a log untouched since the window opened is never read.
            let modified = std::fs::metadata(&path).and_then(|meta| meta.modified());
            if modified.is_ok_and(|at| DateTime::<Utc>::from(at).timestamp_millis() < since) {
                continue;
            }
            let turns = session_log::with(&path, |log| readings(log.turns(), start))?;
            let mut turns = turns.unwrap_or_default();
            if turns.is_empty() {
                continue;
            }
            if turns[0].at < start {
                turns[0].at = 0;
            }
            rows.push(SessionUsage {
                id: item.session_id.clone(),
                title: item.title.clone(),
                model: item.model.as_str().to_owned(),
                turns,
            });
        }
        Ok(rows)
    })
    .await
    .context("could not summarize session usage")??)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_the_baseline_and_completed_main_turns() {
        let log = [1, 2, 3, 4]
            .map(|i| {
                serde_json::json!({
                    "ts": format!("2026-01-0{i}T00:00:00Z"), "harness": "codex",
                    "subagent": if i == 4 { Some("child") } else { None },
                    "payload": { "type": "turn_completed", "usage": { "inputTokens": i } }
                })
                .to_string()
            })
            .join("\n");
        let mut reader = crate::events::usage::TurnReader::default();
        let turns: Vec<_> = log.lines().filter_map(|line| reader.read(line)).collect();
        let rows = readings(&turns, 1767398400000);
        assert_eq!(
            rows.iter()
                .map(|r| r.usage.input_tokens)
                .collect::<Vec<_>>(),
            [Some(2), Some(3)]
        );
        assert!(readings(&turns, i64::MAX).is_empty());
    }
}
