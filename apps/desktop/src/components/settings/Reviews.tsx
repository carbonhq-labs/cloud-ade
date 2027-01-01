import { translate, useTranslate, displayLocale } from "@/lib/i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Settings as SettingsIcon } from "lucide-react";
import LogoOrb from "../LogoOrb";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import SettingRow from "./SettingRow";
import { readWorkflow, usePrivateWorkflow } from "@/components/cloud/PrivateWorkflow";
import { sizeAllowed } from "@/lib/taskOptions";
import { hasPrivateWorkflows, openCloudSettings, external, request, type Project, type Workspace, type Overview } from "@/lib/workspaceCloud";

export const modes = [
  { value: "off", get label() { return translate("Off"); }, get description() { return translate("No automatic reviews"); } },
  { value: "manual", get label() { return translate("Manual only"); }, get description() { return translate("Only pull requests you send for review"); } },
  { value: "once", get label() { return translate("Once"); }, get description() { return translate("First review only, when a pull request opens"); } },
  { value: "always", get label() { return translate("Every push"); }, get description() { return translate("Each opening and every later push"); } },
] as const;
const thresholds = [
  { value: "high", get label() { return translate("High only"); } },
  { value: "medium", get label() { return translate("Medium and high"); } },
  { value: "low", get label() { return translate("All severities"); } },
] as const;
const statuses = [
  { value: "open", get label() { return translate("Open"); } },
  { value: "resolved", get label() { return translate("Resolved"); } },
  { value: "irrelevant", get label() { return translate("Irrelevant"); } },
] as const;
type Finding = {
  id: string; pr: number; sha: string; path: string; line: number; side: "LEFT" | "RIGHT";
  status: typeof statuses[number]["value"]; severity: typeof thresholds[number]["value"];
  confidence: "confirmed" | "investigate"; category: "bug" | "risk" | "maintainability" | "refactor";
  body: string; posted: boolean; unconfirmed?: boolean;
};
type Run = {
  id: string; pr: number; sha: string; state: string; url?: string; started: number;
  coverage?: {
    total: number; reviewed: number; passes: number; completed: number; incomplete: boolean;
    mergeBase: string; skipped: { path: string; reason: string }[];
  };
};
export type ApproveRules = { enabled: boolean; threshold: "low" | "medium" | "high"; exclude: string[] };
export type Guide = { pr: number; sha: string; created: number; chapters: { title: string; summary: string; files: string[] }[] };
export type Settings = {
  status?: boolean; forks?: boolean; approve?: ApproveRules; own?: boolean; login?: string | null;
  enabled?: boolean; cap?: number; error?: string; expectedSetup?: number; guides?: boolean; guide?: Guide | null;
  model?: { harness: string; provider: string; model: string; effort: string; connected: boolean };
  mode: typeof modes[number]["value"]; threshold: Finding["severity"]; investigate: boolean;
  history: Run[]; findings: Finding[];
};

export function Reviews({ w, overview }: { w: Workspace; overview: Overview }) {
  const tr = useTranslate();
  const projects = w.projects.filter(p => p.creator === overview.user.id && p.repo && !p.archived && (!overview.hosted || p.audience === "private"));
  const [selected, select] = useState("");
  if (overview.hosted && !hasPrivateWorkflows(overview)) return null;
  const project = projects.find(p => p.id === selected) ?? projects[0];
  return <section className="settings-section" data-setting="Automatic reviews">
    {!overview.hosted && <h2>{tr("Automatic reviews")}</h2>}
    <div className="settings-card settings-rows">
      {!project ? <div className="flex flex-wrap items-center justify-between gap-2"><p>{tr("Only project owners can configure reviews. Add a GitHub project to get started.")}</p>
        {!overview.hosted && <Button size="sm" onClick={() => openCloudSettings.emit("workspaceProjects")}>{tr("Add project")}</Button>}</div> :
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 wrap-anywhere">{tr("Repository")}
            <p className="text-xs text-muted-foreground">{tr("Owner:")} {overview.user.name} {overview.user.email && `(${overview.user.email})`}</p>
          </div>
          <SelectField label={tr("Repository")} roundedMenu className="max-w-full" value={project.id} onChange={select}
            options={projects.map(p => ({ value: p.id, label: p.repo }))} />
        </div>}
    </div>
    {project && <ReviewForm key={project.id} w={w} project={project} overview={overview} />}
  </section>;
}

function active(run: Run) {
  return ["Queued", "Starting", "Reviewing", "Sending", "Publishing"].includes(run.state);
}

export function ReviewForm({ w, project, overview, pull, agentOnly, picker, heading, initialMode, onSettings }: {
  pull?: number; agentOnly?: boolean; w: Workspace; project: Project; overview: Overview;
  /// Rows drawn first in the review card, such as the repository picker on Agent config.
  picker?: ReactNode;
  /// Agent config's section header; the form then draws its own sections, Guides included.
  heading?: ReactNode;
  /** The mode picked in the repositories table, waiting here for consent. */
  initialMode?: Settings["mode"]; onSettings?: (settings: Settings) => void;
}) {
  const tr = useTranslate();
  const workspace = w.id;
  const id = project.id;
  const hosted = !!overview.hosted;
  const [settings, setSettings] = useState<Settings>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<Settings["mode"] | undefined>(initialMode);
  const [threshold, setThreshold] = useState<Settings["threshold"]>();
  const [investigate, setInvestigate] = useState<boolean>();
  const [accepted, setAccepted] = useState("");
  const [dirty, setDirty] = useState(false);
  const pending = useRef(new Map<number, string>());
  const workflow = usePrivateWorkflow<Settings>(overview, workspace, `reviews.${id}`, updated => {
    setSettings(updated);
    setMode(undefined);
    setAccepted("");
    setDirty(false);
  });
  const busy = saving || workflow.pending;
  const reported = useRef(onSettings);
  reported.current = onSettings;
  useEffect(() => { if (settings) reported.current?.(settings); }, [settings]);
  const [refresh, setRefresh] = useState(false);
  const readFailed = hosted && !settings && !!error;
  useEffect(() => {
    if (busy || (!refresh && (readFailed || (settings && !settings.history.some(active))))) return;
    let live = true;
    const load = () => (hosted ? readWorkflow<Settings>(workspace, "reviewSettings", { project: id }, () => live)
      : request<Settings>("reviewSettings", { workspace, project: id }))
      .then(data => { if (live) setSettings(data); })
      .catch(e => { if (live) setError(String(e)); })
      .finally(() => { if (live && refresh) setRefresh(false); });
    const timer = settings && !refresh ? setTimeout(load, 5000) : undefined;
    if (!settings || refresh) void load();
    return () => { live = false; clearTimeout(timer); };
  }, [workspace, id, settings, busy, hosted, refresh, readFailed]);

  async function save(data: object) {
    if (hosted) {
      setError("");
      if (Object.keys(data).length) workflow.send("reviewSettings", { project: id, ...data });
      else setRefresh(true);
      return true;
    }
    setSaving(true); setError("");
    try {
      setSettings(await request<Settings>("reviewSettings", { workspace, project: id, ...data }));
      if ("enabled" in data) {
        setMode(undefined); setThreshold(undefined); setInvestigate(undefined); setAccepted(""); setDirty(false);
      }
      return true;
    } catch (e) { setError(String(e)); return false; }
    finally { setSaving(false); }
  }
  if (!settings) return <>{workflow.notice}{error ? <div role="alert">{error} <Button size="sm" disabled={busy} onClick={() => save({})}>{tr("Retry")}</Button></div>
    : !workflow.pending && <p role="status" className="px-4 text-muted-foreground">{tr("Loading reviews…")}</p>}</>;

  const github = hosted ? !!overview.versions.github : overview.connections.includes("github");
  const modelReady = settings.model?.connected !== false;
  const expectedSetup = hosted || overview.projectSetup ? project.setupVersion ?? 0 : undefined;
  const stale = expectedSetup !== undefined && settings.enabled && (settings.expectedSetup ?? 0) !== expectedSetup;
  const size = overview.sizes.find(s => sizeAllowed(w, s));
  const simulated = overview.local;
  const unavailable = !hosted && (!overview.compute || overview.preview || (!simulated && overview.demo));
  const current = mode ?? settings.mode ?? "off";
  const enabled = current !== "off";
  const ready = !unavailable && !!settings.mode && (simulated || !!size);
  const canRun = ready && !!settings.enabled && settings.mode !== "off" && !stale && github && modelReady;
  const approval = (hosted || overview.checkoutReviews) && size ? { size: size.id, weight: size.weight, github: overview.versions.github } : undefined;
  const permission = JSON.stringify([current, expectedSetup, simulated, size?.id, size?.weight, approval]);
  const consent = accepted === permission;
  const canSave = enabled ? ready && github && modelReady && consent : !!settings.enabled;
  const changed = dirty || investigate !== undefined || current !== (settings.enabled && !stale ? settings.mode : "off");

  async function run(pr: number) {
    if (!canRun || busy || !Number.isSafeInteger(pr) || pr < 1) return;
    if (settings?.history.some(r => r.pr === pr && active(r))) {
      setError(tr("A review of #{{0}} is already in progress.", pr));
      return;
    }
    if (hosted) return void save({ run: pr });
    const requestId = pending.current.get(pr) ?? crypto.randomUUID();
    pending.current.set(pr, requestId);
    if (await save({ run: pr, requestId })) pending.current.delete(pr);
  }
  if (pull != null) {
    const latest = settings.history.find(r => r.pr === pull);
    const running = !!latest && active(latest);
    const configure = () => openCloudSettings.emit("workspaceReviews");
    return <div className="pull-review">
      {workflow.notice}
      <span role="status">{latest ? (tr("Latest review ·") + " ") + latest.state : tr("Not reviewed yet")}</span>
      <button className="pull-blue" onClick={configure}><SettingsIcon/>{tr("Review settings")}</button>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {canRun ? <>
        <div className="pull-control">
          <button disabled={busy || running} onClick={() => void run(pull)}>
            <LogoOrb state="idle" size={15}/>{busy || running ? tr("Reviewing…") : tr("Run Carbon review")}
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger aria-label={tr("Review options")}><ChevronDown/></DropdownMenuTrigger>
            <DropdownMenuContent className="pull-menu" align="end">
              <DropdownMenuItem disabled>{tr("Per-review depth unavailable")}</DropdownMenuItem>
              <DropdownMenuItem onSelect={configure}><SettingsIcon/>{tr("Review settings")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <span className="text-center">{tr("Uses workspace minutes")}{hosted ? "" : tr(" and may post comments on GitHub")}.</span>
      </> : <p>{tr("Review unavailable with the saved settings.")}</p>}
    </div>;
  }
  const status = stale ? "Project setup changed. Save again to resume reviews." : settings.error ? undefined :
    modes.find(m => m.value === current)?.description;
  const note = settings.error ? <p role="alert" className="wrap-anywhere text-destructive">{settings.error}</p>
    : unavailable ? <p>{tr("This preview cannot run reviews or post to GitHub.")}</p>
    : !settings.mode ? <p>{tr("Update your Cloud worker to configure reviews.")}</p>
    : !modelReady ? <p>{tr("Carbon’s review model isn’t set up on this server yet.")}</p>
    : simulated ? <p className="text-muted-foreground">{tr("Simulation only. Carbon uses sample PR #1, with no GitHub posts or charges.")}</p>
    : !size ? <p>{tr("No review machine is available on this plan.")}</p> : null;
  const form = <form onSubmit={e => {
    e.preventDefault();
    if (!canSave || busy) return;
    const fields = Object.fromEntries(new FormData(e.currentTarget));
    if (hosted) {
      void save(enabled ? { enabled, mode: current, cap: Number(fields.cap), expectedSetup, consent: approval } : { enabled: false });
      return;
    }
    if (!ready) {
      void save({ enabled: false, mode: "off", publish: false });
      return;
    }
    void save({ enabled, mode: current, ...(enabled && approval && { consent: approval }), threshold: threshold ?? settings.threshold ?? "medium",
      investigate: investigate ?? settings.investigate === true, cap: Number(fields.cap), publish: enabled && consent, expectedSetup });
  }} onChange={() => setDirty(true)}>
    <fieldset disabled={busy} className="settings-rows min-w-0">
      {picker}
      <SettingRow id={`review-mode-${id}`} label="Mode" asGroup description={status}>
        <SelectField label={tr("Review mode")} roundedMenu size="sm" variant="ghost" value={current} options={modes}
          onChange={value => { setMode(value); setAccepted(""); }} />
      </SettingRow>
      {note && <div className="wrap-anywhere">{note}</div>}
      {ready && <p className="text-muted-foreground">{size && !simulated && tr("{{0}} pays {{1}}× workspace minutes for a {{2}} CPU / {{3}} GB machine. ", w.name, size.weight, size.cpu, size.ram)}
        {tr("Carbon pays for the model, GPT-6.2 Sol at medium effort.")} {expectedSetup !== undefined && tr("Setup v{{0}}. ", expectedSetup)}
        {tr("Reviews don’t run project setup scripts or PR code.")} {hosted || (!settings.status && !settings.approve?.enabled) ? tr("Carbon won’t approve or block merges.") : tr("Carbon approves or fails its check only where this repository turns that on.")}</p>}
      {ready && enabled && <>
        <SettingRow id={`review-cap-${id}`} label="Daily limit" description={tr("Reviews per day in this repository, counted in UTC.")}>
          <Input id={`review-cap-${id}`} type="number" name="cap" className="w-20" required min={1} max={50} defaultValue={settings.cap ?? 5}
            onChange={() => { if (hosted) setAccepted(""); }} />
        </SettingRow>
        {!hosted && <>
          <SettingRow id={`review-threshold-${id}`} label="Minimum severity to post" asGroup description={tr("Findings below it stay in Carbon.")}>
            <SelectField label={tr("Minimum severity to post")} roundedMenu size="sm" variant="ghost" value={threshold ?? settings.threshold ?? "medium"}
              onChange={value => { setThreshold(value); setDirty(true); }} options={thresholds} />
          </SettingRow>
          <SettingRow id={`review-investigate-${id}`} label="Post findings that need investigation"
            description={tr("Off keeps unconfirmed findings in Carbon until you triage them.")}>
            <Switch id={`review-investigate-${id}`} checked={investigate ?? !!settings.investigate} onCheckedChange={setInvestigate} />
          </SettingRow>
        </>}
        {!github ? <div className="flex flex-wrap items-center justify-between gap-2">
          <p>{hosted ? tr("Check the GitHub connection in Models.") : tr("Connect GitHub to review pull requests.")}</p>
          {!hosted && <Button variant="outline" size="sm" type="button" onClick={() => openCloudSettings.emit("models")}>{tr("Connect GitHub")}</Button>}
        </div> : modelReady && <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" name={hosted ? undefined : "publish"} required checked={consent} onChange={e => setAccepted(e.target.checked ? permission : "")} />
          {hosted ? tr("Use workspace minutes to review pull requests privately. GitHub access is read-only.") :
            simulated ? tr("Allow simulated reviews on a sample PR.") : tr("Use workspace minutes to review PRs and publish comments with my GitHub account.")}
        </label>}
      </>}
      {(enabled || settings.enabled) && changed && <div className="flex items-center justify-end gap-2">
        <Button size="sm" variant="ghost" type="reset" onClick={() => {
          setMode(undefined); setThreshold(undefined); setInvestigate(undefined); setAccepted(""); setDirty(false);
        }}>{tr("Cancel")}</Button>
        <Button size="sm" formNoValidate={!enabled} disabled={!canSave}>{!enabled ? tr("Turn off") : settings.enabled ? tr("Save changes") : tr("Turn on reviews")}</Button>
      </div>}
    </fieldset>
  </form>;
  const manual = !agentOnly && canRun && <form className="grid gap-1.5" onSubmit={e => {
    e.preventDefault();
    void run(Number(new FormData(e.currentTarget).get("pr")));
  }}>
    <div className="flex flex-wrap items-center gap-2">
      <label className="mr-auto flex items-center gap-2">{tr("PR number")}<Input name="pr" required type="number" min={1} defaultValue={simulated ? 1 : undefined} readOnly={simulated} className="w-28" /></label>
      <Button variant="outline" size="sm" disabled={busy}>{simulated ? tr("Simulate review") : tr("Review PR")}</Button>
    </div>
    <p className="text-xs text-muted-foreground">{tr("Manual reviews and rechecks use the saved settings and count toward the daily limit of")} {settings.cap}.{!hosted && !simulated && tr(" They can post to GitHub.")}</p>
  </form>;
  const card = <>
    <div className="settings-card" data-setting="Review mode">
      {form}
      {manual && <div className="border-t border-hairline px-(--settings-inset) py-3.5">{manual}</div>}
    </div>
    {error && <p role="alert" className="px-4 wrap-anywhere text-destructive">{error}</p>}
    {workflow.notice}
  </>;
  if (agentOnly) return <>
    <section className="settings-section">{heading}{card}</section>
    <section className="settings-section" data-setting="Guides">
      <header>
        <h2>{tr("Guides")}</h2>
        <p className="text-muted-foreground">{tr("Review pull requests in chapters with summaries linked to the changed files")}</p>
      </header>
      <div className="settings-card settings-rows">
        <SettingRow id={`review-guides-${id}`} label="Generate pull request guides"
          description={tr("Writes a guide with each review of {{0}}. Read it in a pull request’s Guide tab.", project.repo)}>
          <Switch id={`review-guides-${id}`} checked={!!settings.guides} disabled={busy} onCheckedChange={guides => void save({ guides })} />
        </SettingRow>
      </div>
    </section>
  </>;
  return <>
    {card}
    <ReviewResults settings={settings} busy={busy || refresh} simulated={simulated} hosted={hosted} publicReviews={!hosted && !simulated && !unavailable}
      save={save} recheck={canRun ? run : undefined} />
  </>;
}

function ReviewResults({ settings, busy, simulated, hosted, publicReviews, save, recheck }: {
  settings: Settings; busy: boolean; simulated: boolean; hosted: boolean; publicReviews: boolean;
  save: (data: object) => Promise<boolean>; recheck?: (pr: number) => void;
}) {
  const tr = useTranslate();
  const [expanded, setExpanded] = useState(false);
  const { history, findings = [] } = settings;
  const visible = expanded ? history : history.filter((r, i) => i < 3 || active(r));
  return <>
    <header className="mt-3 flex items-center justify-between gap-2" data-setting="Review history">
      <h2>{tr("Review history")}</h2>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => save({})}>{tr("Refresh")}</Button>
    </header>
    <div className="settings-card settings-rows">
      {!history.length && <p className="text-muted-foreground">{tr("No reviews yet.")}</p>}
      {visible.map((r, i) => {
        const latest = history.find(item => item.pr === r.pr) === r;
        const c = r.coverage;
        return <div key={r.id ?? i} className="grid min-w-0 gap-1 wrap-anywhere">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto font-medium">#{r.pr} · {r.state}{!latest && tr(" · Older run")}</span>
            {publicReviews && r.state !== "Simulated" && r.url?.startsWith("https://github.com/") && <Button size="xs" variant="outline" onClick={() => external(r.url!)}>{tr("View on GitHub")}</Button>}
            {recheck && latest && !active(r) && <Button size="xs" variant="outline" disabled={busy} onClick={() => recheck(r.pr)}>{tr("Recheck #")}{r.pr}</Button>}
          </div>
          <p className="text-xs text-muted-foreground">{new Date(r.started * 1000).toLocaleString(displayLocale())} · <code>{r.sha.slice(0, 7)}</code>{c?.mergeBase && <> {tr("· Merge base")} <code>{c.mergeBase.slice(0, 7)}</code></>}</p>
          {c && <>
            <p className="tabular-nums">{c.reviewed}/{c.total} {tr("files reviewed ·")} {c.completed}/{c.passes} {tr("passes")}{(c.incomplete || (!active(r) && c.completed < c.passes)) && tr(" · Incomplete coverage")}</p>
            {!!c.skipped.length && <details>
              <summary className="cursor-pointer text-muted-foreground">{tr("Skipped files (")}{c.skipped.length})</summary>
              <ul className="mt-1 grid gap-1 text-xs">{c.skipped.map(({ path, reason }, index) => <li key={index}><code>{path}</code> · {reason}</li>)}</ul>
            </details>}
          </>}
        </div>;
      })}
      {(expanded || visible.length < history.length) && <div>
        <Button variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? tr("Show fewer reviews") : tr("Show all {{0}} reviews", history.length)}
        </Button>
      </div>}
    </div>
    <header className="mt-3">
      <h2>{tr("Latest findings")}</h2>
      <p className="text-xs text-muted-foreground">{tr("Triage stays in Carbon.")}{!hosted && tr(" Changing status doesn’t edit GitHub comments.")}</p>
    </header>
    <div className="settings-card settings-rows">
      {!findings.length && <p className="text-muted-foreground">{tr("No findings recorded.")}</p>}
      {findings.map(f => {
        const latest = history.find(r => r.pr === f.pr);
        const outdated = latest && (latest.sha !== f.sha || latest.state === "Superseded");
        return <article key={f.id} className="grid min-w-0 gap-1.5 wrap-anywhere">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto font-medium">#{f.pr} · <span className="capitalize">{f.severity}</span> {f.category} · {f.confidence === "confirmed" ? tr("Confirmed") : tr("Investigate")}</span>
            <SelectField label={tr("Status for #{{0}} {{1}}:{{2}}", f.pr, f.path, f.line)} size="sm" disabled={busy} value={f.status} options={statuses} onChange={status => void save({ finding: f.id, status })} />
          </div>
          <p className="text-xs text-muted-foreground"><code>{f.path}:{f.line}</code> ({f.side === "LEFT" ? tr("old") : tr("new")}) · {f.sha.slice(0, 7)}{outdated && tr(" · Outdated")} · {hosted ? tr("Private") : simulated ? tr("Simulated") : f.unconfirmed ? tr("Publication unconfirmed") : f.posted ? tr("Posted to GitHub") : tr("Carbon only")}</p>
          <p className="select-text whitespace-pre-wrap">{f.body}</p>
        </article>;
      })}
    </div>
  </>;
}
