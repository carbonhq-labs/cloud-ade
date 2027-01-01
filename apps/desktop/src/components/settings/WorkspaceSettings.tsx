import { useTranslate } from "@/lib/i18n";
import Members from "./Members";
import Activity from "./activity/Activity";
import BillingSettings from "./BillingSettings";
import UsageSettings from "./usage/UsageSettings";
import { useWorkspacePreview } from "@/components/WorkspacePreview";
import WorkspaceSetup from "@/components/cloud/WorkspaceSetup";
import { Reviews } from "./Reviews";
import { CloudApiKeys } from "./CloudApiKeys";
import { Workflow } from "./CloudPreferences";
import { TrackerSources } from "@/components/cloud/TrackerSources";
import { useState } from "react";
import { Check, Copy, RefreshCw } from "lucide-react";
import Workspace, { visibilityOptions } from "@/components/cloud/Workspace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { openCloudSettings, external, loadOverview, request, selectWorkspace, useCloudAccount, type Overview, type ProjectSetup, type Workspace as Team } from "@/lib/workspaceCloud";

type Section = "General" | "Members" | "Projects" | "Machines" | "Billing" | "Usage" | "Issues" | "Activity" | "Reviews";

export default function WorkspaceSettings({ section, projectSetup }: { section: Section; projectSetup?: ProjectSetup }) {
  const tr = useTranslate();
  const { w, overview, plan } = useCloudAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const preview = useWorkspacePreview();
  if (section === "Usage") return <UsageSettings w={w} overview={overview} />;
  if (preview && (preview.demo || !w) && section === "General") return <preview.Settings />;
  if (section === "Billing" && overview && (!w || (w.owner && !plan && !w.billing))) {
    return <div data-setting="Plan"><WorkspaceSetup key={w?.id ?? overview.user.id} /></div>;
  }
  if (!w || !overview) return null;
  if (section === "Members" && plan) return <Members key={JSON.stringify([overview.user.id, w.id])} w={w} overview={overview} />;
  if (section === "Activity" && plan) return <Activity key={JSON.stringify([overview.user.id, w.id])} w={w} overview={overview} />;
  if (section === "Billing" && plan) {
    return <BillingSettings key={JSON.stringify([overview.user.id, w.id, w.plan])} w={w} overview={overview} plan={plan} />;
  }
  const refresh = async () => { await loadOverview(); };
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : tr("Couldn’t update workspace.")); }
    finally { setBusy(false); }
  };
  const change = (action: string, data: object) => run(async () => {
    await request(action, { workspace: w.id, ...data });
    await refresh();
  });
  return <fieldset disabled={busy} className="grid min-w-0 gap-6 text-ui [&_button]:rounded-full! [&_button]:transition-colors! [&_button:active]:scale-none! [&_button:active]:translate-none!">
    <div className="flex flex-wrap items-center gap-2 px-4">
      <SelectField label={tr("Workspace")} size="sm" className="max-w-60" value={w.id}
        options={overview.workspaces.map(item => ({ value: item.id, label: item.name }))}
        onChange={id => { setError(""); selectWorkspace(id); }} />
      <span className="mr-auto text-muted-foreground">{plan?.name ?? tr("Inactive")} · {w.owner ? tr("Owner") : w.admin ? tr("Admin") : tr("Member")}</span>
      <Button variant="ghost" size="icon-xs" aria-label={tr("Refresh workspace")} onClick={() => run(async () => {
        if (w.owner) await request("sync", { workspace: w.id });
        await refresh();
      })}><RefreshCw className={busy ? "animate-spin" : ""} /></Button>
    </div>
    {error && <p role="alert" className="px-4 text-destructive">{error}</p>}
    {section === "General" && preview && <preview.Settings />}
    {section === "General" ? <General key={w.id} w={w} overview={overview} change={change} /> :
      !plan ? <div data-setting="Plan" className="settings-card grid justify-items-start gap-3 p-4">
        <p>{w.owner ? tr("This workspace has no active subscription.") : tr("Ask the owner to renew workspace access.")}</p>
        {w.owner && (w.billing ? <Button onClick={() => run(async () => {
          await external((await request<{ url: string }>("portal", { workspace: w.id })).url);
        })}>{tr("Manage subscription")}</Button> : <Button onClick={() => openCloudSettings.emit("workspaceBilling")}>{tr("Choose a plan")}</Button>)}
      </div> : section === "Reviews" ? <Reviews key={w.id} w={w} overview={overview} /> :
      section === "Issues" ? <Workflow key={w.id} w={w} change={change} /> :
      (section === "Machines" || section === "Members" || section === "Projects") && <div className="settings-card px-4">
        <Workspace key={w.id + section} w={w} overview={overview} plan={plan} section={section} launch={projectSetup ?? {}}
          refresh={refresh} run={run} connect={() => openCloudSettings.emit("models")} />
      </div>}
    {plan && section === "Projects" && <TrackerSources key={w.id} w={w} run={run} refresh={refresh} />}
  </fieldset>;
}

function General({ w, overview, change }: { w: Team; overview: Overview; change: (action: string, data: object) => void }) {
  const tr = useTranslate();
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState<string>();
  const action = w.owner ? "Delete workspace" : "Leave workspace";
  return <>
    <div className="settings-card settings-rows">
      <form data-setting="Workspace name" className="flex flex-wrap items-center gap-2" onSubmit={event => {
        event.preventDefault();
        change("rename", { name: new FormData(event.currentTarget).get("name") });
      }}>
        <label htmlFor="workspace-name" className="mr-auto">{tr("Workspace name")}</label>
        <Input key={w.name} id="workspace-name" className="max-w-60" required maxLength={80}
          name="name" defaultValue={w.name} readOnly={!w.owner || !w.plan} />
        {w.owner && w.plan && <Button size="sm">{tr("Save")}</Button>}
      </form>
      <div data-setting="Workspace ID" className="flex flex-wrap items-center gap-2">
        <span className="mr-auto">{tr("Workspace ID")}</span>
        <span className="select-all font-mono text-xs text-muted-foreground">{w.id}</span>
        <Button size="icon-xs" variant="ghost" aria-label={copied ? tr("Copied") : tr("Copy workspace ID")} onClick={async () => {
          await navigator.clipboard.writeText(w.id); setCopied(true); setTimeout(() => setCopied(false), 1800);
        }}>{copied ? <Check /> : <Copy />}</Button>
      </div>
      <WorkspaceSetup />
    </div>
    {w.plan && <section data-setting="Sharing defaults" className="settings-section">
      <h2>{tr("Sharing defaults")}</h2>
      <div className="settings-card settings-rows">
        {w.owner && <div className="flex flex-wrap items-center justify-between gap-2">
          <span>{tr("Workspace default")}</span>
          <SelectField label={tr("Workspace default")} roundedMenu size="sm" value={w.defaultSharing} options={visibilityOptions}
            onChange={audience => change("sharingDefault", { audience })} />
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>{tr("My new projects and Atoms")}</span>
          <SelectField label={tr("My default")} roundedMenu size="sm" value={w.mySharing}
            options={[{ value: "inherit", label: "Workspace default · " + (w.defaultSharing === "workspace" ? "Everyone" : "Only me") }, ...visibilityOptions]}
            onChange={audience => change("mySharing", { audience })} />
        </div>
        <p className="text-muted-foreground">{tr("Review access when you create a project or Atom. Existing access stays the same. Check task access in the composer before sending.")}</p>
      </div>
    </section>}
    <CloudApiKeys w={w} overview={overview} />
    <section className="settings-section" data-setting={action}>
      <h2>{action}</h2>
      <div className="settings-card grid justify-items-start gap-3 p-4">
        <p className="text-muted-foreground">{w.owner
          ? tr("Cancel your subscription and wait for all machines to stop first. Deleting permanently removes all members’ projects, Atoms and stopped machines.")
          : tr("Stop your machines first. Your work becomes private and you’ll need a new invitation to return.")}</p>
        {confirm === undefined ? <Button variant="outline" className="text-destructive" size="sm" onClick={() => setConfirm("")}>{action}</Button> :
          <form className="grid w-full gap-3" onSubmit={event => {
            event.preventDefault();
            if (confirm === w.name) change(w.owner ? "deleteWorkspace" : "leave", { confirm });
          }}>
            <label htmlFor="confirm-workspace">{tr("Type")} <strong className="select-all">{w.name}</strong> {tr("to confirm.")}</label>
            <Input required autoFocus id="confirm-workspace" value={confirm} onChange={e => setConfirm(e.target.value)} />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" type="button" size="sm" onClick={() => setConfirm(undefined)}>{tr("Cancel")}</Button>
              <Button variant="destructive" size="sm" disabled={confirm !== w.name}>{action}</Button>
            </div>
          </form>}
      </div>
    </section>
  </>;
}
