use std::{
    fs::File,
    io::{BufRead, BufReader, ErrorKind},
};

use anyhow::Context;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::{events::Usage, harness::Harness, store, Fail};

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
fn readings(mut log: impl BufRead, since: i64) -> std::io::Result<Vec<Reading>> {
    #[derive(Deserialize)]
    struct Line {
        ts: DateTime<Utc>,
        harness: Harness,
        subagent: Option<serde::de::IgnoredAny>,
        payload: Payload,
    }
    #[derive(Deserialize)]
    struct Payload {
        #[serde(rename = "type")]
        kind: String,
        usage: Option<Usage>,
    }

    let mut turns = Vec::new();
    let mut line = String::new();
    loop {
        line.clear();
        if log.read_line(&mut line)? == 0 {
            break;
        }
        if !line.contains("\"turn_completed\"") {
            continue;
        }
        let Ok(event) = serde_json::from_str::<Line>(&line) else {
            continue;
        };
        if event.subagent.is_some() || event.payload.kind != "turn_completed" {
            continue;
        }
        let Some(usage) = event.payload.usage else {
            continue;
        };
        let at = event.ts.timestamp_millis();
        if at < since {
            turns.clear();
        }
        turns.push(Reading {
            at,
            harness: event.harness,
            usage,
        });
    }
    if turns.last().is_some_and(|turn| turn.at < since) {
        turns.clear();
    }
    Ok(turns)
}

/// Read active and archived Carbon sessions without sending transcripts to the renderer.
pub(crate) async fn session_usage(since: i64) -> Result<Vec<SessionUsage>, Fail> {
    let dir = store::get_sessions_dir().await?;
    let items = store::cached_index().await?;
    Ok(tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let mut rows = Vec::new();
        for item in items.iter() {
            let path = dir.join(format!("{}.jsonl", item.session_id));
            let file = match File::open(path) {
                Ok(file) => file,
                Err(e) if e.kind() == ErrorKind::NotFound => continue,
                Err(e) => return Err(e.into()),
            };
            if file
                .metadata()?
                .modified()
                .is_ok_and(|mtime| DateTime::<Utc>::from(mtime).timestamp_millis() < since)
            {
                continue;
            }
            let created = DateTime::parse_from_rfc3339(&item.created)
                .map_or(since, |date| date.timestamp_millis());
            let start = since.max(created);
            let mut turns = readings(BufReader::new(file), start)?;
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
        let rows = readings(log.as_bytes(), 1767398400000).unwrap();
        assert_eq!(
            rows.iter()
                .map(|r| r.usage.input_tokens)
                .collect::<Vec<_>>(),
            [Some(2), Some(3)]
        );
        assert!(readings(log.as_bytes(), i64::MAX).unwrap().is_empty());
    }
}
