import { useTranslate } from "@/lib/i18n";
import {
  ChevronDown, House, MoreHorizontal, Play, RotateCcw, Square, SquareDashedMousePointer, X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";

import SimulatorAsk from "@/components/simulator/SimulatorAsk";
import SimulatorScreen from "@/components/simulator/SimulatorScreen";
import { MobileOutline18 } from "@/components/icons/nucleo/MobileOutline18";
import Segmented from "@/components/Segmented";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import Spinner from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { appendToDraft } from "@/hooks/useDraft";
import {
  closeSimulator, elapsed, openSimulator, pickBase, runApp, simulatorApps, simulatorBases, simulatorLog, stopRun, useSimulator,
} from "@/lib/simulator";
import { turned, type SimulatorInput } from "@/lib/simulatorInput";
import type { SimulatorStream } from "@/lib/simulatorStream";
import { cn } from "@/lib/utils";
import type { SimulatorApp, SimulatorBase, SimulatorRun } from "@/types/simulator";

/// The browser toolbar's fills, so the two panes read as one set.
const GROUP = "flex h-8 items-center rounded-full bg-foreground/7";
const END_BUTTON = cn(GROUP, "shrink-0 hover:bg-foreground/12 aria-expanded:bg-foreground/12");
const ROUND_BTN = "rounded-full hover:bg-foreground/10 aria-expanded:bg-foreground/10";

/// The iOS simulator of a thread or an Atom: its screen, touched and typed into
/// where it stands, with Run beside it. The device lives on the server the
/// session does, so a thread on another Mac shows that Mac's.
export default function SimulatorPane({ sessionId, active, reveal }: {
  sessionId: string;
  /// On screen. The video stops while it is not.
  active: boolean;
  /// Brings this conversation's composer on screen.
  reveal: () => void;
}) {
  const tr = useTranslate();
  const { state, error: unreachable, connection, retry } = useSimulator(sessionId);
  const [failure, setFailure] = useState<string | null>(null);
  const [dropped, setDropped] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [logs, setLogs] = useState<"app" | "build" | null>(null);
  const [replacing, setReplacing] = useState<SimulatorBase | null>(null);
  const stream = useRef<SimulatorStream | null>(null);
  const { apps, readApps } = useApps(sessionId, active && !!state && !state.unsupported);
  const [picked, setPicked] = useState<string | null>(null);
  const app = apps?.find((a) => a.id === picked) ?? apps?.find((a) => a.selected) ?? apps?.[0] ?? null;

  const attempt = useCallback((action: Promise<unknown>) => {
    setFailure(null);
    action.catch((why) => setFailure(String(why)));
  }, []);
  const send = (input: SimulatorInput) => stream.current?.send(input);
  const closeAsk = useCallback(() => setAsking(false), []);

  const phase = state?.phase ?? "off";
  const live = phase === "on" || phase === "booting";
  useEffect(() => {
    if (!live) {
      setAsking(false);
      setDropped(null);
    }
  }, [live]);
  useEffect(() => setDropped(null), [connection]);

  if (!state || state.unsupported) {
    return (
      <Blank>
        {state?.unsupported ?? unreachable ?? <Waiting>{tr("Looking for the simulator…")}</Waiting>}
        {!state && unreachable && <Button variant="outline" size="sm" onClick={retry}>{tr("Try again")}</Button>}
      </Blank>
    );
  }

  const run = (id: string | null) => {
    setPicked(id);
    attempt(runApp(sessionId, id));
  };
  const working = state.run.phase === "working";
  const stoppable = working || state.run.phase === "running" || state.run.again;
  const replace = (base: SimulatorBase) => {
    if (state.device) setReplacing(base);
    else attempt(pickBase(sessionId, base.id));
  };

  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border bg-card px-2 py-1.5">
        <div className="flex flex-1 basis-0 items-center gap-1.5">
          <div className={cn(GROUP, "shrink-0")}>
            <Tip label={app ? tr("Build and open {{0}}", app.name) : tr("Build and open the app")}>
              <button
                type="button"
                className="flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-sm font-medium whitespace-nowrap outline-none select-none hover:bg-foreground/10 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
                disabled={working}
                onClick={() => run(app?.id ?? null)}
              >
                <Play className="size-3.5 shrink-0 fill-current" />
                {state.run.phase === "running" ? tr("Run again") : tr("Run")}
              </button>
            </Tip>
            {(apps?.length ?? 0) > 1 && (
              <AppMenu apps={apps!} picked={app?.id ?? ""} disabled={working} onOpen={readApps} onPick={run} />
            )}
            <Tip label={state.run.again && !working ? tr("Stop, and stop running it after each change") : tr("Stop")}>
              <Button variant="ghost" size="icon-sm" className={cn(ROUND_BTN, "mr-0.5")} aria-label={tr("Stop")}
                disabled={!stoppable} onClick={() => attempt(stopRun(sessionId))}>
                <Square className="size-3 fill-current" />
              </Button>
            </Tip>
          </div>
          <Tip label={asking ? tr("Stop annotating") : tr("Click or drag on the screen to annotate it")}>
            <button
              type="button"
              aria-label={tr("Ask")}
              aria-pressed={asking}
              disabled={phase !== "on"}
              className={cn(
                GROUP,
                "shrink-0 cursor-pointer justify-center gap-1.5 px-3 text-sm font-medium outline-none select-none hover:bg-foreground/12 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 @max-md:w-8 @max-md:px-0",
                asking && "bg-primary/15 text-primary hover:bg-primary/20",
              )}
              onClick={() => setAsking(!asking)}
            >
              <SquareDashedMousePointer className="pointer-events-none size-4 shrink-0" />
              <span className="@max-md:hidden">{tr("Ask")}</span>
            </button>
          </Tip>
        </div>
        {state.device && (
          <DeviceMenu sessionId={sessionId} label={state.device.model} system={state.device.system}
            disabled={working || phase === "creating"} onPick={replace} />
        )}
        <div className="flex flex-1 basis-0 items-center justify-end gap-1.5">
          <div className={cn(GROUP, "shrink-0 px-0.5")}>
            <Tip label={tr("Home")}>
              <Button variant="ghost" size="icon-sm" className={ROUND_BTN} aria-label={tr("Home")} disabled={!live || asking}
                onClick={() => send({ op: "button", name: "home" })}>
                <House className="size-3.5" />
              </Button>
            </Tip>
            <Tip label={tr("Rotate")}>
              <Button variant="ghost" size="icon-sm" className={ROUND_BTN} aria-label={tr("Rotate")} disabled={!live || asking}
                onClick={() => send({ op: "rotate", orientation: turned(state.orientation) })}>
                <RotateCcw className="size-3.5" />
              </Button>
            </Tip>
          </div>
          <DropdownMenu>
            <Tip label={tr("More")}>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className={END_BUTTON} aria-label={tr("More")}>
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
            </Tip>
            <DropdownMenuContent align="end" className="w-auto min-w-48">
              <DropdownMenuItem onSelect={() => setLogs("app")}>{tr("Show logs")}</DropdownMenuItem>
              <DropdownMenuSeparator />
              {([["app-switcher", "App switcher"], ["lock", "Lock"], ["siri", "Siri"], ["keyboard", "Show or hide the keyboard"]] as const)
                .map(([name, label]) => (
                  <DropdownMenuItem key={name} disabled={!live || asking} onSelect={() => send({ op: "button", name })}>
                    {label}
                  </DropdownMenuItem>
                ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={!live} onSelect={() => attempt(closeSimulator(sessionId))}>{tr("Shut down")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <RunStrip key={state.run.started ?? 0} run={state.run} onLog={() => setLogs("build")}
        onFix={(error) => {
          appendToDraft(sessionId, `Running the app on the iOS simulator failed. Fix it:\n\n${error}`);
          reveal();
        }} />
      {failure && (
        <div role="alert" className="flex items-start gap-2 border-b border-border px-3 py-1.5 text-ui text-destructive">
          <p className="min-w-0 flex-1 break-words">{failure}</p>
          <Button variant="ghost" size="icon-xs" aria-label={tr("Dismiss")} onClick={() => setFailure(null)}><X /></Button>
        </div>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 p-4">
        {live && dropped ? (
          <Blank>
            {dropped}
            <Button variant="outline" size="sm" onClick={() => setDropped(null)}>{tr("Try again")}</Button>
          </Blank>
        ) : live && !active ? null : live && asking ? (
          <SimulatorAsk sessionId={sessionId} onClose={closeAsk}
            onSent={() => { closeAsk(); reveal(); }}
            onError={(why) => { closeAsk(); setFailure(why); }} />
        ) : live ? (
          <SimulatorScreen key={connection} sessionId={sessionId} orientation={state.orientation} stream={stream} onError={setDropped} />
        ) : phase === "creating" ? (
          <Blank><Waiting>{tr("Making a simulator for this conversation…")}</Waiting></Blank>
        ) : (
          <Start sessionId={sessionId} apps={apps} app={app} made={!!state.device} error={phase === "failed" ? state.error : null}
            run={() => run(app?.id ?? null)} open={() => attempt(openSimulator(sessionId))} onPick={replace} />
        )}
      </div>

      {logs && <Logs sessionId={sessionId} active={active} which={logs} onWhich={setLogs} onClose={() => setLogs(null)} />}

      <AlertDialog open={!!replacing} onOpenChange={(open) => { if (!open) setReplacing(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tr("Replace this simulator?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {tr("This conversation gets")} {replacing?.id ? tr("a copy of {{0}}", replacing.name) : tr("a new {{0}}", replacing?.name.replace(/^New /, ""))}{tr(", and the apps and data on the one it has now are deleted. New conversations in this project start from the same one.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tr("Cancel")}</AlertDialogCancel>
            <AlertDialogAction destructive onClick={() => replacing && attempt(pickBase(sessionId, replacing.id))}>{tr("Replace")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function Tip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

function Blank({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-3 p-4 text-center text-ui text-balance break-words text-muted-foreground">
      {children}
    </div>
  );
}

function Waiting({ children }: { children: ReactNode }) {
  return <span role="status" className="flex items-center gap-2"><Spinner className="size-3.5 shrink-0" />{children}</span>;
}

/// The apps this checkout can run, read when the pane is first shown and again
/// each time the list is opened.
function useApps(sessionId: string, when: boolean) {
  const [read, setRead] = useState<{ sessionId: string; apps: SimulatorApp[] } | null>(null);
  const readApps = useCallback(() => {
    simulatorApps(sessionId).then((apps) => setRead({ sessionId, apps }), () => {});
  }, [sessionId]);
  useEffect(() => { if (when) readApps(); }, [when, readApps]);
  return { apps: read?.sessionId === sessionId ? read.apps : null, readApps };
}

function AppMenu({ apps, picked, disabled, onOpen, onPick }: {
  apps: SimulatorApp[];
  picked: string;
  disabled: boolean;
  onOpen: () => void;
  onPick: (id: string) => void;
}) {
  const tr = useTranslate();
  return (
    <DropdownMenu onOpenChange={(open) => { if (open) onOpen(); }}>
      <Tip label={tr("Pick an app")}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-xs" className={ROUND_BTN} aria-label={tr("Pick an app")} disabled={disabled}>
            <ChevronDown className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent className="w-auto max-w-80 min-w-56">
        <DropdownMenuRadioGroup value={picked} onValueChange={onPick}>
          {apps.map((app) => <Choice key={app.id} value={app.id} name={app.name} detail={app.detail} />)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Choice({ value, name, detail, disabled }: { value: string; name: string; detail: string; disabled?: boolean }) {
  return (
    <DropdownMenuRadioItem value={value} disabled={disabled}>
      <span className="flex min-w-0 flex-col">
        <span className="truncate">{name}</span>
        <span className="truncate text-ui text-muted-foreground">{detail}</span>
      </span>
    </DropdownMenuRadioItem>
  );
}

/// The simulators a new one can be a copy of, read when the list is opened.
function BaseChoices({ sessionId, onPick }: { sessionId: string; onPick: (base: SimulatorBase) => void }) {
  const tr = useTranslate();
  const [bases, setBases] = useState<SimulatorBase[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    simulatorBases(sessionId).then((next) => live && setBases(next), (why) => live && setError(String(why)));
    return () => { live = false; };
  }, [sessionId]);
  if (error) return <p className="px-2 py-1 text-ui text-destructive">{error}</p>;
  if (!bases) return <p className="px-2 py-1 text-ui text-muted-foreground"><Waiting>{tr("Reading Xcode's simulators…")}</Waiting></p>;
  return (
    <DropdownMenuRadioGroup value={bases.find((b) => b.selected)?.id ?? ""}
      onValueChange={(id) => { const base = bases.find((b) => b.id === id); if (base) onPick(base); }}>
      {/* Xcode copies only a simulator that is off. */}
      {bases.map((base) => (
        <Choice key={base.id} value={base.id} name={base.name} disabled={base.running}
          detail={base.running ? tr("{{0}} · shut it down to copy it", base.detail) : base.detail} />
      ))}
    </DropdownMenuRadioGroup>
  );
}

function DeviceMenu({ sessionId, label, system, disabled, onPick }: {
  sessionId: string;
  label: string;
  system: string;
  disabled: boolean;
  onPick: (base: SimulatorBase) => void;
}) {
  const tr = useTranslate();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className={cn(ROUND_BTN, "h-8 min-w-0 shrink gap-1 px-2.5 font-normal @max-sm:hidden")} disabled={disabled}>
          <span className="truncate">{label}</span>
          <span className="shrink-0 text-muted-foreground @max-xl:hidden">{system}</span>
          <ChevronDown className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="center" className="w-auto max-w-80 min-w-64">
        <DropdownMenuLabel>{tr("Start from")}</DropdownMenuLabel>
        <BaseChoices sessionId={sessionId} onPick={onPick} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/// The pane with no simulator running.
function Start({ sessionId, apps, app, made, error, run, open, onPick }: {
  sessionId: string;
  apps: SimulatorApp[] | null;
  app: SimulatorApp | null;
  /// This conversation has one already, switched off.
  made: boolean;
  error: string | null;
  run: () => void;
  open: () => void;
  onPick: (base: SimulatorBase) => void;
}) {
  const tr = useTranslate();
  return (
    <Blank>
      <MobileOutline18 aria-hidden className="size-8" strokeWidth={1} />
      {error
        ? <p role="alert" className="max-w-md text-destructive">{error}</p>
        : <p className="max-w-sm">
            {app ? tr("Build {{0}} and use it here. It runs again each time the agent changes the code.", app.name)
              : apps ? tr("No iOS app was found in this folder. You can still open the simulator.")
              : tr("An iPhone of this conversation's own, to run your app on.")}
          </p>}
      <div className="flex items-center gap-2">
        {app && <Button size="sm" onClick={run}><Play className="size-3.5 fill-current" />{tr("Run")} {app.name}</Button>}
        <Button variant="outline" size="sm" onClick={open}>{error ? tr("Try again") : tr("Open simulator")}</Button>
      </div>
      {!made && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="text-muted-foreground">{tr("Start from another simulator")}<ChevronDown className="size-3.5" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center" className="w-auto max-w-80 min-w-64">
            <BaseChoices sessionId={sessionId} onPick={onPick} />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </Blank>
  );
}

/// What a run is doing, or why it failed. Keyed by the run, so putting one
/// failure away never hides the next.
function RunStrip({ run, onLog, onFix }: { run: SimulatorRun; onLog: () => void; onFix: (error: string) => void }) {
  const tr = useTranslate();
  const [dismissed, setDismissed] = useState(false);
  const now = useNow(run.phase === "working");
  if (run.phase === "working") {
    return (
      <Strip>
        <Spinner className="size-3.5 shrink-0" />
        <span role="status" className="min-w-0 truncate">{run.step ?? tr("Starting")}…</span>
        {run.app && <span className="min-w-0 truncate text-muted-foreground">{run.app}</span>}
        {run.started && <span className="shrink-0 text-muted-foreground tabular-nums">{elapsed(run.started, now)}</span>}
        <Button variant="ghost" size="xs" className="ml-auto" onClick={onLog}>{tr("Show log")}</Button>
      </Strip>
    );
  }
  if (run.phase !== "failed" || dismissed) return null;
  const error = run.error ?? "The run failed.";
  return (
    <div role="alert" className="flex shrink-0 flex-col gap-1.5 border-b border-border px-3 py-2 text-ui">
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate font-medium text-destructive">{run.app ? tr("{{0}} did not run", run.app) : tr("The app did not run")}</span>
        <Button variant="outline" size="xs" onClick={() => onFix(error)}>{tr("Ask to fix")}</Button>
        <Button variant="ghost" size="xs" onClick={onLog}>{tr("Show log")}</Button>
        <Button variant="ghost" size="icon-xs" aria-label={tr("Dismiss")} onClick={() => setDismissed(true)}><X /></Button>
      </div>
      <pre className="max-h-32 overflow-auto font-mono text-[0.92em] break-words whitespace-pre-wrap text-muted-foreground select-text">{error}</pre>
    </div>
  );
}

const Strip = (props: ComponentProps<"div">) =>
  <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-3 text-ui" {...props} />;

function useNow(ticking: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

const LOG_EVERY = 1500;

/// The running app's output, or the last build's, under the screen.
function Logs({ sessionId, active, which, onWhich, onClose }: {
  sessionId: string;
  active: boolean;
  which: "app" | "build";
  onWhich: (which: "app" | "build") => void;
  onClose: () => void;
}) {
  const tr = useTranslate();
  const [read, setRead] = useState<{ which: string; text: string } | null>(null);
  const body = useRef<HTMLPreElement>(null);
  // Follows the end until the reader scrolls up to read something.
  const following = useRef(true);
  useEffect(() => {
    if (!active) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => void simulatorLog(sessionId, which === "build")
      .catch((why) => String(why))
      .then((text) => {
        if (!live) return;
        setRead((was) => was?.which === which && was.text === text ? was : { which, text });
        timer = setTimeout(next, LOG_EVERY);
      });
    following.current = true;
    next();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [sessionId, active, which]);
  useEffect(() => {
    if (following.current && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [read]);
  const text = read?.which === which ? read.text : null;
  return (
    <section aria-label={tr("Logs")} className="flex h-56 max-h-1/2 shrink-0 flex-col border-t border-border bg-card">
      <div className="flex shrink-0 items-center justify-between px-2 py-1.5">
        <Segmented label={tr("Log")} value={which} onPick={onWhich}
          options={[{ value: "app", label: tr("App") }, { value: "build", label: tr("Build") }]} />
        <Button variant="ghost" size="icon-xs" aria-label={tr("Close logs")} onClick={onClose}><X /></Button>
      </div>
      <pre
        ref={body}
        onScroll={({ currentTarget: at }) => { following.current = at.scrollHeight - at.scrollTop - at.clientHeight < 24; }}
        className="min-h-0 flex-1 overflow-auto px-3 pb-2 font-mono text-[0.92em] text-ui break-words whitespace-pre-wrap select-text"
      >
        {text || <span className="text-muted-foreground">{text === null ? tr("Reading…") : tr("Nothing yet.")}</span>}
      </pre>
    </section>
  );
}
