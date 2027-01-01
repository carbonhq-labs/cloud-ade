import { translate, useTranslate } from "@/lib/i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Info, Plus, Search, X } from "lucide-react";
import GitHubIcon from "@/components/GitHubIcon";
import { readWorkflow } from "@/components/cloud/PrivateWorkflow";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { openCloudSettings, request, selectWorkspace, type Overview, type Project, type Workspace } from "@/lib/workspaceCloud";
import { ReviewForm, modes, type ApproveRules, type Settings } from "./Reviews";

type Mode = Settings["mode"];
type Options = { status?: boolean; forks?: boolean; mode?: Mode; approve?: ApproveRules };
type Row = { settings?: Settings; error?: string; saving?: boolean };
type Sheet = { id: string; mode?: Mode; approve?: boolean };

const thresholds = [
  { value: "low", get label() { return translate("Low and above"); }, get description() { return translate("Any Low, Medium, or High finding blocks approval"); } },
  { value: "medium", get label() { return translate("Medium and above"); }, get description() { return translate("Medium or High findings block approval"); } },
  { value: "high", get label() { return translate("High"); }, get description() { return translate("Only High findings block approval"); } },
] as const;
const defaultRules: ApproveRules = { enabled: false, threshold: "low", exclude: [] };
const readOnly = "Hosted reviews have read-only GitHub access.";

/** One call to the review settings endpoint, through the private worker on hosted accounts. */
function reviewCall(w: Workspace, overview: Overview, data: object, live = () => true) {
  return overview.hosted ? readWorkflow<Settings>(w.id, "reviewSettings", data, live)
    : request<Settings>("reviewSettings", { workspace: w.id, ...data });
}

/** The Review › Repositories page: every owned repository in one table, a sheet per repository and a personal switch. */
export default function ReviewRepositories({ w, overview }: { w: Workspace; overview: Overview }) {
  const tr = useTranslate();
  const hosted = !!overview.hosted;
  const projects = w.projects.filter(p => p.creator === overview.user.id && p.repo && !p.archived && (!hosted || p.audience === "private"));
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"enabled" | "all">("enabled");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [notice, setNotice] = useState("");
  const [own, setOwn] = useState<{ own: boolean; login?: string | null; saving?: boolean }>();
  const ids = projects.map(p => p.id).join();

  const merge = (id: string, row: Row) => setRows(current => ({ ...current, [id]: { ...current[id], ...row } }));
  const learn = (id: string, settings: Settings) => {
    merge(id, { settings, error: undefined });
    if (settings.own !== undefined) setOwn(current => current?.saving ? current : { own: !!settings.own, login: settings.login });
  };
  // The form's read can land after a table edit; the table owns these three, so a late read keeps them.
  const learnForm = (id: string, settings: Settings) => setRows(current => {
    const prior = current[id]?.settings;
    const next = prior ? { ...settings, status: prior.status, forks: prior.forks, approve: prior.approve } : settings;
    return { ...current, [id]: { ...current[id], settings: next, error: undefined } };
  });
  const scrolled = useRef("");

  useEffect(() => {
    if (ids) return;
    let live = true;
    reviewCall(w, overview, {}, () => live)
      .then(result => { if (live) setOwn({ own: !!result.own, login: result.login }); })
      .catch(() => { if (live) setOwn({ own: false }); });
    return () => { live = false; };
  }, [w.id, ids]);

  useEffect(() => {
    let live = true;
    const queue = ids ? ids.split(",") : [];
    // A few at a time: on hosted accounts each read is a private worker job.
    const next = async (): Promise<void> => {
      const id = queue.shift();
      if (!id || !live) return;
      await reviewCall(w, overview, { project: id }, () => live)
        .then(settings => { if (live) learn(id, settings); })
        .catch(e => { if (live) merge(id, { error: String(e?.message ?? e) }); });
      return next();
    };
    void Promise.all([next(), next(), next()]);
    return () => { live = false; };
  }, [w.id, ids]);

  async function save(id: string, data: object) {
    merge(id, { saving: true });
    try {
      learn(id, await reviewCall(w, overview, { project: id, ...data }));
      return true;
    } catch (e) {
      setNotice(String((e as Error)?.message ?? e));
      return false;
    } finally { merge(id, { saving: false }); }
  }
  const options = (id: string, value: Options) => save(id, { options: value });
  function pickMode(p: Project, mode: Mode) {
    const settings = rows[p.id]?.settings;
    if (mode === (settings?.mode ?? "off") && !(mode === "off" && paused(p))) return;
    if (mode === "off") return void save(p.id, { enabled: false });
    // Turning on spends minutes and a model key, so it waits for consent in the sheet.
    if (!settings?.enabled) return setSheet({ id: p.id, mode });
    void options(p.id, { mode });
  }
  async function setPersonal(value: boolean) {
    setOwn(current => ({ ...current, own: value, saving: true }));
    try {
      const result = await (hosted ? readWorkflow<{ own: boolean; login: string | null }>(w.id, "reviewSettings", { own: value }, () => true)
        : request<{ own: boolean; login: string | null }>("reviewSettings", { workspace: w.id, own: value }));
      setOwn({ own: result.own, login: result.login });
    } catch (e) {
      setOwn(current => ({ ...current, own: !value, saving: false }));
      setNotice(String((e as Error)?.message ?? e));
    }
  }

  const enabled = (p: Project) => !!rows[p.id]?.settings?.enabled;
  // A paused repository reads as off but is still on underneath; Off is what clears it.
  const paused = (p: Project) => { const s = rows[p.id]?.settings; return !!s && !s.enabled && !!s.error; };
  const needle = query.trim().toLowerCase();
  const visible = projects.filter(p => (filter === "all" || enabled(p) || p.id === sheet?.id) && p.repo.toLowerCase().includes(needle));
  const selected = visible.filter(p => picked.has(p.id));
  const loading = projects.some(p => !rows[p.id]);
  const off = projects.filter(p => rows[p.id]?.settings && !enabled(p));
  const toggle = (id: string, on: boolean) => setPicked(current => {
    const next = new Set(current);
    if (on) next.add(id); else next.delete(id);
    return next;
  });

  async function bulk(change: (p: Project) => object | null, done: (skipped: number) => string) {
    let skipped = 0;
    setNotice("");
    await Promise.all(selected.map(p => {
      const data = change(p);
      if (!data) { skipped++; return null; }
      return save(p.id, data);
    }));
    const message = done(skipped);
    if (message) setNotice(message);
  }
  const bulkMode = (mode: Mode) => bulk(p => mode === "off" ? enabled(p) || paused(p) ? { enabled: false } : null : enabled(p) ? { options: { mode } } : null,
    skipped => skipped && mode !== "off" ? `${skipped} ${skipped === 1 ? "repository is" : "repositories are"} off. Open each to turn reviews on.` : "");

  const index = sheet ? visible.findIndex(p => p.id === sheet.id) : -1;
  const open = sheet && projects.find(p => p.id === sheet.id);

  return <>
    {overview.workspaces.length > 1 && <section className="settings-section text-ui">
      <div className="settings-card settings-rows"><div className="flex items-center justify-between gap-2">
        {tr("Workspace")}
        <SelectField label={tr("Workspace")} value={w.id} options={overview.workspaces.map(item => ({ value: item.id, label: item.name }))}
          roundedMenu size="sm" onChange={selectWorkspace} />
      </div></div>
    </section>}
    <section className="settings-section review-repos text-ui" data-setting="Repositories">
      <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div>
          <h2>{tr("Repository settings")}</h2>
          <p className="mt-1 text-muted-foreground">{w.name} {tr("pays for the automatic reviews it enables")}</p>
        </div>
        <AddRepository off={off} none={!projects.length} add={p => { setFilter("all"); setSheet({ id: p.id, mode: "always" }); }} />
      </header>
      <div className="flex gap-2 px-(--settings-inset)">
        <label className="integration-search flex-1">
          <Search className="size-3.5 shrink-0" />
          <input aria-label={tr("Search repositories")} placeholder={tr("Search repositories")} value={query} onChange={e => setQuery(e.target.value)} />
        </label>
        <SelectField label={tr("Show")} size="sm" className="h-8" value={filter} onChange={setFilter}
          options={[{ value: "enabled", label: tr("Enabled repositories") }, { value: "all", label: tr("All repositories") }]} />
      </div>
      {!visible.length ? <p role="status" className="review-empty">
        {loading ? tr("Loading repositories…") : !projects.length ? tr("Reviews need a GitHub project you own. Add one to start.") :
          needle ? tr("No matching repositories.") : tr("No repositories are reviewed yet; add one to start.")}
      </p> : <div className="settings-card review-table" role="table" aria-label={tr("Repositories")}>
        <div role="row" className="review-grid review-head">
          <span role="columnheader"><input type="checkbox" aria-label={tr("Select all repositories")}
            checked={selected.length === visible.length} onChange={e => setPicked(e.target.checked ? new Set(visible.map(p => p.id)) : new Set())} /></span>
          <span role="columnheader">{tr("Repository")}</span>
          <span role="columnheader" className="review-billing">{tr("Billing")}</span>
          <span role="columnheader" className="flex items-center gap-1">{tr("GitHub status")}
            <Tooltip><TooltipTrigger asChild><Info aria-label={tr("About GitHub status")} tabIndex={0} className="size-3.5" /></TooltipTrigger>
              <TooltipContent className="max-w-64">{tr("Posts a Carbon review check on each reviewed commit: pending while it runs, failing when a finding meets the repository’s threshold.")}</TooltipContent></Tooltip>
          </span>
          <span role="columnheader">{tr("Fork PRs")}</span>
          <span role="columnheader">{tr("Auto review")}</span>
          <span role="columnheader">{tr("Auto-approve")}</span>
        </div>
        {visible.map(p => {
          const row = rows[p.id];
          const s = row?.settings;
          const busy = !s || !!row.saving;
          return <div role="row" key={p.id} className="review-grid review-row" aria-selected={picked.has(p.id)}>
            <span role="cell"><input type="checkbox" aria-label={tr("Select {{0}}", p.repo)} checked={picked.has(p.id)} onChange={e => toggle(p.id, e.target.checked)} /></span>
            <span role="cell" className="min-w-0">
              <button type="button" className="review-name" onClick={() => setSheet({ id: p.id })}>
                <GitHubIcon className="shrink-0 text-muted-foreground" /><span className="truncate">{p.repo}</span>
              </button>
              {(row?.error || s?.error) && <span className="block truncate ps-6 text-xs text-destructive" title={row?.error ?? s?.error}>{row?.error ?? s?.error}</span>}
            </span>
            <span role="cell" className="review-billing truncate text-muted-foreground">{w.name}</span>
            <span role="cell"><Unavailable reason={hosted ? readOnly : undefined}>
              <Switch aria-label={tr("GitHub status for {{0}}", p.repo)} disabled={busy || hosted} checked={!!s?.status}
                onCheckedChange={status => void options(p.id, { status })} />
            </Unavailable></span>
            <span role="cell"><Switch aria-label={tr("Fork PRs for {{0}}", p.repo)} disabled={busy} checked={s?.forks !== false}
              onCheckedChange={forks => void options(p.id, { forks })} /></span>
            <span role="cell"><SelectField label={tr("Auto review for {{0}}", p.repo)} size="sm" variant="ghost" disabled={busy}
              value={s?.mode ?? "off"} options={modes} onChange={mode => pickMode(p, mode)} /></span>
            <span role="cell"><Unavailable reason={hosted ? readOnly : undefined}>
              <Button type="button" size="sm" variant="ghost" disabled={busy || hosted} aria-label={tr("Auto-approve for {{0}}", p.repo)}
                onClick={() => setSheet({ id: p.id, approve: true })}>
                {s?.approve?.enabled ? tr("On") : tr("Off")}<ChevronRight className="size-3.5 text-muted-foreground" />
              </Button>
            </Unavailable></span>
          </div>;
        })}
      </div>}
      {notice && <p role="alert" className="flex items-start gap-2 px-(--settings-inset) text-destructive">
        <span className="min-w-0 flex-1 wrap-anywhere">{notice}</span>
        <button type="button" aria-label={tr("Dismiss")} onClick={() => setNotice("")}><X className="size-3.5" /></button>
      </p>}
    </section>
    <section className="settings-section text-ui" data-setting="Your pull requests">
      <header>
        <h2>{tr("Your pull requests")}</h2>
        <p className="mt-1 text-muted-foreground">{tr("A personal switch; each repository’s filters still apply")}</p>
      </header>
      <div className="settings-card settings-rows"><div className="flex items-center justify-between gap-4">
        <label htmlFor="review-own" className="min-w-0">
          {tr("Automatic reviews on your pull requests")}
          <span className="block text-muted-foreground">{own?.own
            ? tr("Reviews run on pull requests {{0}} {{1}} when the repository and filters allow", own.login ?? "you", own.login ? "authors" : "author")
            : tr("Reviews skip pull requests {{0}} {{1}}", own?.login ?? "you", own?.login ? "authors" : "author")}</span>
        </label>
        <Switch id="review-own" checked={!!own?.own} disabled={!own || own.saving} onCheckedChange={v => void setPersonal(v)} />
      </div></div>
    </section>
    {selected.length > 0 && <div role="toolbar" aria-label={tr("Selected repositories")} className="review-bulk">
      <span className="px-2 font-medium">{selected.length} {tr("selected")}</span>
      <BulkMenu label={tr("Auto review")} items={modes.map(m => ({ label: m.label, run: () => bulkMode(m.value) }))} />
      {!hosted && <BulkMenu label={tr("Status check")} items={[true, false].map(status => ({ label: status ? tr("On") : tr("Off"),
        run: () => bulk(() => ({ options: { status } }), () => "") }))} />}
      <BulkMenu label={tr("Fork PRs")} items={[true, false].map(forks => ({ label: forks ? tr("Review") : tr("Skip"),
        run: () => bulk(() => ({ options: { forks } }), () => "") }))} />
      <Button type="button" size="icon-sm" variant="ghost" aria-label={tr("Clear selection")} onClick={() => setPicked(new Set())}><X /></Button>
    </div>}
    <DialogPrimitive.Root open={!!open} onOpenChange={value => { if (!value) { setSheet(null); scrolled.current = ""; } }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
        {open && <DialogPrimitive.Content className="review-sheet" aria-describedby={undefined}>
          <header className="flex items-start gap-3 px-5 pt-5 pb-3">
            <GitHubIcon className="mt-1 size-4.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <DialogPrimitive.Title className="truncate text-sm font-medium">{open.repo}</DialogPrimitive.Title>
              <p className="text-ui text-muted-foreground">{tr("Review settings and auto-approve rules")}</p>
            </div>
            <DialogPrimitive.Close className="text-muted-foreground hover:text-foreground" aria-label={tr("Close")}><X className="size-4" /></DialogPrimitive.Close>
          </header>
          <div className="review-sheet-body settings-section text-ui">
            {!hosted && <ApproveSection key={open.id} repo={open.repo} focus={!!sheet?.approve} settings={rows[open.id]?.settings}
              saving={!!rows[open.id]?.saving} save={approve => options(open.id, { approve })} />}
            <h2 className="mt-2" ref={node => {
              const key = sheet?.mode ? `${sheet.id}:${sheet.mode}` : "";
              if (node && key && scrolled.current !== key) { scrolled.current = key; node.scrollIntoView({ block: "start" }); }
            }}>{tr("Automatic review")}</h2>
            <ReviewForm key={open.id} w={w} overview={overview} project={open} initialMode={sheet?.mode}
              onSettings={settings => learnForm(open.id, settings)} />
          </div>
          <footer className="flex items-center gap-1 border-t border-(--hairline) px-4 py-3 text-ui">
            <Button type="button" size="icon-sm" variant="ghost" aria-label={tr("Previous repository")} disabled={index <= 0}
              onClick={() => setSheet({ id: visible[index - 1].id })}><ChevronLeft /></Button>
            <span className="tabular-nums text-muted-foreground">{index + 1} / {visible.length}</span>
            <Button type="button" size="icon-sm" variant="ghost" aria-label={tr("Next repository")} disabled={index < 0 || index >= visible.length - 1}
              onClick={() => setSheet({ id: visible[index + 1].id })}><ChevronRight /></Button>
            <DialogPrimitive.Close asChild><Button type="button" size="sm" variant="outline" className="ms-auto">{tr("Done")}</Button></DialogPrimitive.Close>
          </footer>
        </DialogPrimitive.Content>}
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  </>;
}

/** Keeps a disabled control's reason reachable: a disabled button fires no pointer events, so the tooltip hangs off a wrapper. */
function Unavailable({ reason, children }: { reason?: string; children: ReactNode }) {
  if (!reason) return children;
  return <Tooltip><TooltipTrigger asChild><span tabIndex={0} className="inline-flex">{children}</span></TooltipTrigger>
    <TooltipContent>{reason}</TooltipContent></Tooltip>;
}

function AddRepository({ off, none, add }: { off: Project[]; none: boolean; add: (p: Project) => void }) {
  const tr = useTranslate();
  const addProject = () => openCloudSettings.emit("workspaceProjects");
  if (none || !off.length) return <Button type="button" size="sm" variant="ghost" onClick={addProject}><Plus />{tr("Add repository")}</Button>;
  return <DropdownMenu>
    <DropdownMenuTrigger asChild><Button type="button" size="sm" variant="ghost"><Plus />{tr("Add repository")}</Button></DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="max-h-72 min-w-56">
      {off.map(p => <DropdownMenuItem key={p.id} onSelect={() => add(p)}><GitHubIcon className="text-muted-foreground" />{p.repo}</DropdownMenuItem>)}
      <DropdownMenuItem onSelect={addProject}><Plus />{tr("Add a GitHub project…")}</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}

function BulkMenu({ label, items }: { label: string; items: { label: string; run: () => void }[] }) {
  return <DropdownMenu>
    <DropdownMenuTrigger asChild><Button type="button" size="sm" variant="ghost">{label}<ChevronDown className="text-muted-foreground" /></Button></DropdownMenuTrigger>
    <DropdownMenuContent side="top" align="center">
      {items.map(item => <DropdownMenuItem key={item.label} onSelect={item.run}>{item.label}</DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>;
}

function ApproveSection({ repo, focus, settings, saving, save }: {
  repo: string; focus: boolean; settings?: Settings; saving: boolean; save: (rules: ApproveRules) => Promise<boolean>;
}) {
  const tr = useTranslate();
  const rules = settings?.approve ?? defaultRules;
  const [path, setPath] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (focus) ref.current?.scrollIntoView({ block: "start" }); }, [focus]);
  const change = (patch: Partial<ApproveRules>) => save({ ...rules, ...patch });
  const disabled = !settings || saving;
  async function addPath() {
    const value = path.trim();
    if (!value || rules.exclude.includes(value)) return setPath("");
    if (await change({ exclude: [...rules.exclude, value] })) setPath("");
  }
  return <div ref={ref} className="grid gap-4" data-setting="Auto-approve">
    <div className="settings-card settings-rows"><div className="flex items-center justify-between gap-4">
      <label htmlFor="review-approve" className="min-w-0">
        {tr("Approve clean pull requests")}
        <span className="block text-muted-foreground">{tr("Submits a GitHub approval when a review finishes with no blocking findings. Approves only in Every push mode, so a later push is reviewed too.")}</span>
      </label>
      <Switch id="review-approve" disabled={disabled} checked={rules.enabled} onCheckedChange={enabled => void change({ enabled })} />
    </div></div>
    <div className="grid gap-2">
      <header className="px-(--settings-inset)">
        <h2 id="review-block">{tr("Block approval for")}</h2>
        <p className="text-muted-foreground">{tr("Lowest finding severity that requires human approval")}</p>
      </header>
      <div role="radiogroup" aria-labelledby="review-block" className="settings-card settings-list">
        {thresholds.map(t => <button key={t.value} type="button" role="radio" aria-checked={rules.threshold === t.value} aria-disabled={disabled}
          tabIndex={rules.threshold === t.value ? 0 : -1} className="review-choice"
          onKeyDown={e => {
            const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
            if (!step) return;
            e.preventDefault();
            if (disabled) return;
            const next = thresholds[(thresholds.findIndex(x => x.value === rules.threshold) + step + thresholds.length) % thresholds.length];
            void change({ threshold: next.value });
            (e.currentTarget.parentElement?.querySelector(`[data-value="${next.value}"]`) as HTMLElement | null)?.focus();
          }}
          data-value={t.value} onClick={() => { if (!disabled && rules.threshold !== t.value) void change({ threshold: t.value }); }}>
          <span className="min-w-0 flex-1">{t.label}<span className="block text-muted-foreground">{t.description}</span></span>
          {rules.threshold === t.value && <Check className="size-4" />}
        </button>)}
      </div>
    </div>
    <div className="grid gap-2">
      <header className="px-(--settings-inset)">
        <h2>{tr("Exclude paths")} <span className="font-normal text-muted-foreground">{tr("Optional")}</span></h2>
        <p className="text-muted-foreground">{tr("Matching files in")} {repo} {tr("are reviewed normally, never auto-approved. Patterns follow .gitignore rules.")}</p>
      </header>
      <div className="settings-card grid gap-2 p-(--settings-inset)">
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void addPath(); }}>
          <Input aria-label={tr("Path to exclude")} placeholder={tr("migrations/**")} className="font-mono" maxLength={200} value={path}
            disabled={disabled} onChange={e => setPath(e.target.value)} />
          <Button type="submit" size="sm" variant="outline" disabled={disabled || !path.trim()}><Plus />{tr("Add")}</Button>
        </form>
        {rules.exclude.length ? <ul className="flex flex-wrap gap-1.5">
          {rules.exclude.map(glob => <li key={glob} className="review-path">
            <code>{glob}</code>
            <button type="button" aria-label={tr("Remove {{0}}", glob)} disabled={disabled}
              onClick={() => void change({ exclude: rules.exclude.filter(x => x !== glob) })}><X className="size-3" /></button>
          </li>)}
        </ul> : <p className="text-muted-foreground">{tr("No excluded paths for")} {repo}</p>}
      </div>
      <p className="px-(--settings-inset) text-muted-foreground">{tr("CODEOWNERS, anything under .github, CI and infra files, dependency manifests, and lockfiles always need human approval. Reviews never approve the owner’s own pull requests.")}</p>
    </div>
  </div>;
}
