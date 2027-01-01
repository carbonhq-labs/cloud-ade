import { useTranslate, translate } from "@/lib/i18n";
import { useState } from "react";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { CloudSpend, type CloudUsage } from "@/components/cloud/CloudSpend";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { TurnUsage } from "@/lib/apiCost";
import { cloudAgentName } from "@/lib/cloudAccounts";
import { hasTaskAccess, isCloudConversation, openCloudTask, request, usesSubscription,
  type Chat, type Machine, type Overview, type Workspace } from "@/lib/workspaceCloud";

type Props = { overview: Overview; w: Workspace; usage?: boolean };
const agent = (m: Machine) => cloudAgentName(m.harness) || m.harness;
const hasTokens = (row: Omit<TurnUsage, "perModel">) =>
  row.inputTokens || row.outputTokens || row.cachedInputTokens || row.cacheWriteTokens;

export function OrganizationTasks({ w, overview, usage }: Props) {
  const tr = useTranslate();
  const [query, setQuery] = useState("");
  const machines = overview.privateTasks && hasTaskAccess(w, overview)
    ? w.machines.filter(m => isCloudConversation(m, overview, w)) : [];
  const projects = new Map(w.projects.map(p => [p.id, p.repo]));
  const search = query.trim().toLowerCase();
  const rows = machines.filter(m => [m.name, projects.get(m.project ?? ""), m.state, m.kind, agent(m)].join(" ")
    .toLowerCase().includes(search));
  const title = usage ? "Usage breakdown" : "Cloud activity";
  const running = machines.filter(m => m.state === "running").length;
  return <section className="settings-section" data-setting={title}>
    <header>
      <h2>{tr(title)}</h2>
      <p className="text-muted-foreground">{usage ?
        tr("Check each task’s latest usage. Estimated API value is separate from your Carbon bill.") :
        tr("Current status of the Cloud tasks and Atoms you can access.")}</p>
    </header>
    <div className="settings-card settings-rows">
      {!!machines.length && <div className="flex flex-wrap items-center justify-between gap-2">
        <Input type="search" className="max-w-72" aria-label={tr("Filter tasks")} placeholder={tr("Search tasks, projects or agents")}
          value={query} onChange={event => setQuery(event.target.value)} />
        {!usage && <span className="text-muted-foreground tabular-nums">{running} {tr("of")} {machines.length} {tr("running")}</span>}
      </div>}
      {rows.map(m => <div key={m.id} className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-44">
          <p>{m.name}</p>
          <p className="text-muted-foreground">{[projects.get(m.project ?? ""), m.kind === "atom" && "Atom", agent(m),
            usage ? usesSubscription(m) ? "Subscription" : "API key" : m.state,
            !usage && m.pull && "#" + m.pull.number + " · " + m.pull.status].filter(Boolean).join(" · ")}</p>
        </div>
        {usage ? <TaskSpend key={JSON.stringify([m.project, m.handoff?.grant, m.harness])} m={m} workspace={w.id} /> :
          <Button size="sm" variant="outline" aria-label={tr("Open {{0}}", m.name)} onClick={() => openCloudTask.emit(m.id)}>{tr("Open")}<ArrowUpRight /></Button>}
      </div>)}
      {!rows.length && <p className="text-muted-foreground">{machines.length ? tr("No matching tasks.") : tr("No Cloud tasks available.")}</p>}
    </div>
  </section>;
}

function TaskSpend({ m, workspace }: { m: Machine; workspace: string }) {
  const tr = useTranslate();
  const [spend, setSpend] = useState<CloudUsage>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  async function load() {
    setBusy(true);
    setSpend(undefined);
    setStatus("");
    try {
      const { spend, stale, pending } = await request<Chat>("desktop/read", { workspace, id: m.id, project: m.project });
      const hasData = spend && (spend.tokens || spend.turns.some(t => t.costUsd != null ||
        (t.perModel.length ? t.perModel.some(hasTokens) : hasTokens(t))));
      if (hasData) setSpend(spend);
      setStatus(pending ? "Waiting for usage" : !hasData ? "No usage reported" : stale ? "Last saved" : "");
    } catch { setStatus(translate("Usage unavailable")); }
    finally { setBusy(false); }
  }
  return <div className="flex flex-wrap items-center gap-1">
    {status && <span role="status" className="text-muted-foreground">{status}</span>}
    {spend && <CloudSpend spend={spend} harness={m.harness} />}
    {spend || status ? <Button variant="ghost" size="icon-xs" aria-label={tr("Refresh usage for {{0}}", m.name)} onClick={load}><RefreshCw /></Button> :
      <Button variant="outline" size="sm" disabled={busy} onClick={load}>{busy ? tr("Loading…") : tr("View usage")}</Button>}
  </div>;
}
