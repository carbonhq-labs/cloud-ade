import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type FormEvent, type MutableRefObject, type ReactNode } from "react";
import Segmented from "@/components/Segmented";
import type { Viewport } from "@ui-sdk/core";
import { CanvasTheme } from "../CanvasTheme";
import { Layers } from "lucide-react";
import { SidebarFrame } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { TitleInput } from "@/components/layout/ViewTabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CanvasCommentTarget, CanvasComposerSlot, CanvasInspectorSlot } from "@/lib/canvasChat";
import { canvasKey, type CanvasFile } from "@/lib/canvasFile";
import { EmbeddedCanvas, useEditorStatus } from "@/lib/canvasWindow";
import type { Project } from "@/types/events";
import type { Document } from "../document";
import { holdsLayer, type DraftLock } from "../draftLock";
import { useCanvasDocument, useCanvasSaving, type CanvasSession } from "../useCanvasDocument";
import { ComponentsNotice, EditorInspector, EditorNav, EditorNotice, EditorRoot, EditorStage, useEditorPages, useEditorState, type CanvasSdkApi } from "./parts";
import { EditorTransfer, ImportTool, TransferActions, TransferNotice } from "./Transfer";
import { LayerMenu } from "./LayerMenu";
import { useAgentPresence, usePreviewAgent } from "./useAgentPresence";
import type { Agent } from "./primitive";
import { useViewCommands } from "./useViewCommands";

/**
 * The canvas editor as the app mounts it (CBN-267): a canvas file, opened and saved through its
 * `CanvasSession`, inside the shell's sidebar, stage and inspector. The editing itself is
 * [parts.tsx](./parts.tsx); this is the file, the chrome and the notices around it.
 */
export function CanvasEditor({
  file,
  projects,
  collapsed,
  controlsOpen = true,
  sidebarStyle,
  onPeekHover,
  onPeekNavigate,
  resizeHandle,
  libraryError,
  onRename,
  onUse,
  apiRef,
  rememberView = true,
}: {
  file: CanvasFile;
  projects: Project[];
  collapsed: boolean;
  controlsOpen?: boolean;
  sidebarStyle?: CSSProperties;
  onPeekHover?: (over: boolean) => void;
  onPeekNavigate?: () => void;
  resizeHandle?: ReactNode;
  libraryError?: string;
  /** Absent where the file cannot be renamed, as in the demos. */
  onRename?: (name: string) => void;
  onUse?: () => void;
  apiRef?: MutableRefObject<CanvasSdkApi | null>;
  /**
   * Reopens each page at the view it last had, and the layers panel with the same layers open.
   * The demo turns it off, so its checks start alike, with every layer open.
   */
  rememberView?: boolean;
}) {
  const embedded = useContext(EmbeddedCanvas);
  const { doc, preview, previewOwner, waiting, joining, error, conflict, repairs, refused, session } = useCanvasDocument(file);
  const target = useContext(CanvasCommentTarget);
  const composer = useContext(CanvasComposerSlot);
  useEditorStatus(canvasKey(file), !!doc, doc ? "" : error);
  const root = useRef<HTMLElement>(null);
  const focused = useRef<Element | null>(null);
  const [renaming, setRenaming] = useState(false);
  useEffect(() => {
    if (!embedded) root.current?.focus({ preventScroll: true });
  }, [!!doc, embedded]);

  // An agent's draft is what the board shows while it lasts. What it drafts is held, and the
  // reader's edits elsewhere go on their own document and the draft both. A server that ends a
  // draft when its file moves gives no lock, so there the whole canvas is held.
  const own = useRef<CanvasSdkApi | null>(null);
  const api = apiRef ?? own;
  const draft = doc ? preview : null;
  const lock = session.lock();
  const frozen = joining || (!!draft && !lock);
  const themeLocked = frozen || !!lock?.tokens.size;
  const agent = usePreviewAgent(draft || waiting || joining ? previewOwner : null, file.project);
  useAgentPresence(api, doc, draft, previewOwner, agent, !!waiting);
  useLayoutEffect(() => {
    session.typingIn = (lock, saved, next) => {
      const at = document.activeElement;
      const typed = at instanceof HTMLElement && (at.isContentEditable || at.matches("input, textarea")) && (root.current?.contains(at) || at === focused.current);
      const shown = api.current?.view();
      if (!typed || !shown) return;
      const { editing, selected, page } = shown;
      const taken = (id: string) => holdsLayer(lock, saved, id) || holdsLayer(lock, next, id);
      const layers = editing ? [editing] : selected;
      if (lock.tokens.size || (layers.length ? layers.some(taken) : lock.pages.has(page))) return () => at.blur();
    };
    return () => {
      session.typingIn = undefined;
    };
  }, [api, session]);
  const [mode, setMode] = useState<"Design" | "Theme">("Design");
  // Each page's last view, kept on this machine: a huge page must not open fitted, which draws
  // every layer, so it reopens where the reader left it.
  const viewKey = "canvas-view:" + canvasKey(file);
  const views = useMemo<Record<string, Viewport>>(() => {
    try {
      return JSON.parse(localStorage.getItem(viewKey) ?? "{}");
    } catch {
      return {};
    }
  }, [viewKey]);
  useEffect(() => {
    const editor = api.current;
    if (!rememberView || !doc || !editor) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = editor.camera.subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const { page, viewport } = editor.view();
        views[page] = viewport;
        try {
          localStorage.setItem(viewKey, JSON.stringify(views));
        } catch {
          /* a full store only loses the reopen view */
        }
      }, 400);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!doc, rememberView, viewKey, views]);
  // Which layers are open in the panel, kept on this machine like the view: folding is the
  // reader's, so it never reaches the document or the agents reading it.
  const foldKey = "canvas-layers-open:" + canvasKey(file);
  const openLayers = useMemo<string[] | "all">(() => {
    if (!rememberView) return "all";
    try {
      const saved = JSON.parse(localStorage.getItem(foldKey) ?? "[]");
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  }, [foldKey, rememberView]);
  const keepOpenLayers = (open: string[]) => {
    if (!rememberView) return;
    try {
      localStorage.setItem(foldKey, JSON.stringify(open));
    } catch {
      /* a full store only loses what was open */
    }
  };
  useViewCommands({ api, root, focusedField: focused, session, mode, setMode, hasNavigation: !embedded && (!collapsed || !!onPeekHover) });

  const nav = (content: ReactNode) =>
    (!collapsed || onPeekHover) && (
      <SidebarFrame onPeekHover={onPeekHover}>
        <aside
          className="cs-nav"
          style={sidebarStyle}
          aria-label="Canvas navigation"
          onClickCapture={
            onPeekNavigate &&
            ((event) => {
              if (event.target instanceof Element && event.target.closest("button, input, select, textarea, label")) onPeekNavigate();
            })
          }
        >
          {!collapsed && resizeHandle}
          <header className="cs-title">
            <Layers size={15} />
            {renaming && onRename ? (
              <strong className="cs-title-field">
                <TitleInput title={file.name} label="Canvas name" onSave={onRename} onDone={() => setRenaming(false)} />
              </strong>
            ) : onRename ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button type="button" className="cs-title-name" onClick={() => setRenaming(true)}>
                    <strong>{file.name}</strong>
                  </button>
                </TooltipTrigger>
                <TooltipContent>Rename</TooltipContent>
              </Tooltip>
            ) : (
              <strong>{file.name}</strong>
            )}
          </header>
          {doc && <Segmented label="Canvas navigation mode" className="ce-tabs" value={mode}
            options={[{ value: "Design", label: "Design" }, { value: "Theme", label: "Theme" }]} onPick={setMode} />}
          <div className="cs-scroll">{content}</div>
        </aside>
      </SidebarFrame>
    );
  // `ce-editor` stays on the root: composerFocus.ts reads it to leave typing in the editor alone.
  const frame = {
    className: "ce-editor cs-app",
    "aria-label": "Canvas: " + file.name,
    tabIndex: -1,
    "data-canvas-key": canvasKey(file),
    onFocusCapture: (e: FocusEvent) => { focused.current = e.target; },
    onInputCapture: (e: FormEvent) => {
      if (e.target instanceof Element && e.target.matches("textarea,input[type=color]")) session.groupInput(e.target);
    },
    onPointerDownCapture: onUse,
    onKeyDownCapture: onUse,
  };
  // The composer floats over the stage inside the editor's root, so its keys stop here
  // rather than reaching the editor's shortcuts.
  const floating = composer && <div onKeyDown={(e) => e.stopPropagation()}>{composer}</div>;

  if (!doc)
    return (
      <section ref={root} {...frame}>
        {nav(null)}
        <div className="cs-stage">
          <div className="cs-load" role={error ? "alert" : "status"}>
            {error || "Opening canvas…"}
            {error && (
              <Button size="sm" onClick={() => void session.load()}>
                Retry
              </Button>
            )}
          </div>
          {floating && <div className="cs-hud cs-hud-end">{floating}</div>}
        </div>
      </section>
    );

  const notices = (
    <>
      <EditorNotice />
      <TransferNotice />
      <ComponentsNotice file={session.file} />
      {joining && !error && (
        <div className="cs-notice" role="status" data-testid="canvas-draft-loading">
          <span className="cs-agent-dot" style={{ background: agent?.color }} />
          <span className="min-w-0 flex-1">Loading {agent?.name ? `${agent.name}’s` : "an agent’s"} draft. You can edit once it’s here.</span>
        </div>
      )}
      {waiting ? (
        <WaitingDraft key={waiting} session={session} agent={agent} stale={!draft} />
      ) : draft && (
        <ActiveDraft session={session} agent={agent} held={lock && heldName(lock, draft)} />
      )}
      {repairs.length > 0 && (
        <div className="cs-notice" role="status" data-testid="canvas-repaired">
          <span>This canvas was damaged, and Carbon repaired it to open it. {repairs.join(" ")}</span>
          <Button size="sm" variant="secondary" onClick={() => session.dismiss("repairs")}>Dismiss</Button>
        </div>
      )}
      {refused && (
        <div className="cs-notice" role="alert" data-testid="canvas-refused">
          {refused}
          <Button size="sm" variant="secondary" onClick={() => session.dismiss("refused")}>Dismiss</Button>
        </div>
      )}
      {libraryError && (
        <p className="cs-notice" role="alert">
          {libraryError}
        </p>
      )}
      {error && (
        <div role="alert" className="cs-notice">
          {error}
          <RetrySave session={session} conflict={conflict} joining={joining} />
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              if (window.confirm("Discard unsaved edits and reload this canvas?")) void session.load();
            }}
          >
            Reload from disk
          </Button>
        </div>
      )}
    </>
  );
  const inspector = !embedded && controlsOpen;
  return (
    <EditorRoot
      ref={root}
      {...frame}
      apiRef={api}
      document={draft ?? doc}
      locked={frozen}
      lock={lock}
      canAsk={!!target}
      view={rememberView ? (page) => views[page] : undefined}
      openLayers={openLayers}
      onOpenLayersChange={keepOpenLayers}
      // The session's document can move under the editor, on an agent's edit or another window's.
      // An edit made from the older one is refused, and the editor then shows what the session has.
      onDocumentChange={(next, { base, group }) => session.edit(next, base, group)}
      onUndo={() => void session.travel(false)}
      onRedo={() => void session.travel(true)}
    >
      <EditorTransfer root={root} session={session}>
      {nav(mode === "Theme" ? (
        <div className="cs-theme" inert={themeLocked} key={themeLocked ? "locked" : "editable"}>
          <CanvasTheme readOnly={themeLocked} doc={draft ?? doc} project={file.project} projects={projects}
            change={apply => api.current?.write(apply)} />
        </div>
      ) : <LayerMenu><div className="contents"><EditorNav /></div></LayerMenu>)}
      <LayerMenu>
      <div className="cs-stage">
        <EditorStage file={session.file} history={{ undo: session.canTravel(false), redo: session.canTravel(true) }} extra={<ImportTool />} />
        <div className="cs-hud">
          {embedded && <PageSwitch name={file.name} />}
          {!inspector && <div className="cs-stage-notices">{notices}</div>}
          <span className="cs-hud-fill" />
          {floating}
        </div>
      </div>
      </LayerMenu>
      {!embedded && (
        <aside className="cs-inspector" hidden={!controlsOpen} aria-label="Canvas inspector">
          <header className="cs-inspector-head">
            <SaveStatus session={session} />
          </header>
          {controlsOpen && notices}
          <div className="cs-scroll">
            <EditorInspector actions={<TransferActions />} />
            <IdleInspector />
          </div>
        </aside>
      )}
      </EditorTransfer>
    </EditorRoot>
  );
}

/** "Saving…" while a save runs. Its own component, so a save re-renders this label and not the editor. */
function SaveStatus({ session }: { session: CanvasSession }) {
  return <span aria-live="polite">{useCanvasSaving(session) ? "Saving…" : "Inspector"}</span>;
}

/** What the draft works in, by name where it is one frame. */
function heldName({ roots }: DraftLock, draft: Document) {
  const layers = draft.elements.filter((l) => roots.has(l.id));
  return layers.length === 1 ? ` “${layers[0].name}”` : layers.length ? ` ${layers.length} layers` : "";
}

/** Runs one answer to a draft at a time, and keeps what the server said against it. */
function useDraftAnswer() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const answer = async (send: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await send();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, answer };
}

/** An agent is drafting. `held` names what it holds, or is null where an older server locks it all and can't stop it. */
function ActiveDraft({ session, agent, held }: { session: CanvasSession; agent: Agent | null; held: string | null }) {
  const { busy, error, answer } = useDraftAnswer();
  return (
    <div className="cs-notice" role="status" data-testid="canvas-agent-notice">
      <span className="cs-agent-dot" style={{ background: agent?.color }} />
      <span className="min-w-0 flex-1">
        {agent?.name || "An agent"} is editing{held ?? ""}.{" "}
        {held === null ? "The canvas unlocks when its edits are saved or dropped." : "You can edit everything else."}
      </span>
      {held !== null && (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void answer(() => session.stopDraft())}>
          Stop
        </Button>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

/** An agent's turn ended before it saved, or the reader stopped it: the draft holds its frames until the reader answers. */
function WaitingDraft({ session, agent, stale }: { session: CanvasSession; agent: Agent | null; stale: boolean }) {
  const { busy, error, answer } = useDraftAnswer();
  const settle = (keep: boolean) => answer(() => session.settleDraft(keep));
  return (
    <div className="cs-notice" role="status" data-testid="canvas-agent-notice">
      <span className="cs-agent-dot" style={{ background: agent?.color }} />
      <span>
        {agent?.name || "An agent"} left an unfinished draft.
        {stale && " The canvas has changed since, so it can't be kept."}
      </span>
      <span className="flex gap-1">
        {!stale && (
          <Button size="sm" disabled={busy} onClick={() => void settle(true)}>
            Keep
          </Button>
        )}
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void settle(false)}>
          Discard
        </Button>
      </span>
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

function RetrySave({ session, conflict, joining }: { session: CanvasSession; conflict: boolean; joining: boolean }) {
  return (
    <Button size="sm" disabled={useCanvasSaving(session)} onClick={() => void (conflict ? session.keepMine() : session.flush())}>
      {conflict ? "Keep my edits" : joining ? "Load the draft again" : "Retry save"}
    </Button>
  );
}

/** The host's slot under Page, outside the inspector's lock so it stays usable while an agent edits. */
function IdleInspector() {
  const slot = useContext(CanvasInspectorSlot);
  const { selected } = useEditorState();
  return slot && !selected.length ? <div className="cs-inspector-idle">{slot}</div> : null;
}

/** A session's Design tab has no sidebar, so the file's name and its pages sit on the stage. */
function PageSwitch({ name }: { name: string }) {
  const { pages, page, setPage } = useEditorPages();
  return (
    <div className="cs-page-switch">
      <span>{name}</span>
      {pages.length > 1 && (
        <SelectField
          label="Canvas page"
          value={page}
          options={pages.map((p) => ({ value: p.id, label: p.name }))}
          onChange={setPage}
          size="sm"
          className="max-w-52 shrink"
        />
      )}
    </div>
  );
}
