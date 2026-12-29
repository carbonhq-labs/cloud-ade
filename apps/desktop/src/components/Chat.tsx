import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ThreadPullSummary } from "./workspace/References";
import { AtomProgress } from "./workspace/ThreadActivity";
import { ConversationActions, DecisionButton, decisionLabel } from "./workspace/Decisions";
import { readLocalStorage } from "@/hooks/useLocalStorage";
import { ArrowDown, MonitorSmartphone } from "lucide-react";

import { useWorkspacePreview } from "@/components/WorkspacePreview";
import AssistantMessage from "@/components/chat/AssistantMessage";
import BackgroundTasksIndicator from "@/components/chat/BackgroundTasksIndicator";
import CloudHandoff, { CloudHandoffMark, CloudReady } from "@/components/chat/CloudHandoff";
import CheckpointRail, { type Checkpoint } from "@/components/chat/CheckpointRail";
import ApiRetryIndicator from "@/components/chat/ApiRetryIndicator";
import PermissionRequest from "@/components/chat/PermissionRequest";
import QueuedMessages from "@/components/chat/QueuedMessages";
import QuestionRequest from "@/components/chat/QuestionRequest";
import IssueReview from "@/components/chat/IssueReview";
import SecretRequests from "@/components/chat/SecretRequests";
import { OrbLine } from "@/components/chat/WorkingIndicator";
import TurnBlock, { TimeStamp } from "@/components/chat/TurnBlock";
import { SentMessageEditorProvider } from "@/components/chat/SentMessageEditor";
import { Button } from "@/components/ui/button";
import ShortcutKeys from "@/components/ShortcutKeys";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ChatSessionContext } from "@/hooks/useChatSession";
import { useHotkey } from "@/hooks/useHotkey";
import { useToday } from "@/hooks/useToday";
import { apiRetryOf, compactingOf, type ApiRetryState, type QueuedPrompt, type Working } from "@/hooks/useSessions";
import { usePaneSession, useWorking, type SessionShape } from "@/lib/sessionStore";
import { useStreamingBlock, useStreamingKind, useStreamingSince } from "@/hooks/useStreamingBlock";
import { loadBoardPlan } from "@/lib/board/asks";
import { planAsked, savePlans } from "@/lib/plan";
import { toolArgument } from "@/lib/tools";
import { buildTranscript, messageView, previewKey, transcriptStamps, type PendingAsk, type TranscriptView } from "@/lib/transcript";
import { useAskClaimed } from "@/lib/askClaims";
import type { ChildAsk } from "@/lib/atomAsks";
import { splitIssueProposal, useIssueReview } from "@/lib/issueDraft";
import { loadOlder } from "@/lib/olderPages";
import { around, holdSpan, newest, resolveSpan, stepNewer, stepOlder, type HeldSpan, type Span } from "@/lib/turnWindow";
import type { SessionSnapshot } from "@/types/events";
import { OPENS_TAB } from "@/lib/newTabIntent";

type ChatProps = {
  /// The session's shape is enough: its events are read from the store, so an
  /// event re-renders this pane and nothing around it. A full snapshot the
  /// store does not hold is drawn as handed, which is what a demo passes.
  session: SessionShape | SessionSnapshot | null;
  onOpenSubagent: (id: string) => void;
  /// Opens the session that relayed a prompt into this one, for the avatar a
  /// `carbon send` message draws. Selecting the session is all it does — the same
  /// thing clicking its sidebar row does.
  onOpenSession: (sessionId: string) => void;
  /// Opens the subagent panel on no particular run — what the background-task
  /// notice needs, since it stands for the whole set rather than for one of them.
  onOpenSubagentPanel: () => void;
  /// Opens the panel's Plan tab, for the button on a plan approval card.
  onOpenPlan: () => void;
  /// Answers a permission request. The agent is blocked until this fires, so it
  /// is the one callback here whose absence stalls a session rather than
  /// degrading a view.
  /// Resolves false after a real failure, which the card re-enables on.
  onRespondPermission: (sessionId: string, requestId: string, optionId: string) => void | Promise<boolean>;
  onStop?: () => void;
  canReply?: boolean;
  /// Stops one background task in this session, for the subagent card's Stop all.
  onStopTask?: (sessionId: string, taskId: string) => void;
  /// Answers an `AskUserQuestion`. Blocks the agent the same way, and an empty
  /// map is a real answer — the reader skipped every question.
  onAnswerQuestions: (
    sessionId: string,
    requestId: string,
    answers: Record<string, string>,
  ) => void | Promise<boolean>;
  /// Whether this session has a turn in flight, so the transcript can show the
  /// agent is still working.
  busy?: boolean;
  /// A model wait can carry a token estimate even without a text delta.
  working?: Working | null;
  /// Outstanding async subagents. Rendered after the turns rather than inside
  /// one: the tasks outlive the turn that spawned them, so no single block owns
  /// them — unlike the working indicator, which must sit where its turn's
  /// text will land.
  backgroundTaskCount?: number;
  /// The ids of those tasks, for `buildTranscript`: a call whose task the child
  /// still holds stays pending after its turn ends.
  liveTaskIds?: ReadonlySet<string>;
  /// Whether a compaction is running. Sits beside the task indicator for the
  /// same reason: it belongs to the session, not to any one turn. Read off the
  /// events where not handed in.
  compacting?: boolean;
  apiRetry?: ApiRetryState | null;
  /// Prompts typed into the running turn that the app has not handed to the CLI
  /// yet. Rendered here rather than built from the log, because a held prompt is
  /// deliberately unpersisted until it is delivered.
  queuedMessages?: QueuedPrompt[];
  /// Moves one held prompt into the running turn.
  onSteer?: (sessionId: string, messageId: string) => void;
  /// Both side panes are open, so the pane is at its narrowest and the rail sits
  /// close to the text. Passed in rather than measured here: the shell owns those
  /// two toggles, and the rail overlays the transcript at every width anyway — so
  /// this is about how crowded the pane *is*, not whether the rail fits.
  crowded?: boolean;
  /// Whether the checkpoint rail may draw at all. Off for a split pane that
  /// shares its column: at half height the rail sits over the text.
  rail?: boolean;
  /// Whether the chat tab is the one on screen. The transcript is hidden rather
  /// than unmounted when another view tab is picked, so ⌘↓ has to be told to
  /// stop listening — otherwise it scrolls a pane nobody can see.
  active?: boolean;
  /// Draw only the newest N turns and mount nothing above them. The crew's
  /// strips take it; the main column does not — see [`CREW_TAIL`]. Unset is the
  /// whole conversation, backfilled.
  tail?: number;
  /// Open cards of the sessions this one started, drawn after its own. The
  /// Atom page passes them; a card answered here is answered in the task too.
  childAsks?: readonly ChildAsk[];
  /// Every step, or only what the agent said and made. The Atom page passes
  /// `messages`; see `TranscriptView`.
  view?: TranscriptView;
};

/// How long an answered permission card holds its place before going.
///
/// Answering one and being asked the next are two separate events, so they land
/// in two commits. Removing the card on the first collapses the transcript by a
/// card's height, and the second grows it straight back — at the bottom of a
/// pinned scroller that reads as everything above lurching down and bouncing up.
/// Waiting one beat lets the replacement arrive in the same commit, turning two
/// jumps into one small resize.
///
/// Only tuned against the fast case, which is the one that jitters: a gap longer
/// than this still clears the card first, and reads as two separate things
/// happening because it is.
const CARD_EXIT_MS = 500;

/// How far below the top of the pane a turn has to start before it stops being
/// the one being read. Matches the content's own top padding, so the turn whose
/// prompt sits just under the header is the one the rail marks.
const ACTIVE_LINE_PX = 24;

/// The gap left above a turn jumped to from the rail, so the prompt doesn't sit
/// flush against the header.
const JUMP_PAD_PX = 12;

/// Below this the rail is one or two ticks describing what is already on screen,
/// which is chrome for nothing.
const RAIL_MIN = 2;

/// How close to the end counts as being at it. One threshold for two questions —
/// whether to keep pinning, and whether to offer the jump button — so the button
/// cannot appear while the transcript is still following its own bottom.
const AT_BOTTOM_PX = 40;

/// How close, in screen heights, the reader gets to either edge of the mounted
/// turns before more mount there. Two keeps a fling ahead of the mounting, and
/// never under `REACH_MIN_PX`, so a split pane's short screen still leaves a
/// flick some runway (#80).
const REACH_SCREENS = 2;
const REACH_MIN_PX = 2000;

/// How far, in screen heights, a turn must be from the view before a step may
/// unmount it. Twice the reach, so a reader turning back never meets a turn
/// just unmounted.
const KEEP_SCREENS = 4;

/// The longest a glide holds steps back when no `scrollend` arrives — a target
/// already in view scrolls nowhere and fires none.
const GLIDE_MS = 1500;

/// Whether two turns' stamps would draw the same.
function sameStamps(a: ReadonlyMap<string, { ts: string; label: string }>, b: ReadonlyMap<string, { ts: string; label: string }>) {
  if (a.size !== b.size) return false;
  for (const [key, stamp] of a) {
    const other = b.get(key);
    if (!other || other.ts !== stamp.ts || other.label !== stamp.label) return false;
  }
  return true;
}

/// The cards to draw: the live set, but one beat behind when it empties.
function useLingeringCards(pending: PendingAsk[]): PendingAsk[] {
  const [shown, setShown] = useState(pending);

  // Identity changes on every event, so the effect keys off the ids instead —
  // re-running it per event would set state in a loop.
  const key = pending.map((request) => request.requestId).join(" ");
  const latest = useRef(pending);
  latest.current = pending;

  useEffect(() => {
    // Arrivals are never delayed; the agent is blocked on them.
    if (latest.current.length > 0) {
      setShown(latest.current);
      return;
    }

    const timer = setTimeout(
      () => setShown((prev) => (prev.length === 0 ? prev : [])),
      CARD_EXIT_MS,
    );
    return () => clearTimeout(timer);
  }, [key]);

  return shown;
}

/// One open ask drawn as its card: the question form or the permission card,
/// greyed once any copy of it is answered.
function AskCard({
  composerId,
  sessionId,
  ask,
  autoFocus,
  onRespondPermission,
  onAnswerQuestions,
  onViewPlan,
}: {
  composerId?: string;
  sessionId: string;
  ask: PendingAsk;
  autoFocus: boolean;
  onRespondPermission: ChatProps["onRespondPermission"];
  onAnswerQuestions: ChatProps["onAnswerQuestions"];
  onViewPlan: () => void;
}) {
  const answered = useAskClaimed(sessionId, ask.requestId);
  if (ask.type === "questions_asked") {
    return (
      <QuestionRequest
        composerId={composerId}
        requestId={ask.requestId}
        questions={ask.questions}
        onAnswer={(answers) => onAnswerQuestions(sessionId, ask.requestId, answers)}
        autoFocus={autoFocus}
        answered={answered}
      />
    );
  }
  const plan = planAsked(ask.toolName, ask.input);
  return (
    <PermissionRequest
      // The agent writes a description for nearly every call; the tool's own
      // name is the floor, so the card always has a subject.
      description={ask.description ?? ask.title ?? ask.displayName ?? ask.toolName}
      // A plan's argument is the plan itself — pages of markdown, where this
      // slot draws a command in a `<pre>`. The tab is where it reads, so the
      // card points there instead.
      argument={plan ? null : toolArgument(ask.input)}
      options={ask.options}
      onRespond={(optionId) => onRespondPermission(sessionId, ask.requestId, optionId)}
      onViewPlan={plan ? onViewPlan : undefined}
      answered={answered}
    />
  );
}

/// A card from a session this one started, under that session's title.
///
/// The title opens the session, and so does View plan: a task's plan reads in
/// the task's own Plan tab. No focus taken — the caret belongs to the Atom's
/// composer, and the question is the task's.
function ChildAskCard({
  composerId,
  child,
  onOpenSession,
  onRespondPermission,
  onAnswerQuestions,
}: {
  composerId?: string;
  child: ChildAsk;
  onOpenSession: (sessionId: string) => void;
  onRespondPermission: ChatProps["onRespondPermission"];
  onAnswerQuestions: ChatProps["onAnswerQuestions"];
}) {
  const open = () => onOpenSession(child.sessionId);
  return (
    <section aria-label={`Waiting in ${child.title}`} className="grid gap-1.5">
      <p className="flex min-w-0 items-center gap-1 text-ui text-muted-foreground">
        <span className="shrink-0">From</span>
        <button
          type="button"
          className="min-w-0 truncate font-medium text-foreground underline-offset-2 hover:underline"
          {...OPENS_TAB}
          onClick={open}
        >
          {child.title}
        </button>
      </p>
      <AskCard
        composerId={composerId}
        sessionId={child.sessionId}
        ask={child.ask}
        autoFocus={false}
        onRespondPermission={onRespondPermission}
        onAnswerQuestions={onAnswerQuestions}
        onViewPlan={open}
      />
    </section>
  );
}

/// Double-click on inline code selects the whole run, not the word under the
/// pointer — a path or command split at `/` or `-` is never what was wanted.
/// Code inside `pre` keeps the browser's word selection.
function selectInlineCode(e: React.MouseEvent) {
  const code = (e.target as Element).closest?.("code");
  if (!code || code.closest("pre")) return;
  const range = document.createRange();
  range.selectNodeContents(code);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/// The transcript, skipping renders its props don't call for. It reads its
/// session's events and wait from the store, so an event re-renders this pane
/// and not `App`; when `App` does render, it hands handlers down freshly made,
/// so they are swapped for stable ones that call the newest — each runs on a
/// click or an answer, never during render — and the memo holds.
export default function Chat(props: ChatProps) {
  const latest = useRef(props);
  latest.current = props;
  const session = usePaneSession(props.session);
  const busy = props.busy ?? false;
  // Gated on `busy`: this is live state, and a session that ended while it was
  // unmounted has no event left to arrive and clear it.
  const liveWorking = useWorking(session?.sessionId);
  const working = props.working !== undefined ? props.working : busy ? liveWorking : null;
  const compacting = useMemo(() => props.compacting ?? compactingOf(session, busy), [props.compacting, session, busy]);
  const apiRetry = useMemo(() => props.apiRetry ?? apiRetryOf(session, busy), [props.apiRetry, session, busy]);
  const stable = useRef(new Map<keyof ChatProps, (...args: never[]) => unknown>());
  const passed = { ...props, session, working, compacting, apiRetry } as Record<keyof ChatProps, unknown>;
  for (const key of Object.keys(props) as (keyof ChatProps)[]) {
    if (typeof props[key] !== "function") continue;
    let handler = stable.current.get(key);
    if (!handler) {
      handler = (...args: never[]) => (latest.current[key] as (...a: never[]) => unknown)(...args);
      stable.current.set(key, handler);
    }
    passed[key] = handler;
  }
  return <ChatView {...(passed as ChatViewProps)} />;
}

type ChatViewProps = Omit<ChatProps, "session"> & { session: SessionSnapshot | null };

const ChatView = memo(ChatImpl);

function ChatImpl({
  session,
  onOpenSubagent,
  onOpenSession,
  onOpenSubagentPanel,
  onOpenPlan,
  onRespondPermission,
  onAnswerQuestions,
  onStop,
  canReply: hasComposer,
  onStopTask,
  busy = false,
  working = null,
  backgroundTaskCount = 0,
  liveTaskIds,
  compacting = false,
  apiRetry = null,
  queuedMessages = [],
  onSteer,
  crowded = false,
  rail = true,
  active = true,
  tail,
  childAsks,
  view: requestedView = "work",
}: ChatViewProps) {
  const preview = useWorkspacePreview();
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // Whether to keep pinning to the bottom. Cleared once the user scrolls up, so
  // reading back through a transcript isn't yanked forward by incoming deltas.
  const followRef = useRef(true);
  // Where the last pin left the scroller, for telling a scroll the reader made
  // from one the pin's own write queued — see `onScroll`. Every pin goes
  // through `pin` so the two cannot disagree.
  const pinnedTop = useRef(-1);

  // Pads the top so the newest turn starts on a whole pixel. WebKit scrolls in
  // whole pixels, so every backfill step mounting a fractional height above put
  // the turns on screen a different fraction off the grid, and the rounding
  // moved them a pixel per step — a wobble for as long as backfill ran. Measured
  // in an offscreen WKWebView: snapping to device pixels instead still wobbles.
  // The pad rides the node as `--snap`, since the empty state remounts it.
  const lastTurnRef = useRef<HTMLDivElement>(null);
  const snapToPixel = () => {
    const content = contentRef.current;
    const last = lastTurnRef.current;
    if (!content || !last) return;
    const held = parseFloat(content.style.getPropertyValue("--snap")) || 0;
    const offset = last.getBoundingClientRect().top - content.getBoundingClientRect().top - held;
    const extra = Math.max(0, Math.ceil(offset - 1e-3) - offset);
    if (Math.abs(extra - held) < 1e-3) return;
    content.style.setProperty("--snap", `${extra}px`);
  };
  const pin = (el: HTMLElement) => {
    // A pinned view keeps no reading; the next scroll away takes a fresh one.
    topTurn.current = null;
    snapToPixel();
    el.scrollTop = el.scrollHeight;
    pinnedTop.current = el.scrollTop;
  };

  // The same fact as the pin, but as state because the button renders from it.
  // Written from a scroll, a resize and a session switch alike: the transcript
  // growing under a reader who sat still fires no scroll event, and that is
  // exactly when there is newly something below to go to.
  // A window cut off from the live end is never at the bottom, whatever its
  // scroller says: there is more below it to go to. A ref, since the resize
  // observer's callback outlives the render that made it.
  const [atBottom, setAtBottom] = useState(true);
  const attachedRef = useRef(true);
  // `reveal` is declared above the window, so it reaches it through these.
  const turnCountRef = useRef(0);
  const setSpanRef = useRef<(span: Span) => void>(() => {});
  const syncAtBottom = () => {
    const el = scrollRef.current;
    if (el) setAtBottom(attachedRef.current && el.scrollHeight - el.scrollTop - el.clientHeight < AT_BOTTOM_PX);
  };

  const { events, turns, subagentById, commandTaskIds, resultByCallId, editsByCallId, pendingAsks, needsEarlierTasks } = useMemo(
    () => buildTranscript(session?.events ?? [], busy, liveTaskIds),
    [session?.events, busy, liveTaskIds],
  );
  const shownTaskCount = backgroundTaskCount - [...commandTaskIds].filter((id) => liveTaskIds?.has(id)).length;

  const move = useMemo(() => readLocalStorage<{ event: string; name: string; worktree?: string; handoff?: boolean } | null>(
    "carbon.move." + session?.sessionId, null), [session?.sessionId]);
  const cards = useLingeringCards(pendingAsks);
  const view = session && preview && !preview.demo && preview.isAtom(session.sessionId) ? "messages" : requestedView;
  const [expanded, setExpanded] = useState<string>();
  const requests = [
    ...cards.map(ask => ({ ask, owner: session?.sessionId ?? "", child: undefined })),
    ...(childAsks ?? []).map(child => ({ ask: child.ask, owner: child.sessionId, child })),
  ].map(request => ({ ...request, key: request.owner + "/" + request.ask.requestId }));
  const currentRequest = requests.find(r => r.key === expanded);
  const answer = currentRequest?.child?.ask ?? pendingAsks.find(ask => ask.requestId === currentRequest?.ask.requestId);
  const floatingQuestion = !!preview && !preview.demo && active && currentRequest?.ask.type === "questions_asked";
  const decision = useRef<HTMLDivElement>(null);
  const reveal = (key: string) => {
    setExpanded(key);
    const request = requests.find(r => r.key === key);
    if (active && preview && !preview.demo && request?.ask.type === "questions_asked") return;
    // The decision rows draw at the live end alone, so a window cut off from it
    // moves back there first; its commit pins to the bottom, where they sit.
    if (!attachedRef.current) {
      followRef.current = true;
      setSpanRef.current(newest(turnCountRef.current));
    }
    requestAnimationFrame(() => decision.current?.scrollIntoView({ block: "nearest" }));
  };
  const reviewState = useIssueReview(session?.sessionId ?? null, active);
  const proposal = useMemo(() => {
    let latest: { turnKey: string; proposal: NonNullable<ReturnType<typeof splitIssueProposal>["proposal"]> } | null = null;
    for (const turn of turns) {
      for (const item of turn.work) {
        if ("payload" in item && item.payload.type === "assistant_text") {
          const proposal = splitIssueProposal(item.payload.text, false, item.seq).proposal;
          if (proposal) latest = { turnKey: turn.key, proposal };
        }
      }
      const final = splitIssueProposal(turn.finalText ?? "", false, turn.completed?.seq ?? Math.max(0, ...turn.work.flatMap((item) => "seq" in item ? [item.seq] : []))).proposal;
      if (final) latest = { turnKey: turn.key, proposal: final };
    }
    return latest;
  }, [turns]);

  // The plan is copied out of the ask because the ask is the only place it
  // exists: a permission request is never persisted, and the `exit_plan_mode`
  // call beside it carries an empty input. Safe in an effect that re-runs on
  // every session event, since `setPlan` ignores a text it already holds.
  // A child's card is saved under the child, which may never have been opened.
  const sessionId = session?.sessionId ?? null;
  useEffect(() => {
    savePlans(cards.map((ask) => ({ sessionId, ask })));
    if (childAsks) savePlans(childAsks);
  }, [cards, childAsks, sessionId]);
  // A plan approved from another Board client drew no card here to save it.
  useEffect(() => {
    if (sessionId) void loadBoardPlan(sessionId);
  }, [sessionId]);

  // One tick per prompt. A turn with no prompt — a resumed log truncated
  // mid-conversation, or the promptless `init` a background subagent's
  // report-back opens — is not a checkpoint: there is nothing the reader wrote
  // to preview, and jumping to it lands on work with no question above it.
  const checkpoints = useMemo<Checkpoint[]>(
    () =>
      turns.flatMap((turn) => {
        const payload = turn.prompt?.payload;
        if (payload?.type !== "user_message") return [];
        // An image-only prompt has no text to preview, but it is still a place
        // in the conversation, so it gets a tick with a stand-in label.
        const preview =
          payload.text.trim() ||
          (payload.images.length > 1 ? `${payload.images.length} images` : "Image");
        return [{ key: turn.key, preview }];
      }),
    [turns],
  );

  const showRail = rail && checkpoints.length >= RAIL_MIN;
  const [activeTurn, setActiveTurn] = useState<string | null>(null);

  // Which kind of preview is open, not its text: the text grows on every
  // delta and only `StreamingPreview` reads it, so the transcript around it
  // re-renders when a block opens or retires rather than per token.
  const streamingKind = useStreamingKind(session?.sessionId ?? null);

  const lastTurn = turns.at(-1);
  const messagesOnly = view === "messages";
  const openTurn = lastTurn && !lastTurn.completed ? lastTurn : null;
  const streamingTurn = streamingKind === "text" ? openTurn : null;
  const waitingTurn = busy && !compacting && !apiRetry && !cards.length && !streamingTurn ? openTurn : null;

  // A new session resets the pin, or the previous session's scroll position
  // would decide whether this one follows. Must run before the pin effect below,
  // which is why it sits first.
  useLayoutEffect(() => {
    followRef.current = true;
  }, [session?.sessionId]);

  // Keyed on the session too: switching between transcripts with equal event
  // counts must still land at the bottom. A preview *growing* is not a key: the
  // ResizeObserver below re-pins on every height it adds, where keying on the
  // text wrote `scrollTop` and read layout back on every delta.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && followRef.current) pin(el);
    syncAtBottom();
    syncActive();
  }, [session?.sessionId, events.length, streamingKind]);

  // Which turns are mounted. Opening a long session mounts only what fits on
  // screen, and more mount as the reader scrolls toward either edge — see
  // `FIRST_MOUNT` and `MOUNT_CAP` for the measurements. Keyed on the session
  // inside the state rather than reset by an effect, so a switch draws the new
  // session's window on its very first commit instead of one full render later.
  //
  // Held as turn keys, so a turn the live session appends joins a window held
  // at the live end (`end: null`) without moving it, and a page of older turns
  // landing above stays unmounted until the reader scrolls up to it, where an
  // index would have shifted onto the page and mounted it whole.
  const [mount, setMount] = useState<HeldSpan & { sessionId: string | null }>({
    sessionId: null,
    start: null,
    end: null,
  });
  // `tail` replaces the whole arrangement rather than seeding it: a capped
  // transcript draws its newest `tail` turns and mounts nothing else, so the
  // window is a plain count from the end with no state to key and no step to
  // schedule.
  const span = useMemo<Span>(() => {
    if (tail != null) return { start: Math.max(0, turns.length - tail), end: turns.length };
    if (mount.sessionId !== session?.sessionId) return newest(turns.length);
    return resolveSpan(mount, turns);
  }, [tail, turns, mount, session?.sessionId]);
  const attached = span.end >= turns.length;
  attachedRef.current = attached;
  turnCountRef.current = turns.length;
  const setSpan = (next: Span) => {
    const held = session && holdSpan(next, turns);
    if (held) setMount({ sessionId: session.sessionId, ...held });
  };
  setSpanRef.current = setSpan;
  // The opening window is a count from the end until something holds it, so
  // held as keys at once: otherwise, with no step ever needed, each turn the
  // session appended unmounted the oldest one drawn and lost what it had open.
  useLayoutEffect(() => {
    if (tail == null && session && mount.sessionId !== session.sessionId && turns.length) setSpan(span);
  }, [session?.sessionId, turns.length]);
  // A turn that only ran tools, under no prompt or one the user did not type,
  // draws nothing here, and an empty wrapper would still take a gap and a date.
  // Memoized with the stamps below, so a render the turns did not cause — the
  // rail's marker moving, the jump button — leaves every `TurnBlock`'s memo
  // holding.
  const shownTurns = useMemo(
    () => turns.slice(span.start, span.end).filter((turn) =>
      !messagesOnly || turn === streamingTurn || turn === waitingTurn || messageView(turn, resultByCallId).length > 0),
    [turns, span.start, span.end, messagesOnly, streamingTurn, waitingTurn, resultByCallId],
  );
  // Placed over the rows actually drawn, so whatever the messages view hides
  // neither opens a gap nor breaks one. The oldest mounted row always gets one,
  // and loses it once an older row mounts close enough above it.
  // A reply still streaming is placed too, timed from when it opened.
  // Re-renders at midnight or on a zone change, when every label may move.
  const today = useToday();
  const streamingSince = useStreamingSince(session?.sessionId ?? null);
  // The newest answer only exists in a window held at the live end.
  let lastAnswerIndex = -1;
  if (preview && !preview.demo && !messagesOnly && attached) {
    for (let i = shownTurns.length - 1; i >= 0; i--) {
      if (shownTurns[i].completed && shownTurns[i].finalText) {
        lastAnswerIndex = i;
        break;
      }
    }
  }
  const stampedPreview = messagesOnly && streamingTurn && streamingSince ? streamingTurn.key : null;
  // A turn whose stamps read the same keeps the very map it had, or every step
  // and every event re-rendered each mounted turn of the messages view.
  const heldStamps = useRef<ReturnType<typeof transcriptStamps>>(null);
  const stampsByTurn = useMemo(() => {
    const next = transcriptStamps(view, shownTurns, resultByCallId, new Date(), {
      preview: stampedPreview && streamingSince ? { turn: stampedPreview, ts: streamingSince } : undefined,
    });
    const held = heldStamps.current;
    if (next && held) {
      for (const [key, stamps] of next) {
        const old = held.get(key);
        if (old && sameStamps(old, stamps)) next.set(key, old);
      }
    }
    heldStamps.current = next;
    return next;
    // `today` is the clock's key: labels read relative to it.
  }, [view, shownTurns, resultByCallId, stampedPreview, streamingSince, today]);
  const previewStamp = streamingTurn && stampsByTurn?.get(streamingTurn.key)?.get(previewKey(streamingTurn.key));

  // Set from a step's request to its commit, so a burst of scroll events asks
  // for one step rather than one each.
  const stepping = useRef(false);
  // A smooth scroll the app started, a timer until it lands. No step runs
  // meanwhile: its correction writes `scrollTop`, which cuts a glide short.
  const gliding = useRef(0);
  const landing = useRef<(() => void) | null>(null);
  const stopGlide = () => {
    clearTimeout(gliding.current);
    gliding.current = 0;
    landing.current?.();
    landing.current = null;
  };
  const glide = (scroller: HTMLElement, top: number) => {
    stopGlide();
    const land = () => {
      stopGlide();
      reachRef.current();
    };
    gliding.current = window.setTimeout(land, GLIDE_MS);
    scroller.addEventListener("scrollend", land);
    landing.current = () => scroller.removeEventListener("scrollend", land);
    scroller.scrollTo({ top, behavior: "smooth" });
  };
  // Step state belongs to the session that asked for it. A step asked for just
  // before a switch whose new window has the same numbers never commits a change,
  // so nothing else would clear it and this pane would never step again.
  useLayoutEffect(() => {
    stepping.current = false;
    pendingJump.current = null;
    stopGlide();
  }, [session?.sessionId]);

  // The turn at the top of the view and where it sits in the content, so
  // anything that moves it — a step mounting turns above, a turn above growing
  // as a highlight or an image lands — is taken back out of the scroll
  // position and the text being read stays put. Content coordinates, not the
  // pane's: the reader's own scroll moves the pane, and reading it as a move
  // undid the scroll. WebKit has no scroll anchoring to do this, and
  // Chromium's is off on `.chat-scroll`, so the two never both correct one move.
  const topTurn = useRef<{ node: HTMLElement; offset: number } | null>(null);
  const offsetOf = (node: HTMLElement) =>
    node.getBoundingClientRect().top - (contentRef.current?.getBoundingClientRect().top ?? 0);
  const turnAtTop = (scroller: HTMLElement) => {
    const nodes = contentRef.current?.querySelectorAll<HTMLElement>("[data-turn]");
    if (!nodes?.length) return null;
    const edge = scroller.getBoundingClientRect().top;
    // The first turn whose bottom is below the edge; turns are in order, so halve.
    let lo = 0,
      hi = nodes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (nodes[mid].getBoundingClientRect().bottom > edge) hi = mid;
      else lo = mid + 1;
    }
    return nodes[lo];
  };
  const keepTopTurn = (scroller: HTMLElement) => {
    const held = topTurn.current;
    if (!held?.node.isConnected) return;
    const offset = offsetOf(held.node);
    if (Math.abs(offset - held.offset) >= 0.5) scroller.scrollTop += offset - held.offset;
    held.offset = offset;
  };
  // Settles any move still owed before taking the new reading, or a turn that
  // grew in the same frame as a scroll was folded into the baseline and never
  // corrected.
  const holdTopTurn = (scroller: HTMLElement) => {
    keepTopTurn(scroller);
    const node = turnAtTop(scroller);
    topTurn.current = node && { node, offset: offsetOf(node) };
  };
  // A rail jump aimed at a turn not mounted yet, honoured once it is.
  const pendingJump = useRef<string | null>(null);

  // Mounts a step of turns at whichever edge the reader is near, and once the
  // oldest held turn is mounted, reads the next page of the log above it. Run
  // from every scroll and again after each step commits, so a reader parked at
  // an edge keeps filling it one macrotask at a time.
  //
  // Pages are also read once the reader points at or focuses the rail, whose
  // ticks are the one thing listing turns nobody has scrolled to — otherwise it
  // lists only the loaded turns and cannot reach the first prompt. Not on every
  // open: each page moves `olderBefore`, which re-renders all of `App`, and
  // paging an Atom's 587 turns that way put 1.4s of blocked frames back into a
  // switch (#80).
  const olderBefore = session?.olderBefore;
  const [railReached, setRailReached] = useState<string | null>(null);
  const reachRail = () => {
    if (olderBefore != null && sessionId) setRailReached(sessionId);
  };
  useEffect(() => {
    if (!active || !sessionId || olderBefore == null) return;
    if (needsEarlierTasks || (tail == null && railReached === sessionId)) loadOlder(sessionId);
  }, [active, needsEarlierTasks, sessionId, olderBefore, tail, railReached]);
  const reach = () => {
    const el = scrollRef.current;
    if (!el || !session || tail != null || stepping.current || gliding.current) return;
    // A hidden pane measures zero and asks for nothing.
    if (el.clientHeight === 0) return;
    const margin = Math.max(el.clientHeight * REACH_SCREENS, REACH_MIN_PX);
    const above = el.scrollTop;
    const below = el.scrollHeight - el.scrollTop - el.clientHeight;
    let next: Span | null = null;
    if (above < margin) {
      if (span.start > 0) next = stepOlder(span, followRef.current);
      else if (olderBefore != null) loadOlder(session.sessionId);
    }
    if (!next && below < margin && !attached) next = stepNewer(span, turns.length);
    if (!next) return;
    // Past the cap, a step unmounts turns at the far end — but only turns
    // several screens away. The messages view hides most turns and an Atom's
    // are a line or two, so forty of them can be barely more than the screen,
    // and trimming by count alone re-mounted them on every change of direction.
    const far = Math.max(el.clientHeight * KEEP_SCREENS, REACH_MIN_PX * 2);
    //
    // So the cut moves out to the first drawn turn that far away, and a cut
    // with none keeps everything. Judged on drawn turns, since the messages
    // view draws no node for most: a hidden turn costs nothing mounted, and
    // trimming one let a short window trade turns between its edges forever.
    if (next.end < span.end || next.start > span.start) {
      const nodes = new Map<string, HTMLElement>();
      contentRef.current?.querySelectorAll<HTMLElement>("[data-turn]").forEach((n) => nodes.set(n.dataset.turn!, n));
      const view = el.getBoundingClientRect();
      let end = span.end;
      for (let i = next.end; i < span.end; i++) {
        const n = nodes.get(turns[i].key);
        if (n && n.getBoundingClientRect().top - view.bottom >= far) {
          end = i;
          break;
        }
      }
      let start = span.start;
      for (let i = next.start - 1; i >= span.start; i--) {
        const n = nodes.get(turns[i].key);
        if (n && view.top - n.getBoundingClientRect().bottom >= far) {
          start = i + 1;
          break;
        }
      }
      next = { start: Math.min(next.start, start), end: Math.max(next.end, end) };
    }
    if (next.start === span.start && next.end === span.end) return;
    stepping.current = true;
    if (!followRef.current) holdTopTurn(el);
    setSpan(next);
  };
  const reachRef = useRef(reach);
  reachRef.current = reach;
  // A session opening, a page landing above and a turn appended all change
  // what the edges hold with no scroll to notice it by.
  useEffect(() => {
    const timer = setTimeout(() => reachRef.current(), 0);
    return () => clearTimeout(timer);
  }, [session?.sessionId, turns.length]);

  // A step mounts or unmounts turns around what the reader is looking at, so
  // left alone it would shove the view by their height. Pinned, the bottom is
  // re-taken; unpinned, the keeper moves the view by exactly what the turn
  // being read moved.
  useLayoutEffect(() => {
    stepping.current = false;
    const el = scrollRef.current;
    if (!el) return;
    snapToPixel();
    if (followRef.current) pin(el);
    else keepTopTurn(el);
    syncAtBottom();

    const key = pendingJump.current;
    if (key && contentRef.current?.querySelector(`[data-turn="${key}"]`)) {
      pendingJump.current = null;
      jumpToTurn(key, "instant");
    }
    const timer = setTimeout(() => reachRef.current(), 0);
    return () => clearTimeout(timer);
  }, [span.start, span.end]);

  // Which turn the rail marks. Measured from the DOM rather than tracked as
  // state per turn: heights move constantly here — Shiki lands async, a turn
  // collapses, a diff expands — so anything cached from a previous layout is
  // wrong by the time it is read.
  //
  // Throttled to a frame because the pin writes `scrollTop` on every delta, and
  // each measurement forces layout.
  const spyFrame = useRef(0);
  const syncActive = () => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!scroller || !content || !showRail) return;
    if (spyFrame.current) return;

    spyFrame.current = requestAnimationFrame(() => {
      spyFrame.current = 0;
      const nodes = content.querySelectorAll<HTMLElement>("[data-turn]");
      if (nodes.length === 0) return;

      const line = scroller.getBoundingClientRect().top + ACTIVE_LINE_PX;
      // The last turn to start above the line. Scrolled above the first prompt,
      // that is still the first — the transcript can only be read downwards.
      let key = nodes[0].dataset.turn ?? null;
      for (const node of nodes) {
        if (node.getBoundingClientRect().top > line) break;
        key = node.dataset.turn ?? key;
      }

      // At the bottom the final turn often starts below the line and is what
      // the reader is looking at regardless — a short last turn would otherwise
      // never be markable.
      if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 8) {
        key = nodes[nodes.length - 1].dataset.turn ?? key;
      }

      setActiveTurn(key);
    });
  };

  // Scrolls a prompt to the top of the pane and drops the pin — jumping back
  // through the transcript must not be yanked forward by the next delta. The
  // scroll's own `onScroll` re-decides the pin from where it lands, so a jump to
  // the newest turn re-arms it.
  const jumpToTurn = (key: string, behavior: ScrollBehavior = "smooth") => {
    const scroller = scrollRef.current;
    const node = contentRef.current?.querySelector<HTMLElement>(`[data-turn="${key}"]`);
    if (!scroller) return;
    // The rail lists every turn, mounted or not. A tick outside the window
    // moves the window onto it and jumps once the node exists — instantly,
    // since what a glide would pass through is no longer there.
    if (!node) {
      const index = turns.findIndex((turn) => turn.key === key);
      if (index >= 0 && tail == null) {
        pendingJump.current = key;
        followRef.current = false;
        setSpan(around(index, turns.length));
      }
      return;
    }

    const top =
      node.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop -
      JUMP_PAD_PX;

    followRef.current = false;
    setActiveTurn(key);
    if (behavior === "smooth") glide(scroller, Math.max(top, 0));
    else scroller.scrollTo({ top: Math.max(top, 0), behavior });
  };

  useEffect(() => () => {
    cancelAnimationFrame(spyFrame.current);
    stopGlide();
  }, []);

  // The rail overlays the scroller as a sibling rather than sitting inside it,
  // so a wheel over it reaches nothing on its own and the gutter becomes a dead
  // strip for the pointer. Forwarded by hand, but only once the rail itself has
  // no room left — a long session's rail scrolls first.
  const onRailWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const scroller = scrollRef.current;
    if (!scroller) return;

    const rail = e.currentTarget;
    const room =
      e.deltaY < 0
        ? rail.scrollTop > 0
        : rail.scrollTop + rail.clientHeight < rail.scrollHeight - 1;
    if (room) return;

    // Line-mode deltas come from a wheel mouse; trackpads report pixels.
    const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    if (delta < 0) followRef.current = false;
    scroller.scrollTop += delta;
  };

  // Heights change with no React commit involved — Shiki highlighting lands
  // async and grows the content, and the composer growing shrinks this pane from
  // outside. Observing both boxes is the only signal that covers all of it; the
  // callback runs after layout but before paint, so re-pinning here never
  // flickers. Re-armed per session because the empty state unmounts these nodes.
  useEffect(() => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!scroller || !content) return;
    const ro = new ResizeObserver(() => {
      if (followRef.current) pin(scroller);
      else keepTopTurn(scroller);
      syncAtBottom();
      // A turn that grew or collapsed moves every turn under it, with no scroll
      // event to notice it by.
      syncActive();
      reachRef.current();
    });
    ro.observe(scroller);
    ro.observe(content);
    return () => ro.disconnect();
  }, [session?.sessionId]);

  // Unfollow only on an upward gesture, not in onScroll: resize-induced clamp
  // scrolls land at the bottom and pinning writes land at the bottom, so
  // position alone re-confirms the pin — but a wheel-up during streaming must
  // win instantly, before the next delta's pin can yank the view back down.
  const onWheel = (e: React.WheelEvent) => {
    if (e.deltaY < 0) followRef.current = false;
  };

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < AT_BOTTOM_PX;
    // **Only a scroll that moved the view can drop the pin.** A pin is a write
    // to `scrollTop`, and the browser answers that write with a scroll event a
    // frame later — by which time anything landing async in the transcript, a
    // highlight, an image, a backfill step, has grown the content under a view
    // that has not moved. That event reads a position short of the end that
    // nobody scrolled to, and judged on its own it dropped the pin with
    // nothing left to re-arm it: the ResizeObserver a moment behind it re-pins
    // only while the pin holds. Measured on an open landing 66px short with the
    // arrow up, and 550px short on a warm switch. So the event is judged by
    // where it finds the scroller: exactly where the last pin left it means
    // the reader did not touch it. An upward wheel and the rail still clear the
    // pin themselves, and a scrollbar or touch drag moves the position, so
    // every gesture the reader can make is honoured, streaming or not — which
    // is what a height-based reading of the same fact could not manage, since
    // a streaming turn grows on nearly every frame.
    const moved = el.scrollTop !== pinnedTop.current;
    // The end of a window cut off from the live end is not the end: the pin
    // would hold the reader at an old turn while new ones land out of sight.
    if (atEnd && attached) {
      // Re-arming records the position too, or the next event is judged
      // against where an earlier pin left the scroller rather than where the
      // reader just put it.
      followRef.current = true;
      pinnedTop.current = el.scrollTop;
    } else if (moved) {
      followRef.current = false;
    }
    setAtBottom(atEnd && attached);
    syncActive();
    if (!followRef.current) holdTopTurn(el);
    reach();
  };

  // Re-arms the pin as well as scrolling: pressing this is the reader saying they
  // want the live end, so the next delta must not leave them behind again.
  //
  // Smooth only while nothing is arriving. The pin writes `scrollTop` directly on
  // every delta and on every resize, and a direct write cancels an animation
  // mid-glide — so during a turn the smooth scroll would be cut short and land
  // somewhere above the bottom, which is the one place this button must not
  // leave you.
  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    followRef.current = true;
    // Cut off from the live end, the newest turns are not mounted to glide to:
    // the window moves back onto them and the step's commit pins.
    if (!attached) {
      setSpan(newest(turns.length));
      return;
    }
    if (busy) el.scrollTo({ top: el.scrollHeight, behavior: "auto" });
    else glide(el, el.scrollHeight);
  };

  // Bound whether or not the button is drawn: the button is the affordance for
  // this, not its gate, and pressing it while already at the bottom re-arms the
  // pin — which is the useful half when a turn has scrolled you off it.
  useHotkey("chat.bottom", () => {
    if (active && session) scrollToBottom();
  });

  // One object per session rather than per render: every file-path span in
  // every message reads this context, and a fresh value re-renders all of them
  // through `Markdown`'s memo.
  const cwd = session?.cwd;
  const issueDrafting = !!reviewState.value || (!reviewState.loaded && !!proposal);
  const canReply = active && !!hasComposer && !answer && !preview?.demo;
  const chatSession = useMemo(
    () => ({ cwd: cwd ?? null, sessionId, issueDrafting, canReply }),
    [cwd, sessionId, issueDrafting, canReply],
  );

  // The shell hands these down as fresh arrows on every render, which would
  // defeat `TurnBlock`'s memo; the rows only need whichever is current.
  const callbacks = useRef({ onOpenSubagent, onOpenSession, onStopTask, sessionId });
  callbacks.current = { onOpenSubagent, onOpenSession, onStopTask, sessionId };
  const openSubagent = useCallback((id: string) => callbacks.current.onOpenSubagent(id), []);
  const stopTask = useCallback((taskId: string) => {
    const { onStopTask, sessionId } = callbacks.current;
    if (sessionId) onStopTask?.(sessionId, taskId);
  }, []);
  const openSession = useCallback((id: string) => callbacks.current.onOpenSession(id), []);

  // With no session there is no transcript to draw; AppShell centers the
  // composer and skips this pane entirely. A session still being read draws the
  // same nothing, but inside the arrangement it is about to fill — see
  // `shownSession` in App.
  if (!session) return null;

  const composerId = floatingQuestion && hasComposer ? session.sessionId : undefined;
  const card = currentRequest && (currentRequest.child ?
    <ChildAskCard key={currentRequest.key} child={currentRequest.child} onOpenSession={openSession}
      composerId={composerId}
      onRespondPermission={onRespondPermission} onAnswerQuestions={onAnswerQuestions} /> :
    <AskCard key={currentRequest.key} sessionId={currentRequest.owner} ask={currentRequest.ask}
      autoFocus={active} composerId={composerId}
      onRespondPermission={onRespondPermission} onAnswerQuestions={onAnswerQuestions} onViewPlan={onOpenPlan} />);

  return (
    // What decides whether the rail fits is the width of *this pane*, which the
    // sidebar and the right panel both take from. On a 1440px window with both
    // open the chat column fills the pane and the rail would sit on top of the
    // text, so it goes; open one of them, or run wider, and the gutter is there.
    //
    // The session rides a context because the things that read it are leaves — a
    // `@mention` and a file link, several components down. See `useChatSession`.
    <ChatSessionContext value={chatSession}>
    <SentMessageEditorProvider session={session} busy={busy}>
      <div className="relative h-full">
        <div
          ref={scrollRef}
          onScroll={onScroll}
          onWheel={onWheel}
          onDoubleClick={selectInlineCode}
          className="chat-scroll h-full overflow-y-auto"
        >
          <div
            ref={contentRef}
            className="chat-messages mx-auto flex max-w-3xl flex-col gap-4 px-6 pt-[calc(1.5rem+var(--snap,0px))] pb-6"
          >
            {shownTurns.map((turn, i) => (
              // The wrapper is what the rail measures and scrolls to, and stands in
              // for the block as the flex item.
              <div
                key={turn.key}
                data-turn={turn.key}
                className="chat-turn"
                ref={i === shownTurns.length - 1 ? lastTurnRef : undefined}
              >
                <TurnBlock
                  turn={turn}
                  subagentById={subagentById}
                  resultByCallId={resultByCallId}
                  editsByCallId={editsByCallId}
                  onOpenSubagent={openSubagent}
                  onStopTask={stopTask}
                  onOpenSession={openSession}
                  view={view}
                  stamps={stampsByTurn?.get(turn.key)}
                  live={turn === waitingTurn}
                  streamingActivity={turn === waitingTurn && (streamingKind === "thinking" || streamingKind === "tool")}
                  thinkingTokens={turn === waitingTurn ? working?.tokens : undefined}
                  writingAt={turn === streamingTurn ? streamingSince : undefined}
                  footer={turn === streamingTurn ? (
                    <>
                      {previewStamp && <TimeStamp {...previewStamp} />}
                      <StreamingPreview sessionId={session.sessionId} atom={messagesOnly} />
                    </>
                  ) : turn === waitingTurn && messagesOnly ? (
                    <AtomProgress sessionId={session.sessionId}/>
                  ) : undefined}
                />
                {i === lastAnswerIndex && turn.finalText && <ThreadPullSummary text={turn.finalText} />}
                {proposal?.turnKey === turn.key && reviewState.value && (
                  <div className="mt-4"><IssueReview sessionId={session.sessionId} proposal={proposal.proposal}
                    review={reviewState.value} error={reviewState.error} saving={reviewState.saving} busy={busy} /></div>
                )}
                {move?.event && (turn.completed?.id === move.event || turn.prompt?.id === move.event || turn.work.some(item => "id" in item && item.id === move.event)) &&
                  <div className="mt-4">{move.handoff ? <CloudHandoffMark><CloudReady /></CloudHandoffMark> :
                    <div className="machine-move"><span><MonitorSmartphone size={13}/>
                      Moved to {move.name}{move.worktree && " in a new worktree · " + move.worktree}
                    </span></div>}</div>}
              </div>
            ))}

            {/* What follows belongs at the live end. A window cut off from it would
                draw these under an old turn, as if the conversation ended there;
                the jump button and `ConversationActions` stand in meanwhile. */}
            {attached && <>
            {reviewState.value && (reviewState.value.draft.title || reviewState.value.created) && !shownTurns.some((turn) => turn.key === proposal?.turnKey) && (
              <div className="mt-4"><IssueReview sessionId={session.sessionId} proposal={proposal?.proposal ?? reviewState.value.draft}
                review={reviewState.value} error={reviewState.error} saving={reviewState.saving} busy={busy} /></div>
            )}
            <CloudHandoff sessionId={session.sessionId} />
            <SecretRequests sessionId={session.sessionId} active={active} />
            {requests.map(({ key, ask }) => (
              <div key={key} className="workspace-decision atom-merge" ref={expanded === key ? decision : null}>
                <DecisionButton className="atom-approval text-chat leading-normal" aria-expanded={expanded === key}
                  onClick={() => expanded === key ? setExpanded(undefined) : reveal(key)}>
                  {decisionLabel(ask)}
                </DecisionButton>
                {expanded === key && !floatingQuestion && <div className="mt-2">{card}</div>}
              </div>
            ))}

            {/* Named by this pane's own session, so a split's unfocused pane
                steers its own turn and nobody else's. */}
            <QueuedMessages
              messages={queuedMessages}
              onSteer={onSteer && ((id) => onSteer(session.sessionId, id))}
            />

            {shownTaskCount > 0 && (
              <BackgroundTasksIndicator
                count={shownTaskCount}
                agentIds={[...subagentById.values()]
                  .filter((run) => !run.done && run.taskId !== null && liveTaskIds?.has(run.taskId))
                  .map((run) => run.id)}
                onOpen={onOpenSubagentPanel}
              />
            )}

            {/* Live rather than a settled row: rewriting the conversation into a
                summary takes seconds on a small context and minutes on a full
                one, with nothing else on screen to explain the wait. */}
            {compacting && <OrbLine state="compacting" label="Compacting context" />}

            {apiRetry && (
              <ApiRetryIndicator
                attempt={apiRetry.attempt}
                maxRetries={apiRetry.maxRetries}
                status={apiRetry.status}
                reason={apiRetry.reason}
              />
            )}
            </>}
          </div>
        </div>

        {/* Centred on the pane and outside the scroller, so it holds its place
            while the transcript moves under it — the rail's own arrangement. Sits
            low enough to read as belonging to the composer's edge rather than
            floating over the last message. */}
        {preview && !preview.demo ? (
          <ConversationActions sessionId={session.sessionId} busy={busy} agents={subagentById} onAgent={openSubagent}
            onLatest={atBottom ? undefined : scrollToBottom} requests={requests} reveal={reveal} onStop={onStop}
            minimize={() => setExpanded(undefined)}>
            {floatingQuestion && answer && card}
          </ConversationActions>
        ) : preview?.ThreadActions && !preview.isAtom(session.sessionId) ? (
          <preview.ThreadActions key={session.sessionId} sessionId={session.sessionId} busy={busy}
            turnKey={turns.at(-1)?.key} agents={subagentById} onAgent={openSubagent} onLatest={atBottom ? undefined : scrollToBottom} />
        ) : !atBottom && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                // `secondary` for its fill, not its emphasis: this floats over moving
                // text, so it needs an opaque surface the way a menu does. `outline`'s
                // is `--input` at 30% — 4.5% white — which the transcript scrolls
                // straight through, and the vibrancy block veils `--card` and
                // `--muted` but deliberately leaves `--secondary` alone.
                variant="secondary"
                size="icon-sm"
                aria-label="Scroll to bottom"
                onClick={scrollToBottom}
                className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border-border shadow-sm"
              >
                <ArrowDown />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-none whitespace-nowrap">
              Scroll to bottom
              <ShortcutKeys ids={["chat.bottom"]} />
            </TooltipContent>
          </Tooltip>
        )}

        {showRail && (
          <CheckpointRail
            checkpoints={checkpoints}
            activeKey={activeTurn}
            onSelect={jumpToTurn}
            onWheel={onRailWheel}
            onReach={reachRail}
            dimmed={crowded}
            // Centred vertically and outside the scroller, so it holds still while
            // the transcript moves under it.
            className="absolute left-1.5 top-1/2 -translate-y-1/2"
          />
        )}
      </div>
    </SentMessageEditorProvider>
    </ChatSessionContext>
  );
}

/// Only the preview subscribes to growing prose. The rest of the turn sees block boundaries.
function StreamingPreview({ sessionId, atom }: { sessionId: string; atom: boolean }) {
  const block = useStreamingBlock(sessionId);
  if (!block?.text || block.type !== "text") return null;
  const message = <AssistantMessage key={`${sessionId}:${block.ts}:${block.index}`} text={block.text} streaming />;
  return atom ? <div className="atom-message">{message}</div> : message;
}
