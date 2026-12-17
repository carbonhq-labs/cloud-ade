import { useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Check, Copy, RefreshCw, SquarePen, X } from "lucide-react";
import { ManageLogins } from "@/components/cloud/HostedLogins";
import MachineMinutes from "@/components/cloud/MachineMinutes";
import WorkspaceSetup from "@/components/cloud/WorkspaceSetup";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { readWorkflow } from "@/components/cloud/PrivateWorkflow";
import {
  external, hasHostedDelivery, hasPrivateWorkflows, hostedHandoff, loadOverview, request, selectWorkspace, useCloudAccount,
  type Overview, type Workspace,
} from "@/lib/workspaceCloud";
import { CancelOrConfirm } from "./InRowConfirm";
import { OrganizationTasks } from "./OrganizationTasks";
import { initials, rasterLogo } from "./organizationLogo";
import SettingRow from "./SettingRow";

type Section = "workspace" | "workspaceIdentity" | "workspaceIssues" | "workspaceMembers" | "workspaceBilling"
  | "workspaceUsage" | "workspaceActivity" | "workspaceAudit" | "workspaceDocks";
type Props = { overview: Overview; w: Workspace };
type Run = (action: () => Promise<void>) => void;
const date = (seconds: number) => new Date(seconds * 1000).toLocaleDateString();
const row = "flex flex-wrap items-center justify-between gap-3";
const muted = "text-muted-foreground";

function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return <section className="settings-section" data-setting={title}>
    <header><h2>{title}</h2>{note && <p className={muted}>{note}</p>}</header>
    <div className="settings-card settings-rows">{children}</div>
  </section>;
}

export default function OrganizationSettings({ section }: { section: Section }) {
  const { w, overview } = useCloudAccount(true);
  if (!overview?.hosted && !overview?.sandbox) return null;
  if (!w) return <WorkspaceSetup key={overview.user.id} />;
  return <Page key={JSON.stringify([overview.user.id, w.id, w.plan, section])} w={w} overview={overview} section={section} />;
}

function Page({ section, w, overview }: Props & { section: Section }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run: Run = async action => {
    setError("");
    setBusy(true);
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn’t update workspace."); }
    finally { setBusy(false); }
  };
  const shared = hasHostedDelivery(overview) && !w.owner && !w.plan;
  const plan = overview.plans.find(p => p.id === w.plan);
  const role = w.owner ? "Owner" : w.admin ? "Admin" : shared ? "Shared tasks only" : "Member";
  return <fieldset disabled={busy} className="settings-stack min-w-0 text-ui wrap-anywhere">
    {(section !== "workspace" || overview.workspaces.length > 1) && <div className="flex flex-wrap items-center gap-2 px-4">
      {overview.workspaces.length > 1 ?
        <SelectField label="Workspace" value={w.id} className="max-w-60" size="sm" onChange={selectWorkspace}
          options={overview.workspaces.map(item => ({ value: item.id, label: item.name }))} /> :
        <span className="font-medium">{w.name}</span>}
      <span className="mr-auto text-muted-foreground">{role}</span>
      <Button variant="ghost" size="icon-xs" aria-label="Refresh workspace" onClick={() => run(async () => { await loadOverview(); })}>
        <RefreshCw className={busy ? "animate-spin" : ""} />
      </Button>
    </div>}
    {error && <p role="alert" className="px-4 text-destructive">{error}</p>}
    {section === "workspace" && <General w={w} overview={overview} run={run} />}
    {section === "workspaceIdentity" && <>
      <Group title="Identity & access">
        <div className={row}><span>Signed in as</span><span className="select-text">{overview.user.email || overview.user.name}</span></div>
        <div className={row} data-setting="Access"><span>Your access</span><span className={muted}>{role}</span></div>
      </Group>
      <Group title="Sign-in policies" note="This beta uses email sign-in. Organization sign-in policies are unavailable.">
        <div className={row} data-setting="Domains">
          <span>Domains</span><Button size="sm" variant="outline" disabled>Add domain</Button>
        </div>
        <div className={row} data-setting="Single sign-on">
          <span>Single sign-on</span>
          <Button size="sm" variant="outline" disabled>Set up SSO</Button>
        </div>
        <div className={row} data-setting="Require two-step verification">
          <span>Require two-step verification</span><Button size="sm" variant="outline" disabled>Set policy</Button>
        </div>
      </Group>
      {w.owner && w.plan && overview.macLogins && overview.hosted?.setup && <Group title="Cloud connections">
        <div className={row}><span>Your GitHub and agent accounts</span><ManageLogins workspace={w.id} overview={overview} /></div>
      </Group>}
      {w.owner && hasHostedDelivery(overview) && <Grants w={w} run={run} />}
    </>}
    {section === "workspaceMembers" && <Members w={w} overview={overview} />}
    {section === "workspaceIssues" && <Issues w={w} />}
    {section === "workspaceBilling" && <Billing w={w} overview={overview} run={run} />}
    {section === "workspaceUsage" && <>
      <Group title="Machine minutes">
        {plan ? <>
          <MachineMinutes w={w} minutes={plan.minutes} />
          <p className={muted}>Larger machines use more minutes. Stopping a machine releases unused reservations.
            {w.expires && " Current period ends " + date(w.expires) + "."}</p>
        </> : <p className={muted}>{shared ? "The owner covers machine time for shared tasks." : "No active machine allowance."}</p>}
      </Group>
      {plan && <OrganizationTasks w={w} overview={overview} usage />}
    </>}
    {section === "workspaceActivity" && <OrganizationTasks w={w} overview={overview} />}
    {section === "workspaceAudit" && <Audit w={w} />}
    {section === "workspaceDocks" && <Group title="Docks">
      <div className={row}>
        <div className="flex-1 basis-60"><p>Private hosts</p><p className={muted}>This beta runs Cloud tasks on managed machines. You can’t attach your own host to this workspace.</p></div>
        <Button size="sm" variant="outline" disabled>Add dock</Button>
      </div>
    </Group>}
  </fieldset>;
}

const DEFAULT_PREFIX = "ISS";

/// Saves organization fields through the hosted worker's queue where the service has one, and directly otherwise.
async function saveOrganization(overview: Overview, w: Workspace, data: object) {
  if (overview.hosted) await readWorkflow(w.id, "organization", data, () => true);
  else await request("organization", { workspace: w.id, ...data });
  await loadOverview();
}

function General({ w, overview, run }: Props & { run: Run }) {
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
      <SettingRow id="organization-logo" label="Logo" description={owner ? "Set the image used for this organization" : locked}>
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
            <Button variant="ghost" size="icon-xs" aria-label="Change logo" onClick={() => logoInput.current?.click()}><SquarePen /></Button>
          </TooltipTrigger><TooltipContent>Change logo</TooltipContent></Tooltip>
          {w.logo && <Tooltip><TooltipTrigger asChild>
            <Button variant="ghost" size="icon-xs" aria-label="Remove logo" onClick={() => save({ logo: null })}><X /></Button>
          </TooltipTrigger><TooltipContent>Remove logo</TooltipContent></Tooltip>}
        </>}
      </SettingRow>
      <SettingRow id="organization-name" label="Name" description={owner ? "Shown on threads, invitations, and integrations" : locked}>
        <Input key={w.name} id="organization-name" className="w-70" required maxLength={80} defaultValue={w.name} readOnly={!owner}
          onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}
          onBlur={event => {
            const name = event.currentTarget.value.trim();
            if (!name) event.currentTarget.value = w.name;
            else commit(w.name, name, { name });
          }} />
      </SettingRow>
      <SettingRow id="organization-id" label="Organization ID" description="For support and API requests">
        <div className="relative w-70">
          <Input id="organization-id" readOnly value={w.id} className="truncate pr-8" onFocus={event => event.currentTarget.select()} />
          <Tooltip><TooltipTrigger asChild>
            <Button variant="ghost" size="icon-xs" className="absolute top-1/2 right-1 -translate-y-1/2"
              aria-label={copied ? "Copied" : "Copy organization ID"} onClick={async () => {
                await navigator.clipboard.writeText(w.id);
                setCopied(true);
                setTimeout(() => setCopied(false), 1800);
              }}>{copied ? <Check /> : <Copy />}</Button>
          </TooltipTrigger><TooltipContent>{copied ? "Copied" : "Copy organization ID"}</TooltipContent></Tooltip>
        </div>
      </SettingRow>
      {w.workflow && <SettingRow id="issue-prefix" label="Issue prefix"
        description={owner ? "Up to 8 letters before each issue number, blank for the default" : locked}>
        <Input key={prefix} id="issue-prefix" className="w-35 uppercase" maxLength={8} placeholder={DEFAULT_PREFIX}
          defaultValue={prefix} readOnly={!owner}
          onInput={event => { event.currentTarget.value = event.currentTarget.value.replace(/[^a-z]/gi, "").toUpperCase(); }}
          onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}
          onBlur={event => commit(prefix, event.currentTarget.value, { prefix: event.currentTarget.value })} />
      </SettingRow>}
    </div>
    {w.plan && <section className="settings-section" data-setting="Sharing">
      <h2>Sharing</h2>
      <div className="settings-card settings-rows">
        <SettingRow id="my-sharing" asGroup label="My default for new threads and Atoms"
          description={!overview.hosted || w.owner ? "Preselected when you start a thread or Atom" : locked}>
          <SelectField label="My default for new threads and Atoms" roundedMenu size="sm" className="w-70" value={w.mySharing}
            disabled={!writable || (!!overview.hosted && !w.owner)} onChange={mySharing => save({ mySharing })}
            options={[{ value: "inherit", label: "Organization default" }, { value: "workspace", label: everyone },
              { value: "private", label: "Only specific people" }]} />
        </SettingRow>
        <SettingRow id="default-sharing" asGroup label="New work starts as"
          description={owner ? "Preselected for everyone who has not picked their own default" : locked}>
          <SelectField label="New work starts as" roundedMenu size="sm" className="w-70" value={w.defaultSharing} disabled={!owner}
            onChange={sharing => save({ sharing })}
            options={[{ value: "workspace", label: everyone }, { value: "private", label: "Only specific people" }]} />
        </SettingRow>
        <SettingRow id="private-work" label="Private work"
          description={owner ? "Threads, Atoms, and projects only the people named can see" : locked}>
          <Switch id="private-work" checked={privateWork} disabled={!owner} onCheckedChange={value => save({ privateWork: value })} />
        </SettingRow>
      </div>
    </section>}
    {w.owner && <section className="settings-section" data-setting="Danger zone">
      <h2>Danger zone</h2>
      <div className="settings-card settings-rows">
        <SettingRow id="delete-organization" label="Delete organization" description={overview.hosted
          ? "Carbon removes hosted organizations on request, after billing and machines are settled. Contact support to delete this one."
          : "Permanently delete this organization and revoke all member access"}>
          {confirm === undefined && <Button id="delete-organization" variant="ghost" size="sm" className="text-destructive"
            disabled={!!overview.hosted} onClick={() => setConfirm("")}>Delete organization</Button>}
        </SettingRow>
        {confirm !== undefined && <form className="grid gap-3" onSubmit={event => {
          event.preventDefault();
          if (confirm === w.name) run(async () => {
            await request("deleteWorkspace", { workspace: w.id, confirm });
            await loadOverview();
          });
        }}>
          <label htmlFor="confirm-organization">Cancel the subscription and stop every machine first. Type <strong className="select-all">{w.name}</strong> to confirm.</label>
          <Input required autoFocus id="confirm-organization" value={confirm} onChange={e => setConfirm(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" type="button" size="sm" onClick={() => setConfirm(undefined)}>Cancel</Button>
            <Button variant="destructive" size="sm" disabled={confirm !== w.name}>Delete organization</Button>
          </div>
        </form>}
      </div>
    </section>}
    {!w.owner && overview.hosted?.enrollment && !overview.workspaces.some(item => item.owner) && <WorkspaceSetup />}
  </>;
}

function Members({ w, overview }: Props) {
  const [query, setQuery] = useState("");
  const people = w.members.filter(m => (m.name + " " + m.email).toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <Group title="Members" note="Membership and roles are read-only in this beta.">
      {!!w.members.length && <div>
        <Input type="search" aria-label="Search members" placeholder="Search by name or email" value={query} onChange={e => setQuery(e.target.value)} />
      </div>}
      {people.map(m => <div key={m.id} className={row}>
        <div><p>{m.name}{m.id === overview.user.id && " (you)"}</p><p className={muted}>{m.email}</p></div>
        <span>{m.owner ? "Owner" : m.role === "admin" ? "Admin" : "Member"}</span>
      </div>)}
      {!people.length && <p className={muted}>{w.members.length ? "No matching members." : "The member directory is unavailable for this workspace."}</p>}
    </Group>
    {(w.admin || w.owner) && <Group title="Invitations">
      <div className={row}>
        <p className={muted}>New workspace invitations are unavailable in this beta.</p>
        <Button size="sm" variant="outline" disabled>Invite members</Button>
      </div>
      {w.invites.map(invite => <div key={invite.id} className={row}>
        <span>{invite.email || "Invitation link"}</span><span className={muted}>Expires {date(invite.expires)}</span>
      </div>)}
    </Group>}
  </>;
}

function Grants({ w, run }: { w: Workspace; run: Run }) {
  const [confirm, setConfirm] = useState("");
  const grants = w.plan ? w.machines.flatMap(m => m.handoff?.email ?
    [{ id: m.id, grant: m.handoff.grant, email: m.handoff.email, name: m.name }] : []) :
    (w.handoffs ?? []).map(item => ({ ...item, name: item.id }));
  return <Group title="Shared tasks" note={w.plan ? "Revoking access removes only the selected task from a teammate’s account." :
    "Access is suspended and may return on renewal unless you revoke it."}>
    {!grants.length && <p className={muted}>No shared tasks.</p>}
    {grants.map(({ id, grant, email, name }) => <div className={row} key={grant}>
      <div><p>{name}</p><p className={muted}>{email}</p></div>
      {confirm !== grant ? <Button size="sm" variant="outline" onClick={() => setConfirm(grant)}>Revoke</Button> :
        <CancelOrConfirm autoFocus verb="Revoke access" onCancel={() => setConfirm("")} onConfirm={() => run(async () => {
          setConfirm("");
          try { await request("team/revoke", { workspace: w.id, id, grant }); }
          finally { await loadOverview(); }
        })} />}
    </div>)}
  </Group>;
}

function Issues({ w }: { w: Workspace }) {
  const flow = w.workflow;
  if (!flow) return <Group title="Issue states"><p className={muted}>No issue workflow is available for this workspace.</p></Group>;
  return <>
    <Group title="Issue states" note="This workflow is read-only. GitHub and Linear keep their own states.">
      <div className={row} data-setting="Issue prefix">
        <span>Issue prefix</span><code className="mr-auto">{flow.prefix}</code>
        <Button size="sm" variant="outline" disabled>Edit workflow</Button>
      </div>
      {flow.states.map((state, index) => <div className={row} key={state}>{state}{!index && <span className={muted}>Initial state</span>}</div>)}
    </Group>
    <Group title="Labels"><div className="flex flex-wrap gap-2">
      {flow.labels.map(label => <span className="rounded-md bg-foreground/5 px-2 py-1" key={label}>{label}</span>)}
      {!flow.labels.length && <span className={muted}>No labels yet.</span>}
    </div></Group>
  </>;
}

function Billing({ w, overview, run }: Props & { run: Run }) {
  if (overview.sandbox) return <div data-setting="Plan"><WorkspaceSetup /></div>;
  const plan = overview.plans.find(p => p.id === w.plan);
  const available = !!overview.hosted?.checkout && w.owner;
  const canManage = available && (w.billing || w.portalAvailable);
  return <Group title="Plan">
    <div className={row}>
      <div><h3 className="text-lg font-medium">{plan?.name ?? "No verified plan"}</h3>
        <p className={muted}>{!w.owner ? "The workspace owner manages billing." :
          !available || (plan && !canManage) ? "Billing is unavailable for this workspace." : plan ?
          "View invoices, discounts and subscription details in Polar." : "Choose a plan or check your subscription."}</p>
      </div>
      {(plan || !available) && <Button variant="outline" size="sm" disabled={!canManage} onClick={() => run(async () => {
        const { url } = await request<{ url: string }>("portal", { workspace: w.id });
        if (!hostedHandoff(url)) throw new Error("Couldn’t verify the billing link.");
        await external(url);
      })}>Manage subscription<ArrowUpRight /></Button>}
    </div>
    {plan && <div className={row}><span>Included machine minutes</span><span>{plan.minutes.toLocaleString()}</span></div>}
    {plan && !!w.expires && <div className={row}><span>Current period ends</span><span>{date(w.expires)}</span></div>}
    {available && !plan && <div><WorkspaceSetup /></div>}
  </Group>;
}

function Audit({ w }: { w: Workspace }) {
  const joins = w.members.filter(m => m.joined).sort((a, b) => b.joined! - a.joined!);
  return <Group title="Audit log" note="The hosted beta doesn’t provide a full audit log. Only join dates for current members are available here.">
    {joins.map(m => <div className={row} key={m.id}>
      <span>{m.name || m.email} joined</span><time className={muted}>{date(m.joined!)}</time>
    </div>)}
    {!joins.length && <p className={muted}>No join dates available.</p>}
  </Group>;
}
