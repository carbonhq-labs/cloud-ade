import { useTranslate, displayLocale } from "@/lib/i18n";
import { useState } from "react";
import { ChevronRight, Info, RefreshCw, X } from "lucide-react";
import { Dialog, Popover } from "radix-ui";
import { PlanGrid, planSizes, PlanUsage } from "@/components/cloud/Plans";
import { WorkspaceActions } from "@/components/cloud/WorkspaceSetup";
import { openBilling } from "@/components/cloud/useCloud";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import {
  loadOverview, openCloudSettings, request, selectWorkspace, type Overview, type Workspace,
} from "@/lib/workspaceCloud";

type Props = { overview: Overview; w: Workspace; plan: Overview["plans"][number] };
const row = "flex flex-wrap items-center justify-between gap-3";
const number = (value: number) => value.toLocaleString("en-US");
const date = (seconds: number) => new Date(seconds * 1000).toLocaleDateString(displayLocale("en-US"), {
  month: "short", day: "numeric", year: "numeric",
});

function Period({ w, overview, plan, canManage, test }: Props & { canManage: boolean; test: boolean }) {
  const tr = useTranslate();
  const sizes = planSizes(overview, plan);
  const largest = sizes.at(-1);
  const used = Math.ceil(w.used / 60);
  const committed = Math.ceil(w.reserved / 60);
  const reserved = committed - used;
  const left = Math.max(0, plan.minutes - committed);
  const hours = largest && Math.floor(left / largest.weight / 60);
  const balance = `${number(left)} left of ${number(plan.minutes)}`;
  return <section className="settings-section">
    <header className={row}>
      <h2>{tr("This period")}</h2>
      <Popover.Root>
        <Popover.Trigger asChild>
          <Button size="sm" variant="ghost"><Info aria-hidden />{tr("How usage counts")}</Button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="end" sideOffset={4} collisionPadding={12} aria-label={tr("How usage counts")}
            className="z-50 w-80 max-w-[calc(100vw-24px)] rounded-xl border border-border bg-popover p-4 text-ui text-popover-foreground shadow-lg backdrop-blur-xl">
            <PlanUsage plan={plan} sizes={sizes} />
            <p className="mt-2 text-xs text-muted-foreground">{tr("Running machines reserve minutes in advance. Stopping a machine releases its unused minutes.")}</p>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </header>
    <div className="settings-card settings-rows">
      <div className={row} data-setting="Plan">
        <div>
          <p className="flex flex-wrap items-center gap-2">
            {plan.name}{!overview.hosted && !overview.sandbox && tr(" · ${{0}}/month", plan.dollars)}
            {test && <span className="rounded-full border border-border px-2 py-1 text-xs leading-[14px] text-muted-foreground">{tr("Test billing · No real charges")}</span>}
          </p>
          <p className="text-muted-foreground">{w.expires ? (tr("Period ends") + " ") + date(w.expires) : tr("Monthly plan")}</p>
        </div>
        <Dialog.Trigger asChild>
          <Button size="sm" variant="ghost" disabled={!canManage}>{tr("Change plan")}</Button>
        </Dialog.Trigger>
      </div>
      <div className="grid gap-2" data-setting="Machine minutes">
        <div className={row}><span>{tr("Machine minutes")}</span><span className="tabular-nums">{balance}</span></div>
        <div className="h-1.5 overflow-hidden rounded-full bg-foreground/8" role="meter" aria-label={tr("Machine minutes available")}
          aria-valuemin={0} aria-valuemax={plan.minutes} aria-valuenow={left} aria-valuetext={balance}>
          <div className="h-full bg-[#4567f5]" style={{ width: left / plan.minutes * 100 + "%" }} />
        </div>
        <p className="text-xs text-muted-foreground">{largest && hours && !overview.sandbox && !overview.preview
          ? tr("About {{0}} {{1}} on {{2}} CPU / {{3}} GB", number(hours), hours === 1 ? "hour" : "hours", largest.cpu, largest.ram)
          : tr("{{0}} used · {{1}} reserved", number(used), number(reserved))}</p>
      </div>
    </div>
    <details className="group" data-setting="Balance details">
      <summary className="mx-4 flex w-fit cursor-pointer list-none items-center gap-2 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
        {tr("Balance details")}<ChevronRight className="size-3 group-open:rotate-90" aria-hidden />
      </summary>
      <h3 className="mx-4 my-3">{tr("Machine minutes")}</h3>
      <div className="settings-card overflow-x-auto! p-2">
        <table className="w-full border-separate border-spacing-0 text-right whitespace-nowrap tabular-nums [&_th]:p-2 [&_th]:font-normal [&_td]:p-2">
          <thead className="bg-foreground/4 text-xs text-muted-foreground">
            <tr><th className="w-full rounded-l-lg text-left">{tr("Source")}</th><th>{tr("Used")}</th><th>{tr("Reserved")}</th><th className="rounded-r-lg">{tr("Remaining")}</th></tr>
          </thead>
          <tbody><tr>
            <th scope="row" className="text-left">{plan.name}
              <span className="block text-xs text-muted-foreground">{number(plan.minutes)} {tr("included")}</span>
            </th>
            <td className="text-muted-foreground">{number(used)}</td>
            <td className="text-muted-foreground">{number(reserved)}</td>
            <td>{number(left)}</td>
          </tr></tbody>
        </table>
      </div>
    </details>
  </section>;
}

export default function BillingSettings({ w, overview, plan }: Props) {
  const tr = useTranslate();
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const split = overview.hosted ?? overview.sandbox;
  const canManage = w.owner && !!(w.billing || w.portalAvailable) && (!split || split.checkout);
  const role = w.owner ? "Owner" : w.admin ? "Admin" : "Member";
  const test = !!(overview.sandbox || overview.demo || overview.preview);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : tr("Couldn’t load billing information.")); }
    finally { setBusy(false); }
  };
  const portal = () => run(async () => {
    if (!canManage) return;
    await openBilling(overview, "portal", w.id);
    setChoosing(false);
  });
  const refresh = () => run(async () => {
    if (w.owner && !split) await request("sync", { workspace: w.id });
    await loadOverview();
  });
  return <Dialog.Root open={choosing && canManage} onOpenChange={open => {
    setError("");
    setChoosing(open);
  }}>
    <fieldset disabled={busy} className="billing-settings settings-stack min-w-0 wrap-anywhere">
      <Period w={w} overview={overview} plan={plan} canManage={canManage} test={test} />
      <section className="settings-section" data-setting="Workspace">
        <h2>{tr("Workspace")}</h2>
        <div className="settings-card settings-rows">
          <div className={row}>
            <div>
              {overview.workspaces.length > 1 ?
                <SelectField label={tr("Workspace")} size="sm" value={w.id} className="max-w-60" onChange={selectWorkspace}
                  options={overview.workspaces.map(item => ({ value: item.id, label: item.name }))} /> :
                <p>{w.name}</p>}
              <p className="text-muted-foreground">{role}</p>
            </div>
            <Button size="icon-sm" variant="ghost" aria-label={tr("Refresh workspace")} onClick={refresh}>
              <RefreshCw className={busy ? "animate-spin" : ""} />
            </Button>
          </div>
          <button type="button" className={row + " w-full cursor-pointer text-left hover:bg-foreground/4"}
            aria-label={tr("Members")} onClick={() => openCloudSettings.emit("workspaceMembers")}>
            <span>{tr("Members")}<span className="block text-muted-foreground">
              {number(w.members.length)} {tr("active")} {w.members.length === 1 ? tr("member") : tr("members")}
            </span></span>
            <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden />
          </button>
          {plan.concurrentSandboxes != null && !overview.sandbox && !overview.preview &&
            <div className={row}>
              <div>{tr("Concurrent machines")}<p className="text-muted-foreground">{tr("Maximum across this workspace")}</p></div>
              <span>{number(plan.concurrentSandboxes)}</span>
            </div>}
        </div>
      </section>
      <section className="settings-section" data-setting="Payment">
        <h2>{tr("Payment")}</h2>
        <div className="settings-card settings-rows">
          <div className={row}>
            <div>{tr("Payment method")}<p className="text-muted-foreground">{!w.owner ? tr("The workspace owner manages billing.") :
              !canManage ? tr("Billing is unavailable for this workspace.") : tr("Managed through the billing portal")}</p></div>
            <Button variant="ghost" size="sm" disabled={!canManage} onClick={portal}>{tr("Manage subscription")}</Button>
          </div>
          <div>{tr("Model usage")}<p className="text-muted-foreground">{tr("Your model provider bills you separately.")}</p></div>
        </div>
      </section>
      <section className="settings-section" data-setting="Billing activity">
        <h2>{tr("Billing activity")}</h2>
        <div className="settings-card settings-rows">
          <div className={row}>
            <div>{tr("Invoices")}<p className="text-muted-foreground">{test ? tr("Test subscriptions have no paid invoices.") : tr("View payment history and invoices in Polar.")}</p></div>
            {!test && <Button variant="ghost" size="sm" disabled={!canManage} onClick={portal}>{tr("View invoices")}</Button>}
          </div>
        </div>
      </section>
      {error && !choosing && <p role="alert" className="px-4 text-destructive">{error}</p>}
      {overview.sandbox && <WorkspaceActions w={w} overview={overview} />}
    </fieldset>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-background" />
      <Dialog.Content className="billing-chooser fixed inset-0 z-50 overflow-y-auto bg-background text-foreground outline-none">
        <div className="flex min-h-full items-center justify-center px-6 py-16">
          <div className="@container w-full max-w-[848px] text-center">
            <Dialog.Title className="text-[22px] font-medium tracking-tight">{tr("Choose a plan")}</Dialog.Title>
            <Dialog.Description className="mt-2 text-ui text-muted-foreground">
              {test ? tr("Test billing only. No real charges.") : tr("Monthly prices per workspace. Select and confirm your new plan in Polar.")}
            </Dialog.Description>
            <PlanGrid catalog={overview} current={plan} choose={portal} busy={busy} />
            {error && <p role="alert" className="mt-4 text-ui text-destructive">{error}</p>}
          </div>
        </div>
        <div className="fixed inset-x-0 top-0 flex h-14 items-center justify-end bg-inherit px-4" data-tauri-drag-region="deep">
          <Dialog.Close asChild><Button variant="ghost" size="icon-sm" aria-label={tr("Close plan chooser")}><X /></Button></Dialog.Close>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
