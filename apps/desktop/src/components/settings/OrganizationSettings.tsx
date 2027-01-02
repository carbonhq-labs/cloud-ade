import { translate, useTranslate } from "@/lib/i18n";
import Members from "./Members";
import { useRef, useState, type ReactNode } from "react";
import { Check, Copy, RefreshCw, SquarePen, X } from "lucide-react";
import UsageSettings from "./usage/UsageSettings";
import WorkspaceSetup from "@/components/cloud/WorkspaceSetup";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { saveSetting } from "@/components/cloud/PrivateWorkflow";
import {
  hasHostedDelivery, hasPrivateWorkflows, loadOverview, request, selectWorkspace, useCloudAccount,
  type Overview, type Workspace,
} from "@/lib/workspaceCloud";
import { CancelOrConfirm } from "./InRowConfirm";
import BillingSettings from "./BillingSettings";
import Activity from "./activity/Activity";
import IdentitySettings from "./IdentitySettings";
import { initials, rasterLogo } from "./organizationLogo";
import SettingRow from "./SettingRow";
import { Workflow } from "./CloudPreferences";
import { defaultSize, sizeAllowed } from "@/lib/taskOptions";

type Section = "workspace" | "workspaceIdentity" | "workspaceIssues" | "workspaceMembers" | "workspaceBilling"
  | "workspaceUsage" | "workspaceActivity" | "workspaceDocks" | "workspaceCloud";
type Props = { overview: Overview; w: Workspace };
type Run = (action: () => Promise<void>) => void;
const row = "flex flex-wrap items-center justify-between gap-3";
const muted = "text-muted-foreground";

function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return <section className="settings-section" data-setting={title}>
    <header><h2>{translate(title)}</h2>{note && <p className={muted}>{note}</p>}</header>
    <div className="settings-card settings-rows">{children}</div>
  </section>;
}

export default function OrganizationSettings({ section }: { section: Section }) {
  const { w, overview } = useCloudAccount(true);
  if (section === "workspaceUsage") return <UsageSettings w={w} overview={overview} />;
  if (!overview?.hosted && !overview?.sandbox) return null;
  if (!w) return <WorkspaceSetup key={overview.user.id} />;
  if (section === "workspaceMembers") return <Members key={JSON.stringify([overview.user.id, w.id, w.plan])} w={w} overview={overview} />;
  return <Page key={JSON.stringify([overview.user.id, w.id, w.plan, section])} w={w} overview={overview} section={section} />;
}

function Page({ section, w, overview }: Props & { section: Section }) {
  const tr = useTranslate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run: Run = async action => {
    setError("");
    setBusy(true);
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : tr("Couldn’t update workspace.")); }
    finally { setBusy(false); }
  };
  const shared = hasHostedDelivery(overview) && !w.owner && !w.plan;
  const plan = overview.plans.find(p => p.id === w.plan);
  if (section === "workspaceBilling" && plan) {
    return <BillingSettings w={w} overview={overview} plan={plan} />;
  }
  if (section === "workspaceActivity") return w.plan ? <Activity w={w} overview={overview} /> : null;
  const role = w.owner ? "Owner" : w.admin ? "Admin" : shared ? "Shared tasks only" : "Member";
  const identity = section === "workspaceIdentity";
  return <fieldset disabled={busy} className="settings-stack min-w-0 text-ui wrap-anywhere">
    {(!["workspace", "workspaceIdentity", "workspaceCloud"].includes(section) || overview.workspaces.length > 1) && <div className="flex flex-wrap items-center gap-2 px-4">
      {overview.workspaces.length > 1 ?
        <SelectField label={tr("Workspace")} value={w.id} className="max-w-60" size="sm" onChange={selectWorkspace}
          options={overview.workspaces.map(item => ({ value: item.id, label: item.name }))} /> :
        <span className="font-medium">{w.name}</span>}
      <span className="mr-auto text-muted-foreground">{role}</span>
      <Button variant="ghost" size="icon-xs" aria-label={tr("Refresh workspace")} onClick={() => run(async () => { await loadOverview(); })}>
        <RefreshCw className={busy ? "animate-spin" : ""} />
      </Button>
    </div>}
    {error && <p role="alert" className="px-4 text-destructive">{error}</p>}
    {section === "workspace" && <General w={w} overview={overview} run={run} />}
    {section === "workspaceCloud" && w.plan && <CloudDefaults w={w} overview={overview} run={run} />}
    {identity && <IdentitySettings w={w} overview={overview}>
      {w.owner && hasHostedDelivery(overview) && <Grants w={w} run={run} />}
    </IdentitySettings>}
    {section === "workspaceIssues" && (w.owner && w.workflow && overview.issues && hasPrivateWorkflows(overview)
      ? <Workflow key={JSON.stringify(w.workflow)} w={w} change={(_, data) => run(async () => {
        await saveSetting(w.id, "workflow", data);
        await loadOverview();
      })} /> : <Issues w={w} />)}
    {section === "workspaceBilling" && <InactiveBilling w={w} overview={overview} />}
    {section === "workspaceDocks" && <Group title="Docks">
      <div className={row}>
        <div className="flex-1 basis-60"><p>{tr("Private hosts")}</p><p className={muted}>{tr("This beta runs Cloud tasks on managed machines. You can’t attach your own host to this workspace.")}</p></div>
        <Button size="sm" variant="outline" disabled>{tr("Add dock")}</Button>
      </div>
    </Group>}
  </fieldset>;
}

const DEFAULT_PREFIX = "ISS";

async function saveOrganization(overview: Overview, w: Workspace, data: object) {
  if (overview.hosted) await saveSetting(w.id, "organization", data);
  else await request("organization", { workspace: w.id, ...data });
  await loadOverview();
}

function CloudDefaults({ w, overview, run }: Props & { run: Run }) {
  const tr = useTranslate();
  const writable = (!overview.hosted || hasPrivateWorkflows(overview)) && w.machineSize !== undefined;
  const owner = w.owner && writable;
  // Hosted Cloud offers no size at all while it is off, which says nothing about what the plan has.
  const planned = overview.sizes.filter(s => sizeAllowed(w, { ...s, available: true }));
  const offered = planned.filter(s => sizeAllowed(w, s));
  const specs = (s: typeof planned[number]) => `${s.cpu} CPU / ${s.ram} GB`;
  const saved = planned.find(s => s.id === w.machineSize) ?? planned[0];
  const starting = defaultSize(offered, w);
  const description = !writable ? tr("This Cloud service can’t save a default size yet.")
    : starting && starting !== saved ? tr("{{0}} is unavailable right now, so new Cloud threads start on {{1}}.", specs(saved), specs(starting))
    : owner ? tr("New Cloud threads and Atoms start on this size, unless you pick another.")
    : tr("New Cloud threads and Atoms start on this size. Only the owner can change it.");
  return <section className="settings-section" data-setting="Machines">
    <h2>{tr("Machines")}</h2>
    <div className="settings-card settings-rows">
      <SettingRow id="default-machine-size" asGroup label="Default machine size" description={description}>
        <SelectField label={tr("Default machine size")} roundedMenu size="sm" className="w-45" value={saved?.id ?? null} disabled={!owner}
          onChange={machineSize => run(() => saveOrganization(overview, w, { machineSize }))}
          options={planned.map(s => ({ value: s.id, label: specs(s), ...(!!offered.length && !offered.includes(s) && s !== saved &&
            { disabled: true, description: tr("Unavailable") }) }))} />
      </SettingRow>
    </div>
  </section>;
}

function General({ w, overview, run }: Props & { run: Run }) {
  const tr = useTranslate();
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState<string>();
  const logoInput = useRef<HTMLInputElement>(null);
  const writable = !overview.hosted || hasPrivateWorkflows(overview);
  const owner = w.owner && writable;
  const locked = !writable ? "This Cloud service can’t save organization settings yet." : "Only the owner can change this.";
  const save = (data: object) => run(() => saveOrganization(overview, w, data));
  const commit = (current: string, next: string, data: object) => { if (next !== current) save(data); };
  const prefix = w.workflow?.prefix === DEFAULT_PREFIX ? "" : w.workflow?.prefix ?? "";
  const everyone = "Everyone at " + w.name;
  const privateWork = w.privateWork !== false;
  return <>
    <div className="settings-card settings-rows">
      <SettingRow id="organization-logo" label="Logo" description={owner ? tr("Set the image used for this organization") : locked}>
        <span className="grid size-9 place-items-center overflow-hidden rounded-md bg-foreground/10 text-xs font-semibold">
          {w.logo ? <img src={w.logo} alt="" className="size-full object-cover" /> : initials(w.name)}
        </span>
        {owner && <>
          <input ref={logoInput} id="organization-logo" type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
            onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) run(async () => saveOrganization(overview, w, { logo: await rasterLogo(file) }));
            }} />
          <Tooltip><TooltipTrigger asChild>
            <Button variant="ghost" size="icon-xs" aria-label={tr("Change logo")} onClick={() => logoInput.current?.click()}><SquarePen /></Button>
          </TooltipTrigger><TooltipContent>{tr("Change logo")}</TooltipContent></Tooltip>
          {w.logo && <Tooltip><TooltipTrigger asChild>
            <Button variant="ghost" size="icon-xs" aria-label={tr("Remove logo")} onClick={() => save({ logo: null })}><X /></Button>
          </TooltipTrigger><TooltipContent>{tr("Remove logo")}</TooltipContent></Tooltip>}
        </>}
      </SettingRow>
      <SettingRow id="organization-name" label="Name" description={owner ? tr("Shown on threads, invitations, and integrations") : locked}>
        <Input key={w.name} id="organization-name" className="w-70" required maxLength={80} defaultValue={w.name} readOnly={!owner}
          onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}
          onBlur={event => {
            const name = event.currentTarget.value.trim();
            if (!name) event.currentTarget.value = w.name;
            else commit(w.name, name, { name });
          }} />
      </SettingRow>
      <SettingRow id="organization-id" label="Organization ID" description={tr("For support and API requests")}>
        <div className="relative w-70">
          <Input id="organization-id" readOnly value={w.id} className="truncate pr-8" onFocus={event => event.currentTarget.select()} />
          <Tooltip><TooltipTrigger asChild>
            <Button variant="ghost" size="icon-xs" className="absolute top-1/2 right-1 -translate-y-1/2"
              aria-label={copied ? tr("Copied") : tr("Copy organization ID")} onClick={async () => {
                await navigator.clipboard.writeText(w.id);
                setCopied(true);
                setTimeout(() => setCopied(false), 1800);
              }}>{copied ? <Check /> : <Copy />}</Button>
          </TooltipTrigger><TooltipContent>{copied ? tr("Copied") : tr("Copy organization ID")}</TooltipContent></Tooltip>
        </div>
      </SettingRow>
      {w.workflow && <SettingRow id="issue-prefix" label="Issue prefix"
        description={owner ? tr("Up to 8 letters before each issue number, blank for the default") : locked}>
        <Input key={prefix} id="issue-prefix" className="w-35 uppercase" maxLength={8} placeholder={DEFAULT_PREFIX}
          defaultValue={prefix} readOnly={!owner}
          onInput={event => { event.currentTarget.value = event.currentTarget.value.replace(/[^a-z]/gi, "").toUpperCase(); }}
          onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}
          onBlur={event => commit(prefix, event.currentTarget.value, { prefix: event.currentTarget.value })} />
      </SettingRow>}
    </div>
    {w.plan && <section className="settings-section" data-setting="Sharing">
      <h2>{tr("Sharing")}</h2>
      <div className="settings-card settings-rows">
        <SettingRow id="my-sharing" asGroup label="My default for new threads and Atoms"
          description={!overview.hosted || w.owner ? tr("Preselected when you start a thread or Atom") : locked}>
          <SelectField label={tr("My default for new threads and Atoms")} roundedMenu size="sm" className="w-70" value={w.mySharing}
            disabled={!writable || (!!overview.hosted && !w.owner)} onChange={mySharing => save({ mySharing })}
            options={[{ value: "inherit", label: tr("Organization default") }, { value: "workspace", label: everyone },
              { value: "private", label: tr("Only specific people") }]} />
        </SettingRow>
        <SettingRow id="default-sharing" asGroup label="New work starts as"
          description={owner ? tr("Preselected for everyone who has not picked their own default") : locked}>
          <SelectField label={tr("New work starts as")} roundedMenu size="sm" className="w-70" value={w.defaultSharing} disabled={!owner}
            onChange={sharing => save({ sharing })}
            options={[{ value: "workspace", label: everyone }, { value: "private", label: tr("Only specific people") }]} />
        </SettingRow>
        <SettingRow id="private-work" label="Private work"
          description={owner ? tr("Threads, Atoms, and projects only the people named can see") : locked}>
          <Switch id="private-work" checked={privateWork} disabled={!owner} onCheckedChange={value => save({ privateWork: value })} />
        </SettingRow>
      </div>
    </section>}
    {w.owner && <section className="settings-section" data-setting="Danger zone">
      <h2>{tr("Danger zone")}</h2>
      <div className="settings-card settings-rows">
        <SettingRow id="delete-organization" label="Delete organization" description={overview.hosted
          ? tr("Carbon removes hosted organizations on request, after billing and machines are settled. Contact support to delete this one.")
          : tr("Permanently delete this organization and revoke all member access")}>
          {confirm === undefined && <Button id="delete-organization" variant="ghost" size="sm" className="text-destructive"
            disabled={!!overview.hosted} onClick={() => setConfirm("")}>{tr("Delete organization")}</Button>}
        </SettingRow>
        {confirm !== undefined && <form className="grid gap-3" onSubmit={event => {
          event.preventDefault();
          if (confirm === w.name) run(async () => {
            await request("deleteWorkspace", { workspace: w.id, confirm });
            await loadOverview();
          });
        }}>
          <label htmlFor="confirm-organization">{tr("Cancel the subscription and stop every machine first. Type")} <strong className="select-all">{w.name}</strong> {tr("to confirm.")}</label>
          <Input required autoFocus id="confirm-organization" value={confirm} onChange={e => setConfirm(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" type="button" size="sm" onClick={() => setConfirm(undefined)}>{tr("Cancel")}</Button>
            <Button variant="destructive" size="sm" disabled={confirm !== w.name}>{tr("Delete organization")}</Button>
          </div>
        </form>}
      </div>
    </section>}
    {!w.owner && overview.hosted?.enrollment && !overview.workspaces.some(item => item.owner) && <WorkspaceSetup />}
  </>;
}

function Grants({ w, run }: { w: Workspace; run: Run }) {
  const tr = useTranslate();
  const [confirm, setConfirm] = useState("");
  const grants = w.plan ? w.machines.flatMap(m => m.handoff?.email ?
    [{ id: m.id, grant: m.handoff.grant, email: m.handoff.email, name: m.name }] : []) :
    (w.handoffs ?? []).map(item => ({ ...item, name: item.id }));
  return <Group title="Shared tasks" note={w.plan ? tr("Revoking access removes only the selected task from a teammate’s account.") :
    tr("Access is suspended and may return on renewal unless you revoke it.")}>
    {!grants.length && <p className={muted}>{tr("No shared tasks.")}</p>}
    {grants.map(({ id, grant, email, name }) => <div className={row} key={grant}>
      <div><p>{name}</p><p className={muted}>{email}</p></div>
      {confirm !== grant ? <Button size="sm" variant="outline" onClick={() => setConfirm(grant)}>{tr("Revoke")}</Button> :
        <CancelOrConfirm autoFocus verb="Revoke access" onCancel={() => setConfirm("")} onConfirm={() => run(async () => {
          setConfirm("");
          try { await request("team/revoke", { workspace: w.id, id, grant }); }
          finally { await loadOverview(); }
        })} />}
    </div>)}
  </Group>;
}

function Issues({ w }: { w: Workspace }) {
  const tr = useTranslate();
  const flow = w.workflow;
  if (!flow) return <Group title="Issue states"><p className={muted}>{tr("No issue workflow is available for this workspace.")}</p></Group>;
  return <>
    <Group title="Issue states" note={tr("This workflow is read-only. GitHub and Linear keep their own states.")}>
      <div className={row} data-setting="Issue prefix">
        <span>{tr("Issue prefix")}</span><code className="mr-auto">{flow.prefix}</code>
        <Button size="sm" variant="outline" disabled>{tr("Edit workflow")}</Button>
      </div>
      {flow.states.map((state, index) => <div className={row} key={state}>{state}{!index && <span className={muted}>{tr("Initial state")}</span>}</div>)}
    </Group>
    <Group title="Labels"><div className="flex flex-wrap gap-2">
      {flow.labels.map(label => <span className="rounded-md bg-foreground/5 px-2 py-1" key={label}>{label}</span>)}
      {!flow.labels.length && <span className={muted}>{tr("No labels yet.")}</span>}
    </div></Group>
  </>;
}

function InactiveBilling({ w, overview }: Props) {
  const tr = useTranslate();
  if (overview.sandbox || (overview.hosted?.checkout && w.owner)) return <div data-setting="Plan"><WorkspaceSetup /></div>;
  return <Group title="Plan">
    <div>
      <h3>{tr("No verified plan")}</h3>
      <p className={muted}>{w.owner ? tr("Billing is unavailable for this workspace.") : tr("The workspace owner manages billing.")}</p>
    </div>
  </Group>;
}
