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
import { ManageLogins } from "./HostedLogins";
import { CloudActivity } from "./CloudActivity";
import { hasPendingTask, NewWorkerTask } from "./WorkerComposer";
import { useCloud, type Run } from "./useCloud";

function PrivateWorkflows({ w, overview }: { w: Workspace; overview: Overview }) {
  const [view, setView] = useState<"automations" | "reviews">();
  return <>
    <NewWorkerTask w={w} overview={overview} atom />
    <Button variant="ghost" size="sm" onClick={() => setView("automations")}>
      <CalendarClock />Automations
    </Button>
    <Button variant="ghost" size="sm" onClick={() => setView("reviews")}>
      <GitPullRequest />Private reviews
    </Button>
    <Dialog open={!!view} onOpenChange={show => { if (!show) setView(undefined); }}>
      {view === "automations" && <Schedules w={w} overview={overview} />}
      {view === "reviews" && <DialogContent className="max-h-[90dvh] w-[92vw] max-w-xl grid-cols-[minmax(0,1fr)] gap-3 overflow-auto text-ui motion-reduce:animate-none">
        <div className="grid gap-1 pe-6">
          <DialogTitle>Private reviews</DialogTitle>
          <DialogDescription>Read pull requests with your GitHub connection. Findings stay in Carbon.</DialogDescription>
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
    {overview.privateTasks && (hasPendingTask(overview, w.id) || !overview.hosted || (!overview.macLogins && hasProject)) &&
      <NewWorkerTask w={w} overview={overview} />}
    {hasPrivateWorkflows(overview) && <PrivateWorkflows w={w} overview={overview} />}
    <CloudActivity w={w} overview={overview} />
  </div>;
}

function SuspendedHandoffs({ w, run, refresh }: { w: Workspace; run: Run; refresh: () => Promise<void> }) {
  const [error, setError] = useState("");
  const revoke = (id: string, grant: string) => run(async () => {
    setError("");
    try {
      await request("team/revoke", { workspace: w.id, id, grant });
    } catch {
      setError("Couldn’t confirm revocation. Review the list before renewing.");
    }
    await refresh();
  });
  return <section className="settings-section mb-6 text-left text-ui">
    <header>
      <h2>Shared tasks</h2>
      <p className="text-muted-foreground">Teammate access is suspended. It may return when you renew unless you revoke it.</p>
    </header>
    <div className="settings-card settings-rows">
      {w.handoffs?.map(({ id, grant, email }) => <div key={id} className="flex items-center justify-between gap-3">
        <div className="min-w-0 wrap-anywhere">
          <p>{email}</p>
          <p className="text-xs text-muted-foreground">Task <span className="select-all font-mono">{id}</span></p>
        </div>
        <AlertDialog key={grant}>
          <Alert.Trigger asChild>
            <Button variant="outline" size="sm" aria-label={`Revoke access for ${email} to task ${id}`}>Revoke</Button>
          </Alert.Trigger>
          <AlertDialogContent className="w-[94vw] wrap-anywhere motion-reduce:animate-none">
            <AlertDialogTitle>Revoke task access?</AlertDialogTitle>
            <AlertDialogDescription>
              {email} won’t regain access to task {id} when you renew {w.name}.
            </AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction destructive onClick={() => revoke(id, grant)}>Revoke access</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>)}
    </div>
    {error && <p role="alert" className="px-4 text-destructive">{error}</p>}
  </section>;
}

export default function WorkspaceSetup({ onFree }: { onFree?: () => void }) {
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
    if (route === "home" && hasHostedDelivery(overview) && w && !w.owner) return <section className="mx-auto grid max-w-md justify-items-center gap-3 text-center">
      <Users aria-hidden className="size-6 text-muted-foreground" />
      <h2 className="text-lg font-medium">Tasks shared with you</h2>
      <p className="wrap-anywhere text-muted-foreground">Open a shared thread from {w.name}. The workspace owner pays for machine time and model usage. You don’t need a subscription.</p>
      {onFree ? <Button onClick={onFree}>Continue<ArrowRight /></Button> : <Button variant="outline" onClick={again}><RefreshCw />Refresh</Button>}
      {!onFree && hosted?.enrollment && !overview.workspaces.some(item => item.owner) &&
        <Button variant="ghost" onClick={() => { setChoice(""); setRoute("create"); }}>Create my own workspace</Button>}
    </section>;
    if (onboarding && !w && !onboarding.enrollment) return <div className="grid justify-items-center gap-3">
      <p>Workspace creation is unavailable on this server.</p>
      {onFree && <Button onClick={onFree}>Continue with Free<ArrowRight /></Button>}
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
      <h1 className="text-center text-2xl font-medium tracking-tight">{joining ? "Join a workspace" : "Name your workspace"}</h1>
      {sandbox && <p className="text-sm text-pretty text-muted-foreground">Your workspace starts without a subscription. You can try a plan in the Polar sandbox next.</p>}
      {hosted && <p className="text-sm text-pretty text-muted-foreground">Creating a workspace is free. Choose a paid plan next to run private tasks on Boat.</p>}
      <Input required autoFocus name="value" className="h-10" aria-label={joining ? "Invite code" : "Workspace name"}
        placeholder={joining ? "Paste your invite code" : "Workspace name"} />
      <Button>{onboarding ? "Create workspace" : joining ? "Join workspace" : choice ? "Continue to checkout" : "Choose plan"}</Button>
      {onboarding && onFree && <Button type="button" variant="ghost" onClick={onFree}>Continue with Free<ArrowRight /></Button>}
    </form>;
    if (onboarding && w && plan) {
      const available = Math.max(0, plan.minutes - Math.ceil(w.reserved / 60));
      const project = w.projects.find(p => !p.archived);
      return <section className="mx-auto grid max-w-md justify-items-center gap-4 text-center">
        <CircleCheck aria-hidden className="size-8 stroke-[1.5] text-emerald-600 dark:text-emerald-400" />
        <div className="grid gap-1">
          <h2 className="text-xl font-medium tracking-tight" role="status">{plan.name} verified</h2>
          <p className="wrap-anywhere text-sm text-muted-foreground">{hosted ? `${account} · $${plan.dollars}/month` : `${w.name} · Polar sandbox`}</p>
        </div>
        <div className="grid w-full gap-1 rounded-xl bg-card px-5 py-4 shadow-(--shadow-surface) ring-1 ring-foreground/10">
          <strong className="text-2xl font-medium tracking-tight tabular-nums">{available.toLocaleString("en-US")}</strong>
          <p>of {plan.minutes.toLocaleString("en-US")} weighted machine minutes available</p>
          <p className="mt-1 text-xs text-muted-foreground">{hosted
            ? "Private tasks use this allowance. Your agent account covers model usage."
            : "Test allowance only. No real charges or paid machines."}</p>
        </div>
        {hosted && (project
          ? <p role="status" className="wrap-anywhere">{project.repo} is ready. {overview.macLogins && "Choose Cloud in the new thread composer."}</p>
          : w.owner && hosted.setup
            ? <NewWorkerTask key={`${overview.user.id}:${w.id}`} w={w} overview={overview} setupOnly />
            : <p className="text-muted-foreground">Private project setup is unavailable for this workspace.</p>)}
        {!onFree && <WorkspaceActions w={w} overview={overview} />}
        <div className="flex flex-wrap justify-center gap-2">
          {w.owner && overview.macLogins && hosted?.setup && <ManageLogins key={w.id} overview={overview} workspace={w.id} />}
          {w.owner && onboarding.checkout && <Button variant="outline" onClick={() => run(() => portal(w.id))}>Manage subscription</Button>}
          {onFree ? <Button onClick={onFree}>Continue<ArrowRight /></Button> : <Button onClick={again}><RefreshCw />Refresh</Button>}
        </div>
      </section>;
    }
    if (onboarding && (!onboarding.checkout || !w?.owner)) return <div className="grid justify-items-center gap-3">
      <p>{hosted ? "Hosted" : "Sandbox"} checkout is unavailable for this workspace.</p>
      {onFree && <Button onClick={onFree}>Continue with Free<ArrowRight /></Button>}
    </div>;
    const manage = hosted && w?.owner && w.portalAvailable &&
      <Button variant="outline" onClick={() => run(() => portal(w.id))}>Manage subscription</Button>;
    if (pending && !plan) return <section className="mx-auto grid max-w-md justify-items-center gap-4 text-center">
      <h1 className="text-2xl font-medium tracking-tight">Finish checkout in your browser</h1>
      <p className="text-muted-foreground" role="status">{sandbox
        ? "Waiting for Polar to verify your sandbox subscription. Returning to Carbon won’t activate a plan on its own."
        : hosted ? `Waiting for Polar to verify the subscription for ${account}.`
        : "We’ll continue once your subscription is active."}</p>
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => run(() => checkout(pending, choice))}>Reopen checkout</Button>
        <Button onClick={again}><RefreshCw />Check payment</Button>
      </div>
      {manage}
    </section>;
    if (!w || !plan) return <>
      {w?.billing ? <section className="grid justify-items-center gap-4">
        <h1 className="text-2xl font-medium">Renew {w.name}</h1>
        <Button onClick={() => run(() => portal(w.id))}>Manage subscription</Button>
        <Button variant="outline" onClick={again}>Check subscription</Button>
      </section> : <>
        {manage && <div className="mb-3 grid justify-items-center gap-2 text-center">
          <p className="text-sm text-muted-foreground">No verified plan. Check your existing subscription before starting a new one.</p>
          {manage}
        </div>}
        <Plans catalog={overview} choose={choose} account={account} />
      </>}
      <div className="mt-6 text-center">
        {onFree ? <Button type="button" variant="outline" onClick={onFree}>Continue with Free<ArrowRight /></Button> : onboarding ? null
          : <Button variant="outline" onClick={() => { setError(""); setRoute("join"); }}><Users />Join a workspace</Button>}
      </div>
    </>;
    return <div className="flex flex-wrap gap-2">
      <CloudActivity w={w} overview={overview} />
      <Button variant="outline" size="sm" onClick={() => setRoute("join")}>Join a workspace</Button>
      <Button variant="outline" size="sm" onClick={() => { setChoice(""); setRoute("create"); }}>New workspace</Button>
    </div>;
  }
  return <>
    {overview && w && hasHostedDelivery(overview) && overview.workspaces.length > 1 &&
      <div className="mb-4 flex justify-center">
        <SelectField label="Workspace" value={w.id} disabled={busy} onChange={id => {
          setError(""); setPending(""); setChoice(""); setRoute("home"); selectWorkspace(id);
        }} options={overview.workspaces.map(item => ({
          value: item.id, label: item.owner ? item.name : `${item.name} · Shared`,
        }))} />
      </div>}
    {(pending || route !== "home") && <Button className="mb-3" disabled={busy} variant="ghost" size="sm" onClick={() => {
      setError("");
      setPending("");
      setRoute("home");
    }}><ArrowLeft />Back</Button>}
    <fieldset disabled={busy} className="min-w-0">
      {route === "home" && hasHostedDelivery(overview) && w?.owner && !w.plan && !!w.handoffs?.length &&
        <SuspendedHandoffs key={w.id} w={w} run={run} refresh={refresh} />}
      {content()}
    </fieldset>
    {busy && <LoaderCircle aria-label="Working" className="mx-auto my-2 size-4 animate-spin" />}
    {error && <p role="alert" className="mt-3 text-destructive">{error}</p>}
  </>;
}
