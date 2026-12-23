import { useState } from "react";
import { ChevronRight, Info, RefreshCw, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Dialog, DialogBackdrop, DialogClose, DialogContent as DialogPopup, DialogDescription as DialogSummary, DialogTitle as DialogHeading, DialogTrigger } from "@ui-sdk/react/dialog";
import { PlanGrid, planSizes, PlanUsage } from "@/components/cloud/Plans";
import { WorkspaceActions } from "@/components/cloud/WorkspaceSetup";
import { openBilling } from "@/components/cloud/useCloud";
import { Button, ButtonBase } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import {
  loadOverview, openCloudSettings, request, selectWorkspace, type Overview, type Workspace,
} from "@/lib/workspaceCloud";
import { Fold } from "@/components/ui/fold";

type Props = { overview: Overview; w: Workspace; plan: Overview["plans"][number] };
const row = "flex flex-wrap items-center justify-between gap-3";
const number = (value: number) => value.toLocaleString("en-US");
const date = (seconds: number) => new Date(seconds * 1000).toLocaleDateString("en-US", {
  month: "short", day: "numeric", year: "numeric",
});

function Period({ w, overview, plan, canManage, test }: Props & { canManage: boolean; test: boolean }) {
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
      <h2>This period</h2>
      <Popover>
        <PopoverTrigger render={<Button size="sm" variant="ghost" />}><Info aria-hidden />How usage counts</PopoverTrigger>
        <PopoverContent align="end" sideOffset={4} collisionPadding={12} aria-label="How usage counts"
            className="z-50 w-80 max-w-[calc(100vw-24px)] rounded-xl border border-border bg-popover p-4 text-ui text-popover-foreground shadow-lg backdrop-blur-xl">
            <PlanUsage plan={plan} sizes={sizes} />
            <p className="mt-2 text-xs text-muted-foreground">Running machines reserve minutes in advance. Stopping a machine releases its unused minutes.</p>
          </PopoverContent>
      </Popover>
    </header>
    <div className="settings-card settings-rows">
      <div className={row} data-setting="Plan">
        <div>
          <p className="flex flex-wrap items-center gap-2">
            {plan.name}{!overview.hosted && !overview.sandbox && ` · $${plan.dollars}/month`}
            {test && <span className="rounded-full border border-border px-2 py-1 text-xs leading-[14px] text-muted-foreground">Test billing · No real charges</span>}
          </p>
          <p className="text-muted-foreground">{w.expires ? "Period ends " + date(w.expires) : "Monthly plan"}</p>
        </div>
        <DialogTrigger render={<Button size="sm" variant="ghost" disabled={!canManage} />}>Change plan</DialogTrigger>
      </div>
      <div className="grid gap-2" data-setting="Machine minutes">
        <div className={row}><span>Machine minutes</span><span className="tabular-nums">{balance}</span></div>
        <div className="h-1.5 overflow-hidden rounded-full bg-foreground/8" role="meter" aria-label="Machine minutes available"
          aria-valuemin={0} aria-valuemax={plan.minutes} aria-valuenow={left} aria-valuetext={balance}>
          <div className="h-full bg-[#4567f5]" style={{ width: left / plan.minutes * 100 + "%" }} />
        </div>
        <p className="text-xs text-muted-foreground">{largest && hours && !overview.sandbox && !overview.preview
          ? `About ${number(hours)} ${hours === 1 ? "hour" : "hours"} on ${largest.cpu} CPU / ${largest.ram} GB`
          : `${number(used)} used · ${number(reserved)} reserved`}</p>
      </div>
    </div>
    <Fold className="group" data-setting="Balance details" plain summaryClassName="mx-4 flex w-fit cursor-pointer items-center gap-2 text-muted-foreground hover:text-foreground" summary={<>
        Balance details<ChevronRight className="size-3 group-data-open:rotate-90" aria-hidden />
      </>}>
      <h3 className="mx-4 my-3">Machine minutes</h3>
      <div className="settings-card overflow-x-auto! p-2">
        <table className="w-full border-separate border-spacing-0 text-right whitespace-nowrap tabular-nums [&_th]:p-2 [&_th]:font-normal [&_td]:p-2">
          <thead className="bg-foreground/4 text-xs text-muted-foreground">
            <tr><th className="w-full rounded-l-lg text-left">Source</th><th>Used</th><th>Reserved</th><th className="rounded-r-lg">Remaining</th></tr>
          </thead>
          <tbody><tr>
            <th scope="row" className="text-left">{plan.name}
              <span className="block text-xs text-muted-foreground">{number(plan.minutes)} included</span>
            </th>
            <td className="text-muted-foreground">{number(used)}</td>
            <td className="text-muted-foreground">{number(reserved)}</td>
            <td>{number(left)}</td>
          </tr></tbody>
        </table>
      </div>
    </Fold>
  </section>;
}

export default function BillingSettings({ w, overview, plan }: Props) {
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
    catch (e) { setError(e instanceof Error ? e.message : "Couldn’t load billing information."); }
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
  return <Dialog open={choosing && canManage} onOpenChange={open => {
    setError("");
    setChoosing(open);
  }}>
    <fieldset disabled={busy} className="billing-settings settings-stack min-w-0 wrap-anywhere">
      <Period w={w} overview={overview} plan={plan} canManage={canManage} test={test} />
      <section className="settings-section" data-setting="Workspace">
        <h2>Workspace</h2>
        <div className="settings-card settings-rows">
          <div className={row}>
            <div>
              {overview.workspaces.length > 1 ?
                <SelectField label="Workspace" size="sm" value={w.id} className="max-w-60" onChange={selectWorkspace}
                  options={overview.workspaces.map(item => ({ value: item.id, label: item.name }))} /> :
                <p>{w.name}</p>}
              <p className="text-muted-foreground">{role}</p>
            </div>
            <Button size="icon-sm" variant="ghost" aria-label="Refresh workspace" onClick={refresh}>
              <RefreshCw className={busy ? "animate-spin" : ""} />
            </Button>
          </div>
          <ButtonBase type="button" className={row + " w-full cursor-pointer text-left hover:bg-foreground/4"}
            aria-label="Members" onClick={() => openCloudSettings.emit("workspaceMembers")}>
            <span>Members<span className="block text-muted-foreground">
              {number(w.members.length)} active {w.members.length === 1 ? "member" : "members"}
            </span></span>
            <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden />
          </ButtonBase>
          {plan.concurrentSandboxes != null && !overview.sandbox && !overview.preview &&
            <div className={row}>
              <div>Concurrent machines<p className="text-muted-foreground">Maximum across this workspace</p></div>
              <span>{number(plan.concurrentSandboxes)}</span>
            </div>}
        </div>
      </section>
      <section className="settings-section" data-setting="Payment">
        <h2>Payment</h2>
        <div className="settings-card settings-rows">
          <div className={row}>
            <div>Payment method<p className="text-muted-foreground">{!w.owner ? "The workspace owner manages billing." :
              !canManage ? "Billing is unavailable for this workspace." : "Managed through the billing portal"}</p></div>
            <Button variant="ghost" size="sm" disabled={!canManage} onClick={portal}>Manage subscription</Button>
          </div>
          <div>Model usage<p className="text-muted-foreground">Your model provider bills you separately.</p></div>
        </div>
      </section>
      <section className="settings-section" data-setting="Billing activity">
        <h2>Billing activity</h2>
        <div className="settings-card settings-rows">
          <div className={row}>
            <div>Invoices<p className="text-muted-foreground">{test ? "Test subscriptions have no paid invoices." : "View payment history and invoices in Polar."}</p></div>
            {!test && <Button variant="ghost" size="sm" disabled={!canManage} onClick={portal}>View invoices</Button>}
          </div>
        </div>
      </section>
      {error && !choosing && <p role="alert" className="px-4 text-destructive">{error}</p>}
      {overview.sandbox && <WorkspaceActions w={w} overview={overview} />}
    </fieldset>
    <>
      <DialogBackdrop className="fixed inset-0 z-50 bg-background" />
      <DialogPopup className="billing-chooser fixed inset-0 z-50 overflow-y-auto bg-background text-foreground outline-none">
        <div className="flex min-h-full items-center justify-center px-6 py-16">
          <div className="@container w-full max-w-[848px] text-center">
            <DialogHeading className="text-[22px] font-medium tracking-tight">Choose a plan</DialogHeading>
            <DialogSummary className="mt-2 text-ui text-muted-foreground">
              {test ? "Test billing only. No real charges." : "Monthly prices per workspace. Select and confirm your new plan in Polar."}
            </DialogSummary>
            <PlanGrid catalog={overview} current={plan} choose={portal} busy={busy} />
            {error && <p role="alert" className="mt-4 text-ui text-destructive">{error}</p>}
          </div>
        </div>
        <div className="fixed inset-x-0 top-0 flex h-14 items-center justify-end bg-inherit px-4" data-tauri-drag-region="deep">
          <DialogClose render={<Button variant="ghost" size="icon-sm" aria-label="Close plan chooser" />}><X /></DialogClose>
        </div>
      </DialogPopup>
    </>
  </Dialog>;
}
