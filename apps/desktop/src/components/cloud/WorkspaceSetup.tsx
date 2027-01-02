import { useTranslate } from "@/lib/i18n";
import { useState } from "react";
import { ArrowLeft, ArrowRight, CalendarClock, CircleCheck, GitPullRequest, LoaderCircle, RefreshCw, Users } from "lucide-react";
import { AlertDialog as Alert } from "radix-ui";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Reviews } from "@/components/settings/Reviews";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { hasHostedDelivery, hasPrivateWorkflows, request, selectWorkspace, type Overview, type Workspace } from "@/lib/workspaceCloud";
import Plans from "./Plans";
import { Schedules } from "./SharedAutomations";
import { CloudActivity } from "./CloudActivity";
import { NewWorkerTask } from "./WorkerComposer";
import { useCloud, type Run } from "./useCloud";

function PrivateWorkflows({ w, overview }: { w: Workspace; overview: Overview }) {
  const tr = useTranslate();
  const [view, setView] = useState<"automations" | "reviews">();
  return <>
    <NewWorkerTask w={w} overview={overview} atom />
    <Button variant="ghost" size="sm" onClick={() => setView("automations")}>
      <CalendarClock />{tr("Automations")}
    </Button>
    {overview.codeReviews && <Button variant="ghost" size="sm" onClick={() => setView("reviews")}>
      <GitPullRequest />{tr("Private reviews")}
    </Button>}
    <Dialog open={!!view} onOpenChange={show => { if (!show) setView(undefined); }}>
      {view === "automations" && <Schedules w={w} overview={overview} />}
      {view === "reviews" && <DialogContent className="max-h-[90dvh] w-[92vw] max-w-xl grid-cols-[minmax(0,1fr)] gap-3 overflow-auto text-ui motion-reduce:animate-none">
        <div className="grid gap-1 pe-6">
          <DialogTitle>{tr("Private reviews")}</DialogTitle>
          <DialogDescription>{tr("Read pull requests with your GitHub connection. Findings stay in Carbon.")}</DialogDescription>
        </div>
        <Reviews w={w} overview={overview} />
      </DialogContent>}
    </Dialog>
  </>;
}

export function WorkspaceActions({ w, overview }: { w: Workspace; overview: Overview }) {
  if (hasHostedDelivery(overview) && !w.owner) return null;
  const hasProject = w.projects.some(p => !p.archived);
  return <div key={JSON.stringify([overview.user.id, w.id])} className="flex flex-wrap items-center justify-center gap-2 empty:hidden">
    {overview.privateTasks && (!overview.hosted || (!overview.macLogins && hasProject)) &&
      <NewWorkerTask w={w} overview={overview} />}
    {hasPrivateWorkflows(overview) && <PrivateWorkflows w={w} overview={overview} />}
    <CloudActivity w={w} overview={overview} />
  </div>;
}

function SuspendedHandoffs({ w, run, refresh }: { w: Workspace; run: Run; refresh: () => Promise<void> }) {
  const tr = useTranslate();
  const [error, setError] = useState("");
  const revoke = (id: string, grant: string) => run(async () => {
    setError("");
    try {
      await request("team/revoke", { workspace: w.id, id, grant });
    } catch {
      setError(tr("Couldn’t confirm revocation. Review the list before renewing."));
    }
    await refresh();
  });
  return <section className="settings-section mb-6 text-left text-ui">
    <header>
      <h2>{tr("Shared tasks")}</h2>
      <p className="text-muted-foreground">{tr("Teammate access is suspended. It may return when you renew unless you revoke it.")}</p>
    </header>
    <div className="settings-card settings-rows">
      {w.handoffs?.map(({ id, grant, email }) => <div key={id} className="flex items-center justify-between gap-3">
        <div className="min-w-0 wrap-anywhere">
          <p>{email}</p>
          <p className="text-xs text-muted-foreground">{tr("Task")} <span className="select-all font-mono">{id}</span></p>
        </div>
        <AlertDialog key={grant}>
          <Alert.Trigger asChild>
            <Button variant="outline" size="sm" aria-label={tr("Revoke access for {{0}} to task {{1}}", email, id)}>{tr("Revoke")}</Button>
          </Alert.Trigger>
          <AlertDialogContent className="w-[94vw] wrap-anywhere motion-reduce:animate-none">
            <AlertDialogTitle>{tr("Revoke task access?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {email} {tr("won’t regain access to task")} {id} {tr("when you renew")} {w.name}.
            </AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel>{tr("Cancel")}</AlertDialogCancel>
              <AlertDialogAction destructive onClick={() => revoke(id, grant)}>{tr("Revoke access")}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>)}
    </div>
    {error && <p role="alert" className="px-4 text-destructive">{error}</p>}
  </section>;
}

export default function WorkspaceSetup({ onFree }: { onFree?: () => void }) {
  const tr = useTranslate();
  const { overview, w, plan, pending, busy, error, setError, setPending, run, refresh, checkout, portal, enterWorkspace } = useCloud(true);
  const [route, setRoute] = useState<"home" | "join" | "create">("home");
  const [choice, setChoice] = useState("");
  const joining = route === "join";
  const sandbox = overview?.sandbox;
  const hosted = overview?.hosted;
  const onboarding = hosted ?? sandbox;
  const again = () => run(async () => {
    if (!onboarding && w?.owner && (pending || w.billing)) await request("sync", { workspace: w.id });
    await refresh();
  });
  const choose = (id: string) => {
    setChoice(id);
    if (w?.owner && !w.billing) run(() => checkout(w.id, id));
    else setRoute("create");
  };
  function content() {
    if (!overview) return null;
    const account = `${w?.name} (${overview.user.email ?? overview.user.name})`;
    if (route === "home" && hasHostedDelivery(overview) && w && !w.owner && !plan) return <section className="mx-auto grid max-w-md justify-items-center gap-3 text-center">
      <Users aria-hidden className="size-6 text-muted-foreground" />
      <h2 className="text-lg font-medium">{tr("Tasks shared with you")}</h2>
      <p className="wrap-anywhere text-muted-foreground">{tr("Open a shared thread from")} {w.name}{tr(". The workspace owner pays for machine time and model usage. You don’t need a subscription.")}</p>
      {onFree ? <Button onClick={onFree}>{tr("Continue")}<ArrowRight /></Button> : <Button variant="outline" onClick={again}><RefreshCw />{tr("Refresh")}</Button>}
      {!onFree && hosted?.enrollment && !overview.workspaces.some(item => item.owner) &&
        <Button variant="ghost" onClick={() => { setChoice(""); setRoute("create"); }}>{tr("Create my own workspace")}</Button>}
    </section>;
    if (onboarding && !w && !onboarding.enrollment) return <div className="grid justify-items-center gap-3">
      <p>{tr("Workspace creation is unavailable on this server.")}</p>
      {onFree && <Button onClick={onFree}>{tr("Continue with Free")}<ArrowRight /></Button>}
    </div>;
    if (route !== "home" || (onboarding && !w)) return <form className="mx-auto grid max-w-sm gap-4 text-center" onSubmit={e => {
      e.preventDefault();
      const value = String(new FormData(e.currentTarget).get("value"));
      run(async () => {
        const id = await enterWorkspace(joining, value);
        setRoute("home");
        if (!joining && choice) await checkout(id, choice);
      });
    }}>
      <h1 className="text-center text-2xl font-medium tracking-tight">{joining ? tr("Join a workspace") : tr("Name your workspace")}</h1>
      {sandbox && <p className="text-sm text-pretty text-muted-foreground">{tr("Your workspace starts without a subscription. You can try a plan in the Polar sandbox next.")}</p>}
      {hosted && <p className="text-sm text-pretty text-muted-foreground">{tr("Creating a workspace is free. Choose a paid plan next to run private tasks on Boat.")}</p>}
      <Input required autoFocus name="value" className="h-10" aria-label={joining ? tr("Invite code") : tr("Workspace name")}
        placeholder={joining ? tr("Paste your invite code") : tr("Workspace name")} />
      <Button>{onboarding ? tr("Create workspace") : joining ? tr("Join workspace") : choice ? tr("Continue to checkout") : tr("Choose plan")}</Button>
      {onboarding && onFree && <Button type="button" variant="ghost" onClick={onFree}>{tr("Continue with Free")}<ArrowRight /></Button>}
    </form>;
    if (onboarding && w && plan) {
      const available = Math.max(0, plan.minutes - Math.ceil(w.reserved / 60));
      const project = w.projects.find(p => !p.archived);
      return <section className="mx-auto grid max-w-md justify-items-center gap-4 text-center">
        <CircleCheck aria-hidden className="size-8 stroke-[1.5] text-emerald-600 dark:text-emerald-400" />
        <div className="grid gap-1">
          <h2 className="text-xl font-medium tracking-tight" role="status">{plan.name} {tr("verified")}</h2>
          <p className="wrap-anywhere text-sm text-muted-foreground">{hosted ? w.owner ? tr("{{0}} · ${{1}}/month", account, plan.dollars) : account : tr("{{0}} · Polar sandbox", w.name)}</p>
        </div>
        <div className="grid w-full gap-1 rounded-xl bg-card px-5 py-4 shadow-(--shadow-surface) ring-1 ring-foreground/10">
          <strong className="text-2xl font-medium tracking-tight tabular-nums">{available.toLocaleString("en-US")}</strong>
          <p>{tr("of")} {plan.minutes.toLocaleString("en-US")} {tr("weighted machine minutes available")}</p>
          <p className="mt-1 text-xs text-muted-foreground">{hosted
            ? tr("Private tasks use this allowance. Your agent account covers model usage.")
            : tr("Test allowance only. No real charges or paid machines.")}</p>
        </div>
        {hosted && (project
          ? <p role="status" className="wrap-anywhere">{project.repo} {tr("is ready.")} {overview.macLogins && tr("Choose Cloud in the new thread composer.")}</p>
          : hosted.setup
            ? <NewWorkerTask key={`${overview.user.id}:${w.id}`} w={w} overview={overview} setupOnly />
            : <p className="text-muted-foreground">{tr("Private project setup is unavailable for this workspace.")}</p>)}
        {!onFree && <WorkspaceActions w={w} overview={overview} />}
        <div className="flex flex-wrap justify-center gap-2">
          {w.owner && onboarding.checkout && <Button variant="outline" onClick={() => run(() => portal(w.id))}>{tr("Manage subscription")}</Button>}
          {onFree ? <Button onClick={onFree}>{tr("Continue")}<ArrowRight /></Button> : <Button onClick={again}><RefreshCw />{tr("Refresh")}</Button>}
          {!onFree && !w.owner && hosted?.enrollment && !overview.workspaces.some(item => item.owner) &&
            <Button variant="ghost" onClick={() => { setChoice(""); setRoute("create"); }}>{tr("Create my own workspace")}</Button>}
        </div>
      </section>;
    }
    if (onboarding && (!onboarding.checkout || !w?.owner)) return <div className="grid justify-items-center gap-3">
      <p>{hosted ? tr("Hosted") : tr("Sandbox")} {tr("checkout is unavailable for this workspace.")}</p>
      {onFree && <Button onClick={onFree}>{tr("Continue with Free")}<ArrowRight /></Button>}
    </div>;
    const manage = hosted && w?.owner && w.portalAvailable &&
      <Button variant="outline" onClick={() => run(() => portal(w.id))}>{tr("Manage subscription")}</Button>;
    if (pending && !plan) return <section className="mx-auto grid max-w-md justify-items-center gap-4 text-center">
      <h1 className="text-2xl font-medium tracking-tight">{tr("Finish checkout in your browser")}</h1>
      <p className="text-muted-foreground" role="status">{sandbox
        ? tr("Waiting for Polar to verify your sandbox subscription. Returning to Carbon won’t activate a plan on its own.")
        : hosted ? tr("Waiting for Polar to verify the subscription for {{0}}.", account)
        : tr("We’ll continue once your subscription is active.")}</p>
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => run(() => checkout(pending, choice))}>{tr("Reopen checkout")}</Button>
        <Button onClick={again}><RefreshCw />{tr("Check payment")}</Button>
      </div>
      {manage}
    </section>;
    if (!w || !plan) return <>
      {w?.billing ? <section className="grid justify-items-center gap-4">
        <h1 className="text-2xl font-medium">{tr("Renew")} {w.name}</h1>
        <Button onClick={() => run(() => portal(w.id))}>{tr("Manage subscription")}</Button>
        <Button variant="outline" onClick={again}>{tr("Check subscription")}</Button>
      </section> : <>
        {manage && <div className="mb-3 grid justify-items-center gap-2 text-center">
          <p className="text-sm text-muted-foreground">{tr("No verified plan. Check your existing subscription before starting a new one.")}</p>
          {manage}
        </div>}
        <Plans catalog={overview} choose={choose} account={account} />
      </>}
      <div className="mt-6 text-center">
        {onFree ? <Button type="button" variant="outline" onClick={onFree}>{tr("Continue with Free")}<ArrowRight /></Button> : onboarding ? null
          : <Button variant="outline" onClick={() => { setError(""); setRoute("join"); }}><Users />{tr("Join a workspace")}</Button>}
      </div>
    </>;
    return <div className="flex flex-wrap gap-2">
      <CloudActivity w={w} overview={overview} />
      <Button variant="outline" size="sm" onClick={() => setRoute("join")}>{tr("Join a workspace")}</Button>
      <Button variant="outline" size="sm" onClick={() => { setChoice(""); setRoute("create"); }}>{tr("New workspace")}</Button>
    </div>;
  }
  return <>
    {overview && w && hasHostedDelivery(overview) && overview.workspaces.length > 1 &&
      <div className="mb-4 flex justify-center">
        <SelectField label={tr("Workspace")} value={w.id} disabled={busy} onChange={id => {
          setError(""); setPending(""); setChoice(""); setRoute("home"); selectWorkspace(id);
        }} options={overview.workspaces.map(item => ({
          value: item.id, label: item.owner ? item.name : tr("{{0}} · Shared", item.name),
        }))} />
      </div>}
    {(pending || route !== "home") && <Button className="mb-3" disabled={busy} variant="ghost" size="sm" onClick={() => {
      setError("");
      setPending("");
      setRoute("home");
    }}><ArrowLeft />{tr("Back")}</Button>}
    <fieldset disabled={busy} className="min-w-0">
      {route === "home" && hasHostedDelivery(overview) && w?.owner && !w.plan && !!w.handoffs?.length &&
        <SuspendedHandoffs key={w.id} w={w} run={run} refresh={refresh} />}
      {content()}
    </fieldset>
    {busy && <LoaderCircle aria-label={tr("Working")} className="mx-auto my-2 size-4 animate-spin" />}
    {error && <p role="alert" className="mt-3 text-destructive">{error}</p>}
  </>;
}
