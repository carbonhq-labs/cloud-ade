import { useTranslate } from "@/lib/i18n";
import { useMemo, useState } from "react";
import { ChevronDown, RefreshCw } from "lucide-react";
import AgentIcon from "@/components/AgentIcon";
import AgentRecordsNote from "@/components/AgentRecordsNote";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { useSubscriptionUsage } from "@/hooks/useSubscriptionUsage";
import { relativeTime } from "@/lib/format";
import { initial } from "@/lib/shorten";
import { resetLabel, subscriptionRemaining } from "@/lib/subscriptionUsage";
import { hasTaskAccess, loadOverview, openCloudSettings, selectWorkspace, type Overview, type Workspace } from "@/lib/workspaceCloud";
import SettingsHeaderAction from "../headerAction";
import { OrganizationTasks } from "../OrganizationTasks";
import { date, Filter, format, Meter, number, Segments } from "./controls";
import { day, machineEntries, outsideEntries, outsideThread, report, sessionEntries, shift, type Group, type Interval, type Metric, type Report } from "./report";
import { Spend } from "./Spend";
import { useUsage, visibleMachines } from "./useUsage";
import "./usage.css";

type Props = { w?: Workspace; overview?: Overview };
type Plan = Overview["plans"][number];
type Period = "Current period" | "Today" | "Last 7 days" | "Last 30 days" | "Last 90 days" | "Last 12 months" | "All time";
const line = "usage-line";
const muted = "text-muted-foreground";

function startOf(period: Period, now: number, w?: Workspace) {
  const today = day(now);
  switch (period) {
    case "Current period": return w?.period ? w.period * 1000 : shift(today, -29);
    case "Today": return today;
    case "Last 7 days": return shift(today, -6);
    case "Last 30 days": return shift(today, -29);
    case "Last 90 days": return shift(today, -89);
    case "Last 12 months": return new Date(new Date(today).getFullYear(), new Date(today).getMonth() - 11).getTime();
    // A reading at 0 is only a baseline, so the widest window starts after it.
    case "All time": return 1;
  }
}

function Allowances({ w, plan }: { w: Workspace; plan: Plan }) {
  const tr = useTranslate();
  const end = w.expires && w.expires * 1000;
  const left = end && Math.max(0, Math.ceil((end - Date.now()) / 86400000));
  const reserved = Math.ceil(w.reserved / 60);
  const own = w.limit && Math.ceil(w.limit.reserved / 60);
  const cards = [
    ...w.limit ? [{ label: tr("Your monthly limit"), used: own!, limit: w.limit.minutes,
      note: number(own! - Math.ceil(w.limit.used / 60)) + " reserved · " + number(Math.max(0, w.limit.minutes - own!)) + " available" }] : [],
    { label: tr("Machine minutes"), used: reserved, limit: plan.minutes,
      note: number(reserved - Math.ceil(w.used / 60)) + " reserved · " + number(Math.max(0, plan.minutes - reserved)) + " available" },
    { label: tr("Concurrent machines"), used: w.capacity?.running, limit: plan.concurrentSandboxes, note: "Freed when machines stop" },
    { label: tr("Machine starts"), used: w.capacity?.starts, limit: plan.startsPerMinute, note: "Rolling 60-second limit" },
  ];
  return <section className="settings-section" data-setting="Machine minutes">
    <header className={line}>
      <div className="flex flex-wrap items-baseline gap-2"><h2>{tr("What’s left")}</h2>
        {!!end && <span className={muted}>{w.period && date(w.period * 1000) + " – "}{date(end)}, {left} {left === 1 ? tr("day") : tr("days")} {tr("left")}</span>}
      </div>
      <Button variant="ghost" size="sm" onClick={() => openCloudSettings.emit("workspaceBilling")}>{tr("Manage billing")}</Button>
    </header>
    <div className="usage-balances">
      {cards.map(({ label, used, limit, note }) => {
        if (used == null || !limit) return null;
        const remaining = Math.max(0, limit - used);
        return <div key={label} className="settings-card">
          <h3>{label}</h3>
          <div><strong>{number(remaining)} {tr("left")}</strong> {tr("of")} {number(limit)}</div>
          <Meter label={label} percent={remaining / limit * 100} />
          <span>{note}</span>
        </div>;
      })}
    </div>
  </section>;
}

function Subscriptions() {
  const tr = useTranslate();
  const { rows, now, loading, error, refresh } = useSubscriptionUsage();
  return <section className="settings-section" data-setting="Your subscriptions">
    <header><h2>{tr("Your subscriptions")}</h2>
      <div className={line}><p>{tr("Limits reported by accounts connected on this device.")}</p>
        <Button size="sm" variant="ghost" onClick={() => openCloudSettings.emit("models")}>{tr("Manage")}</Button>
      </div>
    </header>
    <div className="settings-card settings-rows">
      {rows.map(row => {
        const primary = row.windows.find(window => window.label === "Weekly") ?? row.windows[0];
        const percent = (window: typeof primary) => error ? null : subscriptionRemaining({ ...row, windows: [window] }, now);
        const remaining = percent(primary);
        return <details key={row.harness}>
          <summary className="usage-account">
            <span className="flex items-center gap-3"><span className="grid size-8 place-items-center rounded-md bg-foreground/8"><AgentIcon harness={row.harness} /></span>
              <span>{row.label}<small>{row.plan?.replaceAll("_", " ") || tr("Account")} <ChevronDown className="inline size-3" /></small></span>
            </span>
            <span>{remaining !== null && <Meter label={row.label} percent={remaining} />}
              <small>{remaining === null ? tr("Current limit unavailable") : resetLabel(primary.resetsAt, now, "Next reset")}</small></span>
            <span className="text-right">{remaining === null ? "—" : Math.floor(remaining) + tr("% left")}<small>{primary.label} {tr("limit")}</small></span>
          </summary>
          {row.windows.map(window => <div key={window.label} className={line + " pt-3"}>
            <span>{window.label}</span><span>{percent(window) === null ? tr("Unavailable") : Math.floor(percent(window)!) + (tr("% left ·") + " ") + resetLabel(window.resetsAt, now)}</span>
          </div>)}
        </details>;
      })}
      {(error || !rows.length) && <div className={line}>{error ? tr("Subscription usage unavailable.") : loading ? tr("Checking subscriptions…") : tr("No subscription limits reported.")}
        {error && <Button variant="ghost" size="sm" onClick={() => refresh(true)}>{tr("Retry")}</Button>}</div>}
    </div>
  </section>;
}

function AllowanceTable({ rows, size, w, plan }: { rows: Interval[]; size: (id: string) => string; w: Workspace; plan: Plan }) {
  const tr = useTranslate();
  const totals = new Map<string, { minutes: number; counted: number }>();
  for (const row of rows) {
    const item = totals.get(row.size) ?? { minutes: 0, counted: 0 };
    item.minutes += row.seconds / 60;
    item.counted += row.seconds / 60 * row.weight;
    totals.set(row.size, item);
  }
  return <>
    <p className="px-4 text-xs text-muted-foreground">{w.expires && (tr("Resets") + " ") + date(w.expires * 1000) + ". "}{tr("Larger machines count for more minutes. Stopping a machine releases its reservation.")}</p>
    <div className="usage-table"><table aria-label={tr("Plan allowance")}>
      <thead><tr><th>{tr("Item")}</th><th>{tr("Used")}</th><th>{tr("Counted")}</th></tr></thead>
      <tbody>
        <tr className="usage-summary"><th>{tr("Machine minutes")}</th><td colSpan={2}>{number(w.used / 60)} {tr("of")} {number(plan.minutes)}</td></tr>
        {[...totals].map(([key, row]) => <tr key={key}><th>{size(key)}</th>
          <td>{row.minutes >= 60 ? number(row.minutes / 60) + " h" : number(row.minutes) + (" " + tr("min"))}</td><td>{number(row.counted)}</td></tr>)}
      </tbody>
    </table></div>
  </>;
}

function Member({ name }: { name: string }) {
  return <><span aria-hidden className="usage-initial">{initial(name).toUpperCase()}</span>{name}</>;
}

function Breakdown({ data, range, titles, member, plan, w, size, intervals }: {
  data: Report; range: string; titles: Map<string, string>; member: (key: string) => string;
  plan?: Plan; w?: Workspace; size: (key: string) => string; intervals: Interval[];
}) {
  const tr = useTranslate();
  const [tab, setTab] = useState("Threads");
  const [sort, setSort] = useState("By cost");
  const [query, setQuery] = useState("");
  const machines = !!plan;
  const field = sort === "By tokens" ? "tokens" : sort === "By minutes" ? "minutes" : "usd";
  const threads = data.threads.filter(([key]) => titles.get(key)?.toLowerCase().includes(query.trim().toLowerCase()))
    .sort(([, a], [, b]) => sort === "Recent" ? b.last - a.last : b[field] - a[field]);
  const members = [...data.members].sort(([, a], [, b]) => b[field] - a[field]);
  return <section className="settings-section" data-setting="Threads">
    <header className="flex items-center gap-2"><h2>{machines ? tr("Threads and members") : tr("Threads")}</h2>
      {tab !== "Plan allowance" && <span className={muted}>{range}</span>}</header>
    <div className={line} data-setting="Plan allowance">
      {machines && <Segments label={tr("Breakdown")} values={["Threads", "Members", "Plan allowance"]} value={tab}
        change={value => { setTab(value); if (sort === "Recent") setSort("By cost"); }} />}
      {tab === "Threads" && <Input type="search" aria-label={tr("Filter threads")} value={query} onChange={event => setQuery(event.target.value)}
        placeholder={tr("Search threads")} className="max-w-48" />}
      {tab !== "Plan allowance" && <Filter label={tr("Sort by")} value={sort} change={setSort}
        values={["By cost", "By tokens", ...machines ? ["By minutes"] : [], ...tab === "Threads" ? ["Recent"] : []]} />}
    </div>
    {tab === "Plan allowance" && plan && w ? <AllowanceTable rows={intervals} size={size} plan={plan} w={w} /> :
      <div className="usage-table"><table aria-label={tab}>
        <thead><tr><th>{tab === "Threads" ? tr("Thread") : tr("Member")}</th>
          {tab === "Threads" ? <>{machines && <th>{tr("Member")}</th>}<th>{tr("Last activity")}</th></> : <th>{tr("Threads")}</th>}
          {machines && <th>{tr("Minutes")}</th>}<th>{tr("Tokens")}</th><th>{tr("Est. API value")}</th></tr></thead>
        <tbody>
          <tr className="usage-summary"><th colSpan={6}>{tab} {tab === "Threads" ? threads.length : members.length}</th></tr>
          {tab === "Threads" ? threads.map(([key, row]) => <tr key={key}>
            <th>{titles.get(key)}</th>{machines && <td><Member name={member(row.owner)} /></td>}
            <td>{relativeTime(new Date(row.last).toISOString())}</td>{machines && <td>{format("minutes", row.minutes)}</td>}
            <td>{format("tokens", row.tokens)}</td><td>{(machines || row.source === "Outside Carbon") && <small className="usage-badge">{row.source}</small>}{format("usd", row.usd, row.unpriced)}</td>
          </tr>) : members.map(([key, row]) => <tr key={key}>
            <th><Member name={member(key)} /></th><td>{row.threads.size}</td><td>{format("minutes", row.minutes)}</td>
            <td>{format("tokens", row.tokens)}</td><td>{format("usd", row.usd, row.unpriced)}</td>
          </tr>)}
        </tbody>
      </table></div>}
  </section>;
}

export default function UsageSettings({ w, overview }: Props) {
  const plan = overview?.plans.find(p => p.id === w?.plan);
  const workspace = w && hasTaskAccess(w, overview) ? w : undefined;
  const scope = [overview?.user.id, overview?.privateTasks, !!(overview?.sandbox || overview?.hosted), w?.id, w?.plan, w?.period, w?.admin, w?.owner,
    visibleMachines(workspace, overview).map(m => [m.id, m.project, m.creator, m.handoff?.grant, m.accessRevision, m.harness, m.state, m.modelProvider, m.audience])];
  return <Dashboard key={JSON.stringify(scope)} w={workspace} overview={overview} plan={plan} />;
}

function Dashboard({ w, overview, plan }: Props & { plan?: Plan }) {
  const tr = useTranslate();
  const [revision, reload] = useState(0);
  const [error, setError] = useState(false);
  const [period, setPeriod] = useState<Period>(w?.period ? "Current period" : "Last 7 days");
  const [oldest, setOldest] = useState(() => startOf("Current period", Date.now(), w));
  const { data, loading, outside, counting } = useUsage(w, overview, revision, oldest);
  const [metric, setMetric] = useState<Metric>(plan ? "minutes" : "usd");
  const [group, setGroup] = useState<Group>(plan ? "Machines" : "Models");
  const [picked, setSource] = useState("All sources");
  const now = data?.now ?? Date.now();
  const since = data?.since ?? oldest;
  const size = (id: string) => {
    const match = overview?.sizes.find(s => s.id === id);
    return match ? match.cpu + " CPU / " + match.ram + " GB" : id;
  };
  const member = (id: string) => !id ? "You (local)" : w?.members.find(m => m.id === id)?.name || (id === overview?.user.id ? "You" : "Former member");
  const name = group === "Members" ? member : group === "Machines" ? size : (key: string) => key;
  const { entries, titles } = useMemo(() => {
    const machines = new Map(visibleMachines(w, overview).map(m => [m.id, m]));
    const titles = new Map<string, string>();
    const runs = typeof outside === "object" ? outside.runs : [];
    for (const m of machines.values()) titles.set("cloud:" + m.id, m.name);
    const entries = machineEntries(data?.intervals ?? [], machines, since, now);
    // One at a time: spread into one call, a long history is more arguments than an engine takes.
    const add = (rows: typeof entries) => { for (const row of rows) entries.push(row); };
    for (const session of data?.local ?? []) {
      titles.set("local:" + session.id, session.title || (session.deleted ? "Deleted thread" : "Untitled thread"));
      add(sessionEntries(session, since));
    }
    for (const session of data?.cloud ?? []) {
      const m = machines.get(session.id);
      if (m) add(sessionEntries(session, since, m));
    }
    for (const run of runs) {
      const { id, title } = outsideThread(run);
      titles.set(id, title);
      add(outsideEntries(run));
    }
    return { entries, titles };
  }, [data, outside, w, overview, since, now]);
  // Until a wider range loads, only what is here is drawn and dated.
  const from = Math.max(since, startOf(period, now, w));
  const start = period === "All time" ? entries.reduce((first, row) => row.at >= from ? Math.min(first, row.at) : first, now) : from;
  const range = day(start) === day(now) ? date(now) : date(start) + " – " + date(now);
  const hasOutside = entries.some(row => row.source === "Outside Carbon");
  const sources = ["All sources", "Local", ...hasOutside ? ["Outside Carbon"] : [], ...w ? ["Cloud", "Subscription", "API key"] : []];
  // A refresh can take the picked source away, and its filter with it.
  const source = sources.includes(picked) ? picked : "All sources";
  const result = useMemo(() => report(entries, start, now, source, metric, group), [entries, start, now, source, metric, group]);
  const groups = (m: Metric): Group[] => [
    "Total", ...m === "minutes" ? ["Machines", "Type"] as const : ["Models"] as const,
    ...plan ? ["Members", "Private work"] as const : [], ...m === "tokens" ? ["Token type"] as const : [],
  ];
  function select(m: Metric) {
    setMetric(m);
    if (!groups(m).includes(group)) setGroup(m === "minutes" ? "Machines" : "Models");
  }
  function pick(value: Period) {
    setPeriod(value);
    setOldest(at => Math.min(at, startOf(value, Date.now(), w)));
  }
  async function refresh() {
    setError(false);
    if (overview) await loadOverview().catch(() => setError(true));
    reload(n => n + 1);
  }
  return <div className="usage-settings settings-stack">
    <SettingsHeaderAction>
      {overview && overview.workspaces.length > 1 && <SelectField label={tr("Workspace")} variant="ghost" size="sm" value={w?.id ?? null}
        onChange={selectWorkspace} options={overview.workspaces.map(item => ({ value: item.id, label: item.name }))} />}
      <Button variant="ghost" size="icon-xs" aria-label={tr("Refresh usage")} onClick={refresh} disabled={loading}><RefreshCw /></Button>
    </SettingsHeaderAction>
    {w && plan && <Allowances w={w} plan={plan} />}
    <section className="settings-section" data-setting="Spend and tokens">
      <header className={line}>
        <div className="flex flex-wrap items-center gap-2"><h2>{tr("Spend and tokens")}</h2><span className={muted}>{range}</span></div>
        <div className="flex flex-wrap">
          <Filter label={tr("Date range")} value={period} change={pick}
            values={[...w?.period ? ["Current period" as const] : [], "Today", "Last 7 days", "Last 30 days", "Last 90 days", "Last 12 months", "All time"]} />
          {(w || hasOutside) && <Filter label={tr("Source")} value={source}
            values={sources}
            change={v => { setSource(v); if ((v === "Local" || v === "Outside Carbon") && metric === "minutes") select("usd"); }} />}
        </div>
      </header>
      {loading && <p role="status" className="px-4 text-muted-foreground">{tr("Loading usage…")}</p>}
      {error && <p role="alert" className="px-4">{tr("Couldn’t refresh workspace.")}</p>}
      {data && <Spend data={result} metric={metric} metrics={plan && source !== "Local" && source !== "Outside Carbon" ? ["minutes", "usd", "tokens"] : ["usd", "tokens"]}
        select={select} group={group} groups={groups(metric)} setGroup={setGroup} name={name} />}
      {w && data && <p className="px-4 text-xs text-muted-foreground">
        {plan ? (w.owner || w.admin ? tr("Workspace machine time") : tr("Your machine time")) + (" " + tr("and model usage from accessible threads.")) : tr("The owner covers machine time for shared tasks.")} {tr("Local usage stays on this device.")}
      </p>}
      {counting || typeof outside === "string"
        ? <p role="status" className="px-4 text-xs text-muted-foreground">{counting ? tr("Counting runs outside Carbon…") : outside as string}</p>
        : outside && !outside.readsAgentRecords && <AgentRecordsNote className="px-4" onSettings={() => openCloudSettings.emit("models")} />}
      {result.unsplit && <p className="px-4 text-xs text-muted-foreground">{tr("Some runs recorded only a token total, so they have no estimated value.")}</p>}
      {data?.notes.map(note => <p role="status" className="px-4 text-xs text-muted-foreground" key={note}>{note}</p>)}
    </section>
    <Subscriptions />
    {data && <Breakdown data={result} range={range} member={member} titles={titles} w={w} plan={plan} size={size} intervals={data.intervals.filter(row => row.period == null || row.period === w?.period)} />}
    {w && overview?.privateTasks && !w.period && <OrganizationTasks w={w} overview={overview} usage />}
  </div>;
}
