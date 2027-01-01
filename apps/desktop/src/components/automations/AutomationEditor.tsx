import { translate as tr, useLanguage } from "@/lib/i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Clock3, LoaderCircle, Plus, Sparkles, SquarePen, X } from "lucide-react";
import AgentIcon, { ModelIcon } from "@/components/AgentIcon";
import { Button } from "@/components/ui/button";
import { automationStatus } from "./filters";
import type { Template } from "./templates";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { AGENT_NAMES } from "@/components/settings/agentConfig";
import { useAgentAvailability } from "@/hooks/useAgentAvailability";
import { useBoardEnabled } from "@/lib/board/enabled";
import { displayPath, invoke } from "@/lib/transport";
import { EFFORT_LABELS } from "@/lib/model";
import { honoursMode } from "@/lib/permission";
import type { Effort, Harness, Model, Project, SkillsListing } from "@/types/events";
import BoardFields, { useBoardChannel, type ChannelReaders } from "./BoardFields";
import { AutomationTab } from "./AutomationBrowser";
import { IconButton, Mark, Pick } from "./Controls";
import { IntervalField, ScheduleRow } from "./ScheduleRow";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import TimezoneField from "./TimezoneField";
import {
  blankBoardTrigger,
  boardCadence,
  scheduleSummary,
  frequencies,
  stamp,
  stances,
  weekdays,
  type Automation,
  type Draft,
  type Prefill,
  type Schedule,
  type Spec,
} from "./types";

const scheduleKinds: Schedule["frequency"][] = ["once", "interval", "daily", "weekdays", "weekly"];
const scheduleOptions = scheduleKinds.map((value) => ({ value, label: frequencies[value] }));

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid min-w-0 gap-1.5 text-ui font-medium">
      {label}
      {children}
    </label>
  );
}

/// The schedule half of the editor, shared with Atom routines.
export function ScheduleFields({ schedule, onChange: scheduleChange }: {
  schedule: Schedule;
  onChange: (patch: Partial<Schedule>) => void;
}) {
  useLanguage();
  return (
    <>
      <div className="grid grid-cols-2 gap-3 border-t border-border pt-4">
        <Field label={tr("Schedule")}>
          <SelectField
            label={tr("Schedule")}
            value={schedule.frequency}
            options={scheduleOptions}
            onChange={(frequency) => {
              scheduleChange({
                frequency,
                date: frequency === "once" ? schedule.date : null,
                weekday: frequency === "weekly" ? (schedule.weekday ?? 0) : null,
                every: frequency === "interval" ? (schedule.every ?? 360) : null,
              });
            }}
          />
        </Field>
        {schedule.frequency === "interval" && (
          <Field label={tr("Every")}>
            <IntervalField minutes={schedule.every ?? 360} onChange={(every) => scheduleChange({ every })} />
          </Field>
        )}
        <Field label={schedule.frequency === "interval" ? tr("Starting at") : tr("Time")}>
          <Input
            type="time"
            required
            value={schedule.time.slice(0, 5)}
            onChange={(e) => scheduleChange({ time: e.target.value && e.target.value + ":00" })}
          />
        </Field>
        {schedule.frequency === "once" && (
          <Field label={tr("Date")}>
            <Input
              type="date"
              required
              value={schedule.date ?? ""}
              onChange={(e) => scheduleChange({ date: e.target.value || null })}
            />
          </Field>
        )}
        {schedule.frequency === "weekly" && (
          <Field label={tr("Day")}>
            <SelectField
              label={tr("Day")}
              value={schedule.weekday ?? 0}
              options={weekdays.map((label, value) => ({ value, label }))}
              onChange={(weekday) => scheduleChange({ weekday })}
            />
          </Field>
        )}
        <Field label={tr("Timezone")}>
          <TimezoneField value={schedule.timezone} onChange={(timezone) => scheduleChange({ timezone })} />
        </Field>
      </div>
    </>
  );
}

const defaultSchedule = (): Schedule => ({
  frequency: "daily",
  time: "09:00:00",
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  date: null,
  weekday: null,
  every: null,
});

/// Whether this trigger, as typed, can post where it listens without an opt-in still to give.
function postsUnchecked(spec: Spec, readers: ChannelReaders | undefined, allow: boolean) {
  const board = spec.board;
  if (!board || !(board.reply || board.mode === "worker")) return false;
  if (!readers) return true;
  return !readers.private && !readers.allowed && !allow;
}

function SkillPicker({ server, spec, insert }: { server: string; spec: Spec; insert: (name: string) => void }) {
  useLanguage();
  const [skills, setSkills] = useState<string[]>();
  const [error, setError] = useState(false);
  async function load() {
    setError(false);
    try {
      const { roots } = await invoke<SkillsListing>("list_skills", { discoverPi: spec.harness === "pi" }, server);
      const names = roots.filter(r => r.readers.includes(spec.harness) && (!r.project || r.project === spec.project))
        .flatMap(r => r.skills.map(skill => skill.name));
      setSkills([...new Set(names)].sort());
    } catch {
      setError(true);
    }
  }
  return <DropdownMenu onOpenChange={open => { if (open && !skills) void load(); }}>
    <DropdownMenuTrigger type="button" className="auto-value"><Sparkles/>{tr("Skill")}</DropdownMenuTrigger>
    <DropdownMenuContent className="workspace-menu max-h-72 w-56" align="end">
      {!skills?.length && <DropdownMenuItem disabled>{error ? tr("Skills unavailable") : skills ? tr("No skills for this agent") : tr("Loading skills…")}</DropdownMenuItem>}
      {skills?.map(name => <DropdownMenuItem key={name} onSelect={() => insert(name)}>{name}</DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>;
}

export default function AutomationEditor({
  viewsHost, alignX,
  automation,
  prefill,
  server,
  projects,
  agents,
  template,
  detail,
  onBack,
  onClose,
  onSaved,
}: {
  viewsHost: HTMLDivElement | null;
  alignX: number;
  automation: Automation | null;
  template?: Template;
  detail?: ReactNode;
  onBack?: () => void;
  /// "Automate this session": fields taken from the session, and the prompt drafted from it.
  prefill?: Prefill | null;
  server: string;
  projects: Project[];
  agents: Harness[];
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  useLanguage();
  const availability = useAgentAvailability(server);
  const missing = (h: Harness) => availability?.some((agent) => agent.harness === h && !agent.available);
  const [draftSpec, setSpec] = useState<Spec>(
    () =>
      automation?.spec ?? {
        name: template?.name ?? "",
        prompt: template?.prompt ?? "",
        project: displayPath(projects[0]?.path ?? ""),
        harness: agents.find((agent) => !missing(agent)) ?? agents[0],
        model: "",
        stance: "manual",
        effort: null,
        schedule: template ? { frequency: "weekly", weekday: 0, time: "09:00:00", timezone: "UTC", date: null } : defaultSchedule(),
        board: null,
        ...prefill?.spec,
      },
  );
  const readOnly = !!detail;
  const spec = readOnly && automation ? automation.spec : draftSpec;
  const page = useRef<HTMLDivElement>(null);
  const instructions = useRef<HTMLTextAreaElement>(null);
  const hasOptions = !!spec.effort || spec.stance !== "manual";
  const [extra, setExtra] = useState(hasOptions);
  const [drafting, setDrafting] = useState(!!prefill);
  const [draftNote, setDraftNote] = useState("");
  /// A draft that landed after the reader had typed, offered rather than written over their text.
  const [spare, setSpare] = useState<{ text: string; label: string } | null>(null);
  const typed = useRef(spec.prompt);
  typed.current = spec.prompt;
  useEffect(() => {
    if (!prefill) return;
    let current = true;
    void invoke<Draft>("draft_automation", { sessionId: prefill.sessionId }, server)
      .then(
        (draft) => {
          if (!current) return;
          const text = draft.prompt ?? draft.firstPrompt;
          const why = draft.prompt ? "" : ` Couldn't draft one: ${draft.error ?? "no reason given"}`;
          if (typed.current.trim()) {
            setSpare({ text, label: draft.prompt ? tr("Use the drafted prompt") : tr("Use the session's first prompt") });
            setDraftNote(`Kept what you typed.${why}`);
            return;
          }
          setSpec((s) => ({ ...s, prompt: text }));
          setDraftNote(
            draft.prompt
              ? "Drafted from the session. Each run starts fresh, so check it stands on its own."
              : `This is the session's first prompt.${why}`,
          );
        },
        (e) => {
          if (current) setDraftNote(`Couldn't draft a prompt: ${String(e)}`);
        },
      )
      .finally(() => {
        if (current) setDrafting(false);
      });
    return () => {
      current = false;
    };
  }, [prefill, server]);
  const board = spec.board ?? null;
  const boardOn = useBoardEnabled();
  const readers = useBoardChannel(board?.channel ?? "", server);
  const [allow, setAllow] = useState(false);
  const offered = stances.filter((s) => spec.harness && honoursMode(spec.harness, s.id));
  const [models, setModels] = useState<Model[]>([]);
  const [modelError, setModelError] = useState("");
  const [preview, setPreview] = useState<{ schedule: Schedule; at?: string; error?: string }>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const schedule = spec.schedule;
  const savedBoard = useRef(automation?.spec.board ?? blankBoardTrigger());
  const savedSchedule = useRef(automation?.spec.board ? defaultSchedule() : schedule);
  const update = (patch: Partial<Spec>) => setSpec((s) => ({ ...s, ...patch }));
  useEffect(() => {
    let current = true;
    setModels([]);
    setModelError("");
    if (spec.harness)
      void invoke<Model[]>("list_models", { harness: spec.harness }, server).then(
        (rows) => {
          if (current) setModels(rows);
        },
        (e) => {
          if (current) setModelError(String(e));
        },
      );
    return () => {
      current = false;
    };
  }, [spec.harness, server]);
  useEffect(() => {
    if (board || readOnly) return;
    let current = true;
    const timeout = window.setTimeout(() => {
      void invoke<string>("preview_automation", { schedule }, server).then(
        (at) => {
          if (current) setPreview({ schedule, at });
        },
        (e) => {
          if (current) setPreview({ schedule, error: String(e) });
        },
      );
    }, 120);
    return () => {
      current = false;
      window.clearTimeout(timeout);
    };
  }, [schedule, server, board, readOnly]);
  const unchanged = automation && JSON.stringify(schedule) === JSON.stringify(automation.spec.schedule);
  const finished = unchanged && schedule.frequency === "once" && !automation.nextRun;
  const next = !finished && preview?.schedule === schedule ? preview.at : null;
  const expiredWhilePaused =
    unchanged &&
    schedule.frequency === "once" &&
    !automation.enabled &&
    automation.nextRun &&
    new Date(automation.nextRun).getTime() <= Date.now();
  function scheduleNote() {
    if (readOnly && automation) {
      if (!automation.enabled) return "Paused";
      return automation.nextRun ? "Next run · " + stamp(automation.nextRun, schedule.timezone) : "Schedule finished";
    }
    if (next) return (automation && !automation.enabled ? "When resumed · " : "Next run · ") + stamp(next, schedule.timezone);
    if (finished) return "Schedule finished";
    if (expiredWhilePaused) return "The scheduled time has passed. Resuming will mark this run as skipped.";
    return (preview?.schedule === schedule && preview.error) || "Checking schedule…";
  }
  const valid = board
    ? readers.connected === true &&
      !!board.channel.trim() &&
      (board.mode !== "worker" || board.labels.length > 0) &&
      !postsUnchecked(spec, readers.value, allow)
    : !!unchanged || !!next;
  const byId = new Map(models.map(model => [model.id, model]));
  const offeredEfforts = byId.get(spec.model)?.efforts ?? [];
  // Kept on screen when the list lacks it, so nothing is saved the reader cannot see.
  const efforts = spec.effort && !offeredEfforts.includes(spec.effort) ? [...offeredEfforts, spec.effort] : offeredEfforts;
  const projectAvailable = projects.some((p) => displayPath(p.path) === spec.project);
  const agentAvailable = agents.includes(spec.harness) && !missing(spec.harness);
  const title = readOnly ? spec.name : automation ? tr("Edit automation") : prefill ? tr("Automate this session") : tr("New automation");
  const canSave = !readOnly && valid && !saving && agentAvailable && projectAvailable && !!spec.name.trim() && !!spec.prompt.trim();
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setError("");
    try {
      if (board && allow && readers.value && !readers.value.private && !readers.value.organization)
        await invoke("board_allow_channel", { channel: board.channel, allowed: true }, server);
      onSaved(await invoke<string>("save_automation", { id: automation?.id, spec }, server));
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  }
  const Page = readOnly ? "main" : "form";
  return (
    <Page className="auto-page" aria-label={title} onSubmit={readOnly ? undefined : submit}>
      <AutomationTab {...{ viewsHost, alignX, page, title }} close={saving ? undefined : onClose} />
      <header>
        <button className="truncate text-muted-foreground hover:text-foreground" type="button" disabled={saving} onClick={onBack ?? onClose}>
          {tr("Automations")}
        </button>
        <ChevronRight className="size-3! text-muted-foreground" />
        <h1 className="mr-auto min-w-0 flex-1 truncate">{title}</h1>
        {readOnly && automation ? (
          <span className="auto-badge">{automationStatus(automation)}</span>
        ) : (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="rounded-full text-muted-foreground"
              disabled={saving}
              onClick={onClose}
            >
              {tr("Cancel")}
            </Button>
            <button type="submit" className="auto-pill" disabled={!canSave}>
              {automation ? tr("Save changes") : tr("Create automation")}
            </button>
          </>
        )}
      </header>
      <div ref={page} className="min-h-0 flex-1 overflow-y-auto scrollbar-overlay">
        <div className="mx-auto grid grid-cols-1 max-w-3xl gap-8 px-4 py-8">
          <div className="grid min-w-0 gap-4">
            <input
              aria-label={tr("Automation name")}
              readOnly={readOnly}
              autoFocus={!spec.name && !readOnly}
              required
              placeholder={tr("Automation name")}
              className="auto-title"
              value={spec.name}
              onChange={(e) => update({ name: e.target.value })}
            />
            <fieldset disabled={readOnly} className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="auto-pill">
                <SquarePen />
                {tr("New thread each run")}
              </span>
              <SelectField
                className="auto-pill"
                roundedMenu
                label={tr("Project")}
                required
                value={spec.project}
                placeholder={projects.length ? tr("Choose a project") : tr("Attach a project first")}
                onChange={(project) => update({ project })}
                options={[
                  ...(spec.project && !projectAvailable
                    ? [{ value: spec.project, label: tr("{{0}} (unavailable)", spec.project), disabled: true }]
                    : []),
                  ...projects.map((p) => ({ value: displayPath(p.path), label: p.name })),
                ]}
              />
              <SelectField
                className="auto-pill"
                roundedMenu
                label={tr("Agent")}
                renderIcon={(harness) => <AgentIcon brand harness={harness} server={server} className="size-3.5" />}
                required
                value={spec.harness ?? null}
                placeholder={agents.length ? tr("Choose an agent") : tr("Enable an agent with manual approvals")}
                onChange={(harness) => {
                  update({ harness, model: "", effort: null, stance: honoursMode(harness, spec.stance) ? spec.stance : "manual" });
                }}
                options={[
                  ...(spec.harness && !agents.includes(spec.harness)
                    ? [{ value: spec.harness, label: tr("{{0}} (disabled)", AGENT_NAMES[spec.harness]), disabled: true }]
                    : []),
                  ...agents.map((h) => ({
                    value: h,
                    label: missing(h) ? tr("{{0}} (not installed)", AGENT_NAMES[h]) : AGENT_NAMES[h],
                    disabled: missing(h),
                  })),
                ]}
              />
              {(models.length > 0 || spec.model) && (
                <SelectField
                  className="auto-pill"
                  roundedMenu
                  label={tr("Model")}
                  renderIcon={(id) => <ModelIcon harness={spec.harness} server={server} provider={byId.get(id)?.provider} />}
                  value={spec.model}
                  onChange={(model) => {
                    const offered = byId.get(model)?.efforts ?? [];
                    update({ model, effort: spec.effort && offered.includes(spec.effort) ? spec.effort : null });
                  }}
                  options={[
                    { value: "", label: tr("Agent default") },
                    ...(spec.model && !byId.has(spec.model) ? [{ value: spec.model, label: spec.model }] : []),
                    ...models.map((m) => ({ value: m.id, label: m.label })),
                  ]}
                />
              )}
              {!readOnly && (
                <IconButton label={extra ? tr("Hide run options") : tr("More run options")} onClick={() => setExtra(!extra)}>
                  {extra ? <X /> : <Plus />}
                </IconButton>
              )}
            </fieldset>
            {modelError && <p role="alert">{modelError}</p>}
            {!projectAvailable && <p role="alert">{tr("Choose an attached project to run this automation.")}</p>}
            {!agentAvailable && <p role="alert">{tr("Choose an installed agent with manual approvals.")}</p>}
            {(readOnly ? hasOptions : extra) && (
              <fieldset disabled={readOnly} className="flex min-w-0 flex-wrap gap-1.5">
                {efforts.length > 0 && (
                  <SelectField<Effort | "">
                    className="auto-pill"
                    roundedMenu
                    label={tr("Effort")}
                    value={spec.effort ?? ""}
                    onChange={(effort) => update({ effort: effort || null })}
                    options={[{ value: "", label: tr("Model default") }, ...efforts.map((e) => ({ value: e, label: EFFORT_LABELS[e] }))]}
                  />
                )}
                <SelectField
                  className="auto-pill"
                  roundedMenu
                  label={tr("Permissions")}
                  value={spec.stance}
                  onChange={(stance) => update({ stance })}
                  options={offered.map(({ id: value, label }) => ({ value, label }))}
                />
              </fieldset>
            )}
            {spec.stance === "manual" && !spec.board && (
              <p className="text-ui text-muted-foreground">{tr("A run stops at its first approval card and waits for you.")}</p>
            )}
            {spec.stance === "bypassPermissions" && (
              <p className="text-ui text-muted-foreground">
                {tr("Runs every command and edit without asking. Nobody is there to stop it, so keep the prompt narrow.")}
              </p>
            )}
          </div>
          <section className="grid gap-1">
            <h2>{tr("When to run")}</h2>
            <p aria-live="polite">
              {board ? (board.channel ? boardCadence(board) : tr("Choose a Board channel")) : scheduleSummary(schedule)}
            </p>
          </section>
          {template && <p className="auto-description">{template.description}</p>}
          <section className="grid min-w-0 grid-cols-1 gap-2">
            <h2>
              {tr("Triggers")} <span>{tr("One trigger per automation")}</span>
            </h2>
            <fieldset disabled={readOnly} className="auto-surface grid min-w-0 grid-cols-1 gap-3 px-4 py-3">
              <div className="auto-trigger flex min-w-0 flex-wrap items-center gap-1.5">
                <Pick
                  compact
                  label={tr("Trigger")}
                  selected={board ? "Board" : "Schedule"}
                  options={boardOn || board ? ["Schedule", "Board"] : ["Schedule"]}
                  onPick={(source) => {
                    if (board && source === "Schedule") {
                      savedBoard.current = board;
                      update({ board: null, schedule: savedSchedule.current });
                    } else if (!board && source === "Board") {
                      savedSchedule.current = schedule;
                      update({ board: savedBoard.current });
                    }
                  }}
                >
                  <Mark source={board ? "Board" : "Schedule"} />
                  {board ? tr("Board messages") : tr("On a schedule")}
                </Pick>
                {!board && <ScheduleRow key={readOnly ? schedule.every : null} value={schedule} update={(schedule) => update({ schedule })} />}
              </div>
              {board ? (
                <BoardFields
                  key={readOnly ? JSON.stringify(board.labels) : null}
                  trigger={board}
                  readers={readers}
                  allow={allow}
                  bypass={spec.stance === "bypassPermissions"}
                  onAllow={setAllow}
                  onChange={(patch) => update({ board: { ...board, ...patch } })}
                />
              ) : (
                <p aria-live="polite" className="flex items-center gap-2 text-ui text-muted-foreground">
                  <Clock3 className="size-4 shrink-0" />
                  {scheduleNote()}
                </p>
              )}
            </fieldset>
          </section>
          <section className="grid min-w-0 grid-cols-1 gap-2">
            <h2>
              {tr("Instructions")}
              {!readOnly && (
                <SkillPicker
                  key={JSON.stringify([server, spec.project, spec.harness])}
                  server={server}
                  spec={spec}
                  insert={(name) => {
                    const field = instructions.current!;
                    const start = field.selectionStart;
                    const token = "/" + name + " ";
                    update({ prompt: spec.prompt.slice(0, start) + token + spec.prompt.slice(field.selectionEnd) });
                    requestAnimationFrame(() => {
                      field.focus();
                      field.setSelectionRange(start + token.length, start + token.length);
                    });
                  }}
                />
              )}
            </h2>
            <textarea
              ref={instructions}
              readOnly={readOnly}
              aria-label={tr("Instructions")}
              required
              rows={4}
              className="auto-surface auto-instructions"
              value={spec.prompt}
              placeholder={drafting ? tr("Drafting a prompt from the session…") : tr("What should Carbon do each time this runs?")}
              aria-busy={drafting}
              onChange={(e) => update({ prompt: e.target.value })}
            />
          </section>
          {prefill && (drafting || draftNote) && (
            <p aria-live="polite" className="-mt-2 flex items-start gap-2 text-ui text-muted-foreground">
              {drafting && <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin" />}
              <span>
                {drafting ? tr("Reading the conversation…") : draftNote}
                {spare && (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="cursor-pointer text-foreground underline underline-offset-2"
                      onClick={() => {
                        update({ prompt: spare.text });
                        setSpare(null);
                        setDraftNote("");
                      }}
                    >
                      {spare.label}
                    </button>
                  </>
                )}
              </span>
            </p>
          )}
          {error && (
            <p role="alert" className="text-ui text-destructive">
              {error}
            </p>
          )}
          {detail}
        </div>
      </div>
    </Page>
  );
}
