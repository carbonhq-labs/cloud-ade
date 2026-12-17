import { useState, type ReactNode } from "react";
import { ArrowUpRight, Check, Copy, RefreshCw } from "lucide-react";
import { ManageLogins } from "@/components/cloud/HostedLogins";
import MachineMinutes from "@/components/cloud/MachineMinutes";
import WorkspaceSetup from "@/components/cloud/WorkspaceSetup";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import {
  external, hasHostedDelivery, hostedHandoff, loadOverview, request, selectWorkspace, useCloudAccount,
  type Overview, type Workspace,
} from "@/lib/workspaceCloud";
import { CancelOrConfirm } from "./InRowConfirm";
import { OrganizationTasks } from "./OrganizationTasks";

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
    <div className="flex flex-wrap items-center gap-2 px-4">
      {overview.workspaces.length > 1 ?
        <SelectField label="Workspace" value={w.id} className="max-w-60" size="sm" onChange={selectWorkspace}
          options={overview.workspaces.map(item => ({ value: item.id, label: item.name }))} /> :
        <span className="font-medium">{w.name}</span>}
      <span className="mr-auto text-muted-foreground">{role}</span>
      <Button variant="ghost" size="icon-xs" aria-label="Refresh workspace" onClick={() => run(async () => { await loadOverview(); })}>
        <RefreshCw className={busy ? "animate-spin" : ""} />
      </Button>
    </div>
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

function General({ w, overview, run }: Props & { run: Run }) {
  const [copied, setCopied] = useState(false);
  return <>
    <div className="settings-card settings-rows">
      <div className={row} data-setting="Workspace name">
        <div><label htmlFor="organization-name">Workspace name</label><p className={muted}>Names are read-only in this beta.</p></div>
        <Input id="organization-name" className="max-w-60" value={w.name} disabled />
      </div>
      <div className={row} data-setting="Workspace ID">
        <span className="mr-auto">Workspace ID</span><code className="select-all text-xs">{w.id}</code>
        <Button size="sm" variant="outline" aria-label="Copy workspace ID" onClick={() => run(async () => {
          await navigator.clipboard.writeText(w.id);
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        })}>{copied ? <><Check />Copied</> : <><Copy />Copy</>}</Button>
      </div>
    </div>
    {w.plan && <Group title="Sharing defaults">
      <div className={row}>
        <div className="flex-1 basis-60"><p>Private tasks</p><p className={muted}>New Cloud tasks start private. This beta keeps that default for everyone.</p></div>
        <Button size="sm" variant="outline" disabled>Change default</Button>
      </div>
    </Group>}
    {w.plan && <Group title="Projects">
      {w.projects.filter(p => !p.archived).map(p => <div key={p.id} className={row}>
        <div><p>{p.name || p.repo}</p><p className={muted}>{[p.name && p.repo, p.branch].filter(Boolean).join(" · ")}</p></div>
        <span className={muted}>{p.audience === "workspace" ? "Everyone" : p.audience === "private" ? "Private" : "Selected members"}</span>
      </div>)}
      {!w.projects.some(p => !p.archived) && <p className={muted}>No active projects.</p>}
    </Group>}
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
