import { translate as tr, useLanguage, displayLocale } from "@/lib/i18n";
import { useEffect, useState } from "react";
import { providers } from "@/components/cloud/Connections";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { cloudProviders, type CloudProvider } from "@/lib/cloudAccounts";
import { defaultSize, sizeAllowed } from "@/lib/taskOptions";
import { request, type Overview, type Provider, type Workspace } from "@/lib/workspaceCloud";

type Props = { w: Workspace; overview: Overview };
type Key = {
  id: string; name: string; scopes: string[]; project: string | null;
  created: number; expires: number; lastUsed: number | null;
  harness: string | null; modelProvider: Provider | null; size: string | null; dailyLimit: number | null;
};
type Created = { key: Key; token: string };

const permissions = [
  ["tasks:events", "Read activity", "Task and Atom events you can see, including shared work. No transcripts.", "GET /api/v1/tasks/:id/events"],
  ["usage:read", "Read usage", "The whole workspace’s weighted balance, without member details.", "GET /api/v1/usage"],
  ["tasks:create", "Create tasks", "Start private tasks with the selected agent and machine size.", "POST /api/v1/tasks"],
  ["tasks:reply", "Send replies", "Message your running tasks and Atoms that use the selected agent and connection.", "POST /api/v1/tasks/:id/replies"],
] as const;

function agentLabel(harness: string, provider: Provider) {
  return (cloudProviders[harness as CloudProvider]?.name ?? harness) + " · " + (providers[provider]?.label ?? provider);
}

export function CloudApiKeys({ w, overview, revokeOnly }: Props & { revokeOnly?: boolean }) {
  useLanguage();
  if (!overview.apiAccess || overview.preview) return null;
  const id = JSON.stringify([overview.user.id, w.id, !!w.plan]);
  return <section className="settings-section min-w-0 text-ui wrap-anywhere" data-setting="API keys">
    <h2>{tr("API keys")}</h2>
    {revokeOnly ? <KeyList key={id} w={w} overview={overview} /> : <Keys key={id} w={w} overview={overview} />}
  </section>;
}

function Keys({ w, overview }: Props) {
  const [view, setView] = useState<"list" | "new" | Created>("list");
  const close = () => setView("list");
  if (typeof view === "object") return <CopyOnce created={view} close={close} />;
  if (view === "new" && w.plan) return <NewKey w={w} overview={overview} created={setView} cancel={close} />;
  return <KeyList w={w} overview={overview} create={() => setView("new")} />;
}

function CopyOnce({ created, close }: { created: Created; close: () => void }) {
  useLanguage();
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(created.token);
      setStatus(tr("Copied"));
    } catch {
      setStatus(tr("Couldn’t copy. Allow clipboard access and try again."));
    }
  }
  return <div className="settings-card grid gap-3 p-4">
    <p role="status">{tr("Save")} <strong>{created.key.name}</strong> {tr("in a secret manager now. You can’t copy this key again after you leave.")}</p>
    <div className="flex flex-wrap items-center gap-2">
      <span aria-hidden className="mr-auto font-mono text-muted-foreground">••••••••••••</span>
      <Button size="sm" variant="ghost" onClick={close}>{tr("Dismiss")}</Button>
      <Button size="sm" autoFocus onClick={copy}>{tr("Copy key")}</Button>
    </div>
    {status && <p role="status">{status}</p>}
    <details>
      <summary className="cursor-pointer">{tr("Use this key")}</summary>
      <p className="my-2 text-muted-foreground">{tr("Send it as a Bearer token in the Authorization header on your Carbon Cloud server.")}</p>
      {permissions.map(([scope, , , path]) => created.key.scopes.includes(scope) &&
        <code key={scope} className="block select-text text-xs">{path}</code>)}
    </details>
  </div>;
}

const date = (time: number) => new Date(time * 1000).toLocaleDateString(displayLocale());

function KeyList({ w, overview, create }: Props & { create?: () => void }) {
  useLanguage();
  const [keys, setKeys] = useState<Key[]>();
  const [retry, setRetry] = useState(0);
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setError("");
    request<{ keys: Key[] }>("apiKeyList", { workspace: w.id }).then(result => {
      if (live) setKeys(result.keys);
    }).catch(() => { if (live) setError(tr("Couldn’t load API keys.")); });
    return () => { live = false; };
  }, [w.id, retry]);

  async function revoke(id: string) {
    setBusy(true);
    setError("");
    try {
      await request("apiKeyRevoke", { workspace: w.id, id });
      setKeys(rows => rows?.filter(row => row.id !== id));
      setConfirm("");
    } catch {
      setError(tr("Couldn’t revoke the key. Check your connection and try again."));
    } finally { setBusy(false); }
  }

  return <fieldset className="settings-card settings-rows min-w-0" disabled={busy}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0 flex-1 basis-48">
        <p>{tr("Personal keys run as")} {overview.user.email || overview.user.name} {tr("in")} {w.name}.</p>
        {create && !w.plan && <p className="text-muted-foreground">{tr("An active plan is required to create keys.")}</p>}
      </div>
      {create && <Button size="sm" variant="outline" disabled={!w.plan || !keys} onClick={create}>{tr("New key")}</Button>}
    </div>
    {!create && keys?.length === 0 && <p className="text-muted-foreground">{tr("No API keys")}</p>}
    {!keys && (error ? <div className="flex items-center justify-between gap-2" role="alert">
      {error}<Button size="sm" variant="outline" onClick={() => setRetry(n => n + 1)}>{tr("Retry")}</Button>
    </div> : <p role="status" className="text-muted-foreground">{tr("Loading keys…")}</p>)}
    {keys?.map(key => {
      const project = w.projects.find(p => p.id === key.project);
      const details = [project?.name || project?.repo || key.project,
        key.harness && key.modelProvider && agentLabel(key.harness, key.modelProvider),
        key.size, key.dailyLimit && `${key.dailyLimit} writes/day (UTC)`];
      return <div key={key.id} className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-56">
          <p className="font-medium">{key.name}</p>
          <p>{key.scopes.map(s => permissions.find(([scope]) => s === scope)?.[1] ?? s).join(" · ")}</p>
          {key.project && <p className="text-muted-foreground">{details.filter(Boolean).join(" · ")}</p>}
          <p className="text-xs text-muted-foreground">{tr("Created")} {date(key.created)} · {key.lastUsed === null ? tr("Never used") : tr("Last used {{0}}", date(key.lastUsed))} · {key.expires * 1000 <= Date.now() ? tr("Expired") : tr("Expires")} {date(key.expires)}</p>
        </div>
        {confirm === key.id ? <div className="flex w-full flex-wrap items-center gap-2">
          <p className="mr-auto">{tr("Revoke this key immediately?")}</p>
          <Button size="sm" variant="ghost" onClick={() => setConfirm("")}>{tr("Cancel")}</Button>
          <Button size="sm" variant="destructive" onClick={() => revoke(key.id)}>{tr("Confirm revoke")}</Button>
          {error && <p className="w-full text-destructive" role="alert">{error}</p>}
        </div> : <Button size="sm" variant="outline" aria-label={tr("Revoke {{0}}", key.name)} onClick={() => {
          setError(""); setConfirm(key.id);
        }}>{tr("Revoke")}</Button>}
      </div>;
    })}
  </fieldset>;
}

function NewKey({ w, overview, created, cancel }: Props & { created: (result: Created) => void; cancel: () => void }) {
  useLanguage();
  const projects = w.projects.filter(p => !p.archived);
  const sizes = overview.sizes.filter(s => sizeAllowed(w, s));
  const agents = Object.entries(overview.agents).flatMap(([harness, ids]) => ids
    .filter(id => overview.connections.includes(id) && overview.versions[id])
    .map(modelProvider => ({ harness, modelProvider, value: `${harness}/${modelProvider}`, label: agentLabel(harness, modelProvider) })));
  const [name, setName] = useState("");
  const [days, setDays] = useState(7);
  const [scopes, setScopes] = useState<string[]>([]);
  const [projectId, setProject] = useState(projects.length === 1 ? projects[0].id : "");
  const [agentId, setAgent] = useState(agents[0]?.value ?? "");
  const [sizeId, setSize] = useState(defaultSize(sizes, w)?.id ?? "");
  const [limit, setLimit] = useState("5");
  const [accepted, setAccepted] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const tasks = scopes.some(s => s.startsWith("tasks:"));
  const create = scopes.includes("tasks:create");
  const write = create || scopes.includes("tasks:reply");
  const project = tasks ? projects.find(p => p.id === projectId) : undefined;
  const needsGitHub = create && project?.repo && !overview.local && (!overview.connections.includes("github") || !overview.versions.github);
  const agent = agents.find(a => a.value === agentId);
  const size = create ? sizes.find(s => s.id === sizeId) : undefined;
  const dailyLimit = Number(limit);
  const data = {
    workspace: w.id, name: name.trim(), days, scopes,
    ...(project && { project: project.id }),
    ...(write && agent && project && {
      harness: agent.harness, modelProvider: agent.modelProvider, dailyLimit, ...(size && { size: size.id }),
      consent: { model: overview.versions[agent.modelProvider], github: overview.versions.github ?? null, weight: size?.weight ?? null,
        setup: project.setupVersion ?? 0, copy: project.copyVersion ?? null, branch: project.branch ?? "" },
    }),
  };
  const permission = JSON.stringify(data);
  const valid = data.name.length > 0 && data.name.length <= 60 && scopes.length > 0 && (!tasks || !!project) && !needsGitHub
    && (!create || !!size) && (!write || (!!agent && Number.isInteger(dailyLimit) && dailyLimit >= 1 && dailyLimit <= 100));
  const confirmed = valid && accepted === permission;

  return <form className="settings-card settings-rows" onSubmit={async event => {
    event.preventDefault();
    if (!confirmed || busy) return;
    setBusy(true);
    setError("");
    try { created(await request<Created>("apiKeyCreate", data)); }
    catch {
      setError(tr("Couldn’t confirm creation. Check your key list before trying again."));
      setAccepted("");
      setBusy(false);
    }
  }}>
    <fieldset disabled={busy} className="grid min-w-0 grid-cols-1 gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid min-w-0 flex-1 basis-44 gap-1">{tr("Key name")}
          <Input name="name" autoFocus required maxLength={60} placeholder={tr("Nightly checks")} value={name} onChange={e => setName(e.target.value)} />
        </label>
        <div className="grid gap-1">{tr("Expires in")}
          <SelectField label={tr("Expires in")} value={days} onChange={setDays} options={[1, 7, 30, 90].map(value => ({ value, label: value === 1 ? "1 day" : tr("{{0}} days", value) }))} />
        </div>
      </div>
      <fieldset className="grid min-w-0 gap-2">
        <legend className="mb-1">{tr("Permissions")}</legend>
        {permissions.map(([scope, label, detail]) => <label key={scope} className="flex items-start gap-2">
          <input type="checkbox" name={scope} className="mt-1 shrink-0" checked={scopes.includes(scope)}
            onChange={e => setScopes(e.target.checked ? [...scopes, scope] : scopes.filter(s => s !== scope))} />
          <span>{label} <span className="block text-xs text-muted-foreground">{detail}</span></span>
        </label>)}
      </fieldset>
      {tasks && <div className="flex flex-wrap items-center justify-between gap-2">
        {tr("Project")}
        {projects.length ? <SelectField label={tr("Project")} className="max-w-full" size="sm" value={projectId} onChange={setProject}
          options={projects.map(p => ({ value: p.id, label: p.name || p.repo }))} /> :
          <span className="text-muted-foreground">{tr("Add an active project first.")}</span>}
      </div>}
      {write && <>
        {needsGitHub && <p role="alert">{tr("Connect GitHub in Models to use this project.")}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {tr("Agent and connection")}
          {agents.length ? <SelectField label={tr("Agent and connection")} className="max-w-full" size="sm" value={agentId} onChange={setAgent} options={agents} /> :
            <span className="text-muted-foreground">{tr("Connect a model in Models first.")}</span>}
        </div>
        {create && <div className="flex flex-wrap items-center justify-between gap-2">
          {tr("Machine size for new threads")}
          {sizes.length ? <SelectField label={tr("Machine size for new threads")} className="max-w-full" size="sm" value={sizeId} onChange={setSize}
            options={sizes.map(s => ({ value: s.id, label: tr("{{0}} CPU / {{1}} GB · {{2}}× minutes", s.cpu, s.ram, s.weight) }))} /> :
            <span className="text-muted-foreground">{tr("No machine size is available on this plan.")}</span>}
        </div>}
        <label className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 flex-1 basis-40">{tr("Daily write limit (UTC)")} <span className="block text-xs text-muted-foreground">{tr("1–100 new threads and replies combined per key.")}</span></span>
          <Input type="number" name="dailyLimit" required min={1} max={100} value={limit} onChange={e => setLimit(e.target.value)} className="w-20" />
        </label>
      </>}
      <div className="grid gap-2 rounded-lg bg-muted p-3">
        <p>{tr("Anyone with this key acts as")} {overview.user.email || overview.user.name} {tr("in")} {w.name}.</p>
        {write && <p>{overview.local ? tr("Simulated runs only. No charges.") :
          tr("Runs use workspace minutes and your model provider may bill separately.")} {tr("Agents can run code and access project variables")}{overview.versions.github ? tr(" and your GitHub connection") : ""}.</p>}
        {write && project && <p className="text-xs text-muted-foreground">{project.repo || project.name} · {project.branch || tr("Default branch")} {tr("· Setup v")}{project.setupVersion ?? 0}</p>}
        <label className="flex items-start gap-2">
          <input type="checkbox" name="confirm" className="mt-1 shrink-0" required disabled={!valid} checked={confirmed}
            onChange={e => setAccepted(e.target.checked ? permission : "")} />
          {tr("I authorize these permissions")}{write ? tr(" and the use of my connections") : ""}.
        </label>
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" type="button" onClick={cancel}>{tr("Cancel")}</Button>
        <Button type="submit" size="sm" disabled={!confirmed || busy}>{busy ? tr("Creating…") : tr("Create key")}</Button>
      </div>
    </fieldset>
  </form>;
}
