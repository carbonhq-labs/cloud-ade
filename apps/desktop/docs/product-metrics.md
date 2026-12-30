# Human request metrics

Use `human_request_finished` for request outcomes and the existing `active_day` for retention. Both go through [Carbon’s PostHog sender](../src-tauri/src/analytics.rs). Filter to `source = app` and `is_debug = false`. Count installs by `distinct_id`. An install can represent multiple people and one person can have several installs.

## What counts

[The composer command](../src-tauri/src/lib.rs) marks a human request when it calls the session manager. [The live session](../src-tauri/src/session.rs) reports one outcome when the main turn ends or preparation, launch or delivery fails. Validation before the manager is outside this measure.

- A steer injected into a running turn has no separate outcome. A queued prompt counts when Carbon takes it for delivery. Leading steers sent together after a stop count as one batch. If the child exits before dispatch, each stranded human prompt counts as a delivery failure. Canceling a queued prompt or moving it into a running turn adds no sample.
- A model retry, subagent, background result, scheduled prompt, CLI send or automatic continuation cannot start a measurement. Reopening, reconnecting and scanning logs send nothing.
- The same client ownership rule as `active_day` suppresses a remote server’s report for an app that counts its own sends. The client cannot observe the full remote lifecycle here. These requests are absent from this event. Builds without a key and installs with reporting disabled send nothing.
- Delivery is best effort. A child exit observed by Carbon can report an error. A Carbon crash or a lost network request can leave no event. Completion rates describe observed outcomes. `message_sent` counts individual submissions, including steers, so it has a different denominator.

## Event contract

[The producer](../src-tauri/src/product_metrics.rs) adds only these properties to the standard app envelope. No new identifiers, agent IDs, models, content, paths, error strings or tool names leave the machine.

| Property | Values |
| --- | --- |
| `harness` | `claude_code`, `codex`, `pi`, `fx`, `grok`, `vibe`, `acp` (all custom ACP agents), `other` |
| `queued` | Boolean. True for a held prompt or batch. |
| `outcome` | `success`, `interrupted` (including Stop and stop-to-steer), `error` |
| `failure` | `none`, `prepare` (manager setup), `launch` (missing CLI or failed init), `delivery` (prompt preparation or send), `stranded` (child exited before dispatch), `process_exit` (during turn), `auth`, `agent` (other terminal failure) |
| `first_output` | Time to first main text or tool block opening, or committed text or tool call for agents without streaming. Thinking is excluded. `none` if no such output arrived. |
| `elapsed` | Time to terminal outcome. `none` for stranded work. |
| `tools` | Committed main tool calls in `0`, `1`, `2_5`, `6_20`, `21_plus`. |

Both clocks start at manager entry for direct requests and at queue drain for held requests. Direct timings include startup. Queue wait is excluded. Elapsed includes time waiting for human input. The ordered buckets are `lt_1s`, `1_5s`, `5_15s`, `15_60s`, `1_5m`, `5_15m`, `15m_plus`. Lower bounds are inclusive. These are backend observations, so they cannot measure time to screen paint.

## Product queries

**Activation.** Take each install’s first observed successful human completion across all available history. For a seven-day activation rate, cohort by first-ever `app_started`, restrict to installs first seen after rollout with seven full days of observation, and divide installs with a success within seven days by all eligible installs. Keep the date filter outside the first-event aggregation to avoid turning returning installs into new ones.

```sql
SELECT distinct_id,
       minIf(timestamp, event = 'app_started') AS launched,
       minIf(timestamp, event = 'human_request_finished'
             AND properties.outcome = 'success') AS activated
FROM events
WHERE properties.source = 'app' AND properties.is_debug = false
  AND event IN ('app_started', 'human_request_finished')
GROUP BY distinct_id
HAVING countIf(event = 'app_started') > 0
```

Treat missing or zero activation dates as unactivated. To measure first terminal outcome regardless of success, remove the outcome condition. Existing installs only have completion history since rollout.

**Retention.** In PostHog Retention, start with the first successful `human_request_finished` per install and return on `active_day`. Use exact day 1, 7 and 30 intervals in the project timezone. Divide distinct returning installs by activated installs old enough to have reached that interval. Launch and focus count as activity. For repeat request use, change the return event to a successful completion.

**Reliability.** Each row below uses every observed outcome for its harness as the denominator, including failed launches. Group errors by `failure` to investigate. Break down by `app_version` to compare releases.

```sql
SELECT properties.harness AS family, count() AS requests,
       countIf(properties.outcome = 'success') / count() AS success_rate,
       countIf(properties.outcome = 'interrupted') / count() AS interruption_rate,
       countIf(properties.outcome = 'error') / count() AS error_rate,
       countIf(properties.failure = 'launch') / count() AS launch_errors_per_request
FROM events
WHERE event = 'human_request_finished'
  AND properties.source = 'app' AND properties.is_debug = false
  AND timestamp >= now() - INTERVAL 28 DAY
GROUP BY family
```

**Responsiveness.** In Trends, count successful completions by `first_output` and then by `elapsed`. Split direct and queued samples. Report the share with no output separately. For the share under five seconds, add `lt_1s` and `1_5s` and divide by all timed samples. Buckets support threshold shares and percentile ranges only.
