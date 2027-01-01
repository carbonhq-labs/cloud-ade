import { useTranslate } from "@/lib/i18n";
import { useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { elapsedWords, messageTime } from "@/lib/format";
import { invoke, LOCAL } from "@/lib/transport";
import { Filter, format, number, Segments } from "./controls";
import { shift } from "./report";
import { groups, outcomes, reliability, requestRows, timing, type RequestReport, type Row } from "./requestReport";
import "./usage.css";

const note = "px-4 text-xs text-muted-foreground";
const time = (ms: number | null) => ms == null ? "—" : ms < 1000 ? number(ms) + " ms" : ms < 60000 ? number(ms / 1000) + "s" : elapsedWords(ms);
const rate = (n: number, total: number) => total ? number(n * 100 / total) + "%" : "—";

function Comparison({ name, rows }: { name: string; rows: Row[] }) {
  const tr = useTranslate();
  const { completed, finished, failed, steered, interventions } = outcomes(rows);
  const elapsed = timing(rows.map(row => row.elapsed));
  const tokens = rows.reduce((sum, row) => sum + row.tokens, 0);
  const usd = rows.reduce((sum, row) => sum + row.usd, 0);
  return <tr>
    <th>{name}<span className="block text-xs text-muted-foreground">{number(rows.length)} {rows.length === 1 ? tr("request") : tr("requests")} · {failed} {tr("failed")}</span></th>
    <td>{rate(completed, finished)}<span className="block">{completed} {tr("of")} {finished}</span></td>
    <td>{rate(steered, rows.length)}<span className="block">{steered} {tr("of")} {rows.length}</span></td>
    <td>{rate(interventions, rows.length)}<span className="block">{interventions} {tr("of")} {rows.length}</span></td>
    <td>{time(elapsed.median)}</td>
    <td>{time(elapsed.p95)}</td>
    <td>{format("usd", usd, rows.some(row => row.unpriced))}
      <span className="block">{rows.some(row => row.measured) ? format("tokens", tokens) + (" " + tr("tokens")) : "—"}</span>
    </td>
  </tr>;
}

function Details({ row }: { row: Row }) {
  const tr = useTranslate();
  const calls = groups(row.tools, tool => tool.name);
  return <details>
    <summary className="cursor-pointer">
      <span className="wrap-anywhere">{row.title}</span>
      <span className="float-right ml-2">{time(row.elapsed)}</span>
      <small className="block text-muted-foreground wrap-anywhere">{messageTime(new Date(row.at).toISOString())} · {row.agent} · {row.outcome}
        {row.origin && tr(" · Agent message")}{row.parent && tr(" · Crew")}</small>
    </summary>
    <div className="mt-3 grid gap-1 text-xs text-muted-foreground wrap-anywhere">
      <p>{row.origin ? (tr("Sent by") + " ") + row.origin : tr("Direct request")}{row.queued && tr(" · Queued")}{row.parent && (" " + tr("· Crew of") + " ") + row.parent}</p>
      <p>{[...row.models].join(", ")}{row.inferredModel && row.models.has(row.model) && tr(" · Thread model used when unreported")}</p>
      {(row.queued || row.permissionMs != null) && <p>
        {row.queued && <>{tr("Queue wait")} {time(row.queueMs ?? null)} · </>}{tr("Permission and question wait")} {time(row.permissionMs ?? null)}
      </p>}
      <p>{tr("First output")} {time(row.first)} · {row.turns} {tr("finished turns ·")} {row.steers} {tr("steers ·")} {row.retries} {tr("retries ·")} {row.errors} {tr("errors")}</p>
      <p>{row.subagents} {tr("subagents ·")} {row.tools.length} {tr("calls (")}{row.tools.filter(t => t.child).length} {tr("by subagents)")}
        {" · "}{row.tools.filter(t => t.failed).length} {tr("failed ·")} {row.tools.filter(t => t.failed == null).length} {tr("missing results")}</p>
      {!!calls.length && <p>{calls.map(([name, tools]) => name + " × " + tools.length).join(" · ")}</p>}
      <p>{row.measured ? number(row.tokens) + (" " + tr("tokens ·") + " ") + number(row.input) + (" " + tr("input ·") + " ") + number(row.output) + (" " + tr("output ·") + " ") +
        number(row.cached) + (" " + tr("cache reads ·") + " ") + number(row.writes) + (" " + tr("cache writes")) : tr("Token counts unavailable")}</p>
      <p>{tr("Est. API value")} {format("usd", row.usd, row.unpriced)} {tr("· Usage recorded for")} {row.measured} {tr("of")} {row.turns} {tr("finished turns")}</p>
    </div>
  </details>;
}

export default function RequestUsage() {
  const tr = useTranslate();
  const [period, setPeriod] = useState("Last 7 days");
  const [revision, refresh] = useState(0);
  const [report, setReport] = useState<RequestReport | string | null>(null);
  useEffect(() => {
    let current = true;
    const since = shift(Date.now(), period === "Today" ? 0 : period === "Last 7 days" ? -6 : -29);
    setReport(null);
    setLimit(20);
    invoke<RequestReport>("request_usage", { since }, LOCAL).then(data => {
      if (current) setReport(Array.isArray(data?.sessions) ? data : "Update the local server to view requests.");
    }, error => {
      if (current) setReport(/unknown command/i.test(String(error)) ? "Update the local server to view requests." :
        /only available/i.test(String(error)) ? "Open Carbon on this device to view local requests." : "Couldn’t load local requests. Try refreshing.");
    });
    return () => { current = false; };
  }, [period, revision]);
  const data = typeof report === "string" ? null : report;
  const [by, setBy] = useState("Agent");
  const [source, setSource] = useState("All requests");
  const [limit, setLimit] = useState(20);
  const all = useMemo(() => data ? requestRows(data) : [], [data]);
  const rows = useMemo(() => all.filter(row => source === "All requests" ||
    (source === "Agent messages" ? row.origin : source === "Crew threads" ? row.parent : !row.origin && !row.parent)), [all, source]);
  const tools = useMemo(() => reliability(rows), [rows]);
  const elapsed = timing(rows.map(row => row.elapsed));
  const first = timing(rows.map(row => row.first));
  const totals = outcomes(rows);
  const missing = rows.filter(r => !r.measured || r.measured < r.turns).length;
  return <div className="usage-settings settings-stack">
    <section className="settings-section" data-setting="Requests">
      <header>
        <div className="usage-line"><h2 data-setting="Agent and model comparisons">{tr("Agent and model comparisons")}</h2>
          <div className="flex items-center">
            <Filter label={tr("Date range")} values={["Today", "Last 7 days", "Last 30 days"]} value={period} change={setPeriod} />
            <Button size="icon-xs" variant="ghost" aria-label={tr("Refresh requests")} disabled={!report} onClick={() => refresh(n => n + 1)}><RefreshCw /></Button>
          </div>
        </div>
        <p>{tr("From recent threads on this device, including archived threads. Each request includes its steers and retries. Crew threads count separately.")}</p>
      </header>
      {!data && <p role="status" className={note}>{typeof report === "string" ? report : tr("Reading local requests…")}</p>}
      {data && <>
        <div className="usage-line px-4">
          <Segments label={tr("Compare by")} values={["Agent", "Model"]} value={by} change={setBy} />
          <Filter label={tr("Request source")} values={["All requests", "Direct requests", "Agent messages", "Crew threads"]} value={source} change={setSource} />
        </div>
        {!!(data.skipped || data.unreadable || data.unmatched || data.ambiguous) && <p className={note} role="status">
          {tr("Coverage across all sources ·")} {data.skipped} {tr("missing or over-limit logs ·")} {data.unreadable} {tr("unreadable events ·")} {data.unmatched} {tr("unmatched events ·")} {data.ambiguous} {tr("inferred deliveries")}
        </p>}
        {!rows.length ? <p className={note}>{tr("No recorded requests in this selection.")}</p> : <>
          <div className="usage-balances">
            <div className="settings-card"><h3>{tr("Requests")}</h3><strong>{number(rows.length)}</strong>
              <span>{totals.completed} {tr("completed ·")} {totals.failed} {tr("failed ·")} {totals.stopped} {tr("stopped")}</span></div>
            {[{ label: "first output", stats: first }, { label: "elapsed", stats: elapsed }].map(({ label, stats }) => {
              return <div key={label} className="settings-card"><h3>{tr("Median")} {label}</h3>
                <strong>{time(stats.median)}</strong><span>p95 {time(stats.p95)} · {stats.n} {tr("measured")}</span></div>;
            })}
          </div>
          <p className={note}>{rate(totals.steered, rows.length)} {tr("steered ·")} {rate(totals.interventions, rows.length)} {tr("with intervention.")}
            {" "}{tr("A steer or stop counts once per request. Completion rates include completed, failed and stopped requests.")}</p>
          <div className="usage-table"><table aria-label={(tr("Requests by") + " ") + by.toLowerCase()}>
            <thead><tr><th>{by}</th><th>{tr("Completed")}</th><th>{tr("Steered")}</th><th>{tr("Intervention")}</th><th>{tr("Median")}</th><th>p95</th><th>{tr("Est. API value")}</th></tr></thead>
            <tbody>{groups(rows, row => by === "Agent" ? row.agent : row.model).map(([name, group]) =>
              <Comparison key={name} name={name} rows={group} />)}</tbody>
          </table></div>
          <p className={note}>{tr("Elapsed time runs from delivery through the first turn, including waits for your input. Later background turns are excluded. First output measures the first recorded reply or tool call. Tokens include cache reads. Older threads may use the current model. A + marks partial value.")} {missing > 0 && missing + (" " + tr("requests lack some usage."))}</p>
          <div className="settings-card settings-rows">
            {rows.slice(0, limit).map((row, i) => <Details key={source + row.at + "-" + i} row={row} />)}
          </div>
          {rows.length > limit && <Button variant="ghost" size="sm" onClick={() => setLimit(n => n + 20)}>{tr("Show more requests")}</Button>}
        </>}
      </>}
    </section>
    <section className="settings-section" data-setting="Tool reliability" aria-busy={report == null}>
      <header><h2>{tr("Tool reliability")}</h2><p>{tr("Includes subagent calls. Success rates exclude calls with no recorded result.")}</p></header>
      {data && (!tools.length ? <p className={note}>{tr("No tool calls in this selection.")}</p> :
        <div className="usage-table"><table aria-label={tr("Tool reliability")}>
          <thead><tr><th>{tr("Tool")}</th><th>{tr("Calls")}</th><th>{tr("Success")}</th><th>{tr("Failed")}</th><th>{tr("Missing")}</th><th>{tr("Median")}</th><th>p95</th></tr></thead>
          <tbody>{tools.map(t => <tr key={t.name}><th>{t.name}</th><td>{t.count}</td>
            <td>{t.success == null ? "—" : t.success + "%"}</td><td>{t.failed}</td><td>{t.missing}</td>
            <td>{time(t.median)}</td><td>{time(t.p95)}</td></tr>)}</tbody>
        </table></div>)}
    </section>
  </div>;
}
