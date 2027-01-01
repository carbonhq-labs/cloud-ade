import { useTranslate } from "@/lib/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { useCloudAccount } from "@/lib/workspaceCloud";
import { Dialog } from "@/components/ui/dialog";
import { AutomationBrowser, AutomationTab, useAutomationBrowser } from "./AutomationBrowser";
import { automationStatus, filterAutomations } from "./filters";
import { Mark } from "./TriggerMark";
import type { Template } from "./templates";
import { external, Schedules, SharedAutomations } from "@/components/cloud/SharedAutomations";
import { useEnabledAgents } from "@/hooks/useEnabledAgents";
import { Pencil, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { AutomationRuns, ResultLabel } from "./AutomationRuns";
import { honoursMode } from "@/lib/permission";
import { serverName, useServers } from "@/lib/servers";
import { displayPath, invoke, LOCAL, serverOfPath } from "@/lib/transport";
import type { Project } from "@/types/events";
import { SelectField } from "@/components/ui/select-field";
import AutomationEditor from "./AutomationEditor";
import {
  pausedNote,
  QUEUE_CAP,
  stamp,
  type Automation,
  type Inventory,
  type Prefill,
  type Run,
} from "./types";

/// What a Board automation is doing now, in a line.
function boardNow(a: Automation) {
  const board = a.spec.board!;
  const live = a.live;
  const queued = a.board?.queue.length ?? 0;
  const waiting = queued ? ` · ${queued} waiting` : "";
  if (!a.enabled) return a.pausedFor ? pausedNote(a.pausedFor.channel) : "Paused";
  switch (live?.state) {
    case "following":
      return `Listening on ${board.channel}${waiting}`;
    case "waiting":
      return `Waiting for tasks in ${board.channel}`;
    case "working":
      return "Working on a task";
    case "off":
      return "Waiting. Board is off in Settings → Experiments.";
    case "error":
      return `Board: ${live.detail ?? "not answering"}. Retrying.`;
    case "disconnected":
      return live.detail ?? "Board is not connected.";
    default:
      return `Starting${waiting}`;
  }
}

type PageProps = {
  viewsHost: HTMLDivElement | null;
  alignX: number;
  server: string;
  projects: Project[];
  scoped: boolean;
  onSession: (id: string, server: string) => void;
  /// "Automate this session": opens the editor filled in, on the session's machine.
  prefill?: (Prefill & { server: string }) | null;
  /// The prefilled editor closed, saved or not.
  onPrefillDone?: () => void;
};

export default function AutomationsPage(props: PageProps) {
  const [server, setServer] = useState(props.prefill?.server ?? props.server);
  const prefillServer = props.prefill?.server;
  useEffect(() => {
    if (prefillServer) setServer(prefillServer);
  }, [prefillServer]);
  return <AutomationList key={server} {...props} server={server} onServer={setServer} />;
}

function AutomationList({
  viewsHost, alignX,
  server,
  projects,
  scoped,
  onServer,
  onSession,
  prefill,
  onPrefillDone,
}: PageProps & { onServer: (id: string) => void }) {
  const tr = useTranslate();
  const remotes = useServers();
  const page = useRef<HTMLDivElement>(null);
  const browser = useAutomationBrowser("All automations");
  const { filters, sorted } = browser;
  const [template, setTemplate] = useState<Template>();
  const { w, overview, ready } = useCloudAccount();
  const connected = ready && w && overview && overview.compute !== false && !overview.demo && external(overview);
  const [inventory, setInventory] = useState<Inventory>();
  const [selected, setSelected] = useState<string | null>(null);
  const [editor, setEditor] = useState<Automation | "new" | null>(prefill ? "new" : null);
  useEffect(() => {
    if (prefill) { setTemplate(undefined); setEditor("new"); }
  }, [prefill]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ automationId: string; message: string }>();
  const [loadError, setLoadError] = useState("");
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const read = ++generation.current;
    try {
      const inventory = await invoke<Inventory>("list_automations", {}, server);
      if (generation.current === read) {
        setInventory(inventory);
        setSelected((id) => id && !inventory.automations.some((a) => a.id === id) ? null : id);
        setLoadError("");
      }
    } catch (e) {
      if (generation.current === read) setLoadError(String(e));
    }
  }, [server]);
  useEffect(() => {
    let current = true;
    let timer: number;
    const poll = async () => {
      await refresh();
      if (current) timer = window.setTimeout(poll, 2500);
    };
    void poll();
    return () => {
      current = false;
      generation.current++;
      window.clearTimeout(timer);
    };
  }, [refresh]);
  async function action(command: string, id: string, extra?: Record<string, unknown>) {
    if (!selected || busy) return;
    setBusy(true);
    setFailure(undefined);
    try {
      await invoke(command, { id, ...extra }, server);
      await refresh();
    } catch (e) {
      setFailure({ automationId: selected, message: String(e) });
    } finally {
      setBusy(false);
    }
  }
  const agents = useEnabledAgents(server);
  const available = agents.filter((h) => honoursMode(h, "manual"));
  const attached = projects.filter((p) => serverOfPath(p.path) === server);
  const create = () => {
    setTemplate(undefined);
    setEditor("new");
  };
  const options = attached.map((p) => ({ name: p.name, path: displayPath(p.path) }));
  const current = inventory?.automations.find((a) => a.id === selected && (!scoped || options.some((p) => p.path === a.spec.project)));
  const back = () => {
    setSelected(null);
    setEditor(null);
    onPrefillDone?.();
  };
  if (editor || current)
    return (
      <AutomationEditor
        key={editor === "new" ? "new" : editor ? "edit" : "detail"}
        viewsHost={viewsHost}
        alignX={alignX}
        template={editor === "new" && template?.source === "Schedule" ? template : undefined}
        automation={editor === "new" ? null : editor ?? current ?? null}
        onBack={back}
        detail={!editor && current && inventory ? (
          <AutomationDetail
            automation={current}
            runs={inventory.runs.filter((r) => r.automationId === current.id).reverse()}
            server={server}
            error={failure?.automationId === current.id ? failure.message : loadError}
            busy={busy}
            action={action}
            onEdit={() => setEditor(current)}
            onSession={(id) => onSession(id, server)}
          />
        ) : undefined}
        prefill={editor === "new" ? prefill : null}
        server={server}
        projects={attached}
        agents={available}
        onClose={editor && editor !== "new" ? () => setEditor(null) : back}
        onSaved={async (id) => {
          // A failed refresh must not let Edit reopen the pre-save prompt.
          setInventory(undefined);
          setFailure(undefined);
          await refresh();
          if (editor === "new") {
            browser.setFilters({ view: "All automations", query: "" });
            browser.setSearch(false);
          }
          setSelected(id);
          setEditor(null);
          onPrefillDone?.();
        }}
      />
    );
  const latestRuns = new Map(inventory?.runs.map((run) => [run.automationId, run]));
  const automations = inventory && filterAutomations(inventory.automations, filters, options, scoped);
  if (sorted) automations?.sort((a, b) => a.spec.name.localeCompare(b.spec.name));
  return (
    <>
      <AutomationTab {...{ viewsHost, alignX, page, create }} title={tr("Automations")} />
      <AutomationBrowser
        page={page}
        state={browser}
        projects={options}
        create={create}
        available={(t) =>
          t.source === "Schedule" || (!!connected && (t.source === "Webhook" || (t.source === "Slack" && !overview?.hosted)))
        }
        choose={(t) => {
          setTemplate(t);
          if (t.source === "Schedule") setEditor("new");
        }}
        actions={
          <>
            <SharedAutomations />
            {remotes.length > 0 && (
              <SelectField
                label={tr("Machine")}
                className="max-w-52"
                value={server}
                onChange={onServer}
                options={[
                  { value: LOCAL, label: serverName(LOCAL) },
                  ...remotes.map((s) => ({ value: s.id, label: s.name, disabled: s.status !== "connected" })),
                ]}
              />
            )}
          </>
        }
      >
        {(failure || loadError) && (
          <p role="alert" className="mb-4 text-ui text-destructive">
            {failure?.message || loadError}
          </p>
        )}
        {!automations?.length && !loadError && (
          <p className="grid h-40 place-items-center text-muted-foreground">
            {!inventory
              ? tr("Loading automations…")
              : filters.view !== "All automations" || filters.query || filters.status || filters.source || filters.project
                ? tr("No automations match these filters")
                : tr("No automations yet")}
          </p>
        )}
        <div className="my-4 grid gap-0.5 empty:hidden">
          {automations?.map((a) => {
            const { spec } = a;
            const schedule = spec.schedule;
            const project = attached.find((p) => displayPath(p.path) === spec.project)?.name ?? spec.project;
            const lastRun = latestRuns.get(a.id);
            const board = spec.board;
            const next = board
              ? boardNow(a)
              : !a.enabled
                ? "Paused"
                : a.nextRun
                  ? "Next · " + stamp(a.nextRun, schedule.timezone)
                  : "Schedule finished";
            return (
              <button key={a.id} type="button" className="auto-row min-w-0" onClick={() => setSelected(a.id)}>
                <Mark source={board ? "Board" : "Schedule"} />
                <strong>{spec.name}</strong>
                <span className="truncate">
                  {project} · {next}
                  {!board && a.enabled && a.nextRun && " · " + schedule.timezone}
                </span>
                <span className="ml-auto">
                  <ResultLabel run={lastRun} />
                </span>
                <span className="auto-badge">{automationStatus(a)}</span>
              </button>
            );
          })}
        </div>
      </AutomationBrowser>
      {connected &&
        w &&
        overview &&
        template &&
        (template.source === "Webhook" || (template.source === "Slack" && !overview.hosted)) && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) setTemplate(undefined);
            }}
          >
            <Schedules
              key={w.id}
              w={w}
              overview={overview}
              copy={{
                name: template.name,
                prompt: template.prompt,
                initialTrigger: { type: template.source === "Webhook" ? "webhook" : "slack" },
              }}
            />
          </Dialog>
        )}
    </>
  );
}

function AutomationDetail({ automation, runs, server, error, busy, action, onEdit, onSession }: {
  automation: Automation;
  runs: Run[];
  server: string;
  error: string;
  busy: boolean;
  action: (command: string, id: string, extra?: Record<string, unknown>) => Promise<void>;
  onEdit: () => void;
  onSession: (id: string) => void;
}) {
  const tr = useTranslate();
  const [deleting, setDeleting] = useState(false);
  const { spec, enabled, nextRun, board } = automation;
  const overflow = board?.overflow ?? 0;
  const active = runs.some((r) => r.status === "running" || r.status === "needs_approval");
  return (
    <div className="grid min-w-0 gap-4">
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {spec.board && <p className="text-muted-foreground">{boardNow(automation)}</p>}
      {overflow > 0 && (
        <p role="status" className="text-amber-600 dark:text-amber-400">
          {overflow} {overflow === 1 ? tr("message was") : tr("messages were")} {tr("dropped while")} {QUEUE_CAP} {tr("waited")}
          {board?.overflowAt && (tr(", the last") + " ") + stamp(board.overflowAt, spec.schedule.timezone)}.
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {!spec.board && (
          <button className="auto-pill" disabled={active || busy} onClick={() => void action("run_automation", automation.id)}>
            <Play />
            {tr("Run now")}
          </button>
        )}
        <button className="auto-pill" disabled={busy} onClick={onEdit}>
          <Pencil />
          {tr("Edit")}
        </button>
        {(nextRun || !enabled || spec.board) && (
          <button
            className="auto-pill"
            disabled={busy}
            onClick={() => void action("enable_automation", automation.id, { enabled: !enabled })}
          >
            {enabled ? tr("Pause") : tr("Resume")}
          </button>
        )}
        {!spec.board && server === LOCAL && <SharedAutomations copy={spec} />}
        <Button size="sm" variant="ghost" className="rounded-full" disabled={busy} onClick={() => setDeleting(true)}>
          {tr("Delete")}
        </Button>
      </div>
      <AutomationRuns
        runs={runs}
        timezone={spec.schedule.timezone}
        busy={busy}
        onRetry={(id) => void action("board_retry_task", id)}
        onSession={onSession}
      />
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tr("Delete")} {spec.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {tr("This removes the")} {spec.board ? tr("trigger") : tr("schedule")} {tr("and its history. You can still open its sessions from Home.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tr("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              destructive
              onClick={() => {
                void action("delete_automation", automation.id);
              }}
            >
              {tr("Delete automation")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
