import { useLanguage, useTranslate } from "@/lib/i18n";
import { useContext, useEffect, useEffectEvent, useLayoutEffect, useReducer, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { canvasChords } from "@/lib/canvasChords";
import type { AskCamera, AskScene, BoardTurn } from "@/lib/canvasAsk";
import { CanvasAskTarget, CanvasComposerSlot } from "@/lib/canvasChat";
import { canvasKey, canvasPath, type CanvasFile } from "@/lib/canvasFile";
import { canvasLook } from "@/lib/canvasLook";
import { EmbeddedCanvas, useEditorStatus } from "@/lib/canvasWindow";
import { openLink } from "@/lib/openLink";
import { cn } from "@/lib/utils";
import { CanvasAsk } from "./CanvasAsk";
import { CanvasChatWidth } from "./composerMotion";
import { CanvasBar, CanvasRailSlot, type CanvasBarState } from "./CanvasBar";
import { displayPath, invoke, listen, LOCAL, serverOfPath } from "@/lib/transport";
import type { Attachment } from "@/types/events";
import "./editor.css";

/// What a server answers for a canvas it has opened: where its page is, and what `canvas_file`
/// events call the file.
export type Opened = { path: string; design: string; port: number; token: string };

type FileEvent = { event: "saved" | "changed" | "legacy" | "closed"; path?: string } | { event: "trouble"; path: string; error: string | null };

type FromFrame =
  | { kind: "ready" | "lost" | "focus" }
  | { kind: "failed"; reason: string }
  | { kind: "key"; init: KeyboardEventInit }
  | { kind: "link"; url: string }
  | { kind: "board"; board: Board }
  | { kind: "bar"; bar: CanvasBarState }
  | { kind: "ask"; on: boolean }
  | ({ kind: "layers" } & AskScene)
  | { kind: "camera"; camera: AskCamera }
  | { kind: "crop"; id: number; bytes: ArrayBuffer | null }
  | { kind: "here"; state: Record<string, unknown> | null }
  | { kind: "follow" }
  | { kind: "download"; name: string; bytes: ArrayBuffer };

/// Where the drawing shows between the editor's panels, in the frame's own pixels.
type Board = { x: number; y: number; width: number; height: number };

type Page = { path: string; src: string; at: number };

/// The others on a shared canvas, as the board draws them, and what it says back.
export type CanvasPeople = {
  here: { seat: string; name: string; color: string; agent: boolean; own: boolean; state: Record<string, unknown> | null }[];
  /// Whose view the board keeps to.
  follow: string | null;
  /// This window's reader moved away from who they followed.
  onLeave: () => void;
  onShow: (state: Record<string, unknown> | null) => void;
};

/** A canvas file of an attached project, in the editor. */
export function CanvasEditor({ file, shown, onUse, libraryError }: { file: CanvasFile; shown?: boolean; onUse?: () => void; libraryError?: string }) {
  const open = () => invoke<Opened>("canvas_open", { projectPath: file.project, folder: file.folder, name: file.name, archived: false });
  return <CanvasFrame name={canvasKey(file)} server={serverOfPath(file.project)} open={open} shown={shown}
    marks={{ title: file.name, url: displayPath(canvasPath(file)) }} onUse={onUse} notice={libraryError} />;
}

/**
 * The editor itself: Design, built to WebAssembly, in a page its server hands out on a loopback port.
 * It is a frame because it owns its whole page, and because WebKit gives a graphics device to a
 * loopback page alone. Everything the two say to each other goes through `postMessage`.
 */
export function CanvasFrame({ name, server, open, shown = true, marks, people, controls, over, onUse, onSaved, notice, offline }: {
  /** Which canvas this is. The caller keys on it, so it never changes under a mounted frame. */
  name: string;
  server: string;
  open: () => Promise<Opened>;
  /** False keeps it open and out of sight behind another tab, so coming back to it loads nothing. */
  shown?: boolean;
  /** What Ask's notes call this canvas. Without it there is no Ask. */
  marks?: { title: string; url: string };
  /** Only on a canvas others have open too. */
  people?: CanvasPeople;
  /** Goes before the editor's own controls in the bar. */
  controls?: ReactNode;
  /** Laid over the board. */
  over?: ReactNode;
  onUse?: () => void;
  onSaved?: () => void;
  notice?: string;
  /** What is drawn stays on this computer for now. */
  offline?: boolean;
}) {
  const tr = useTranslate();
  const embedded = useContext(EmbeddedCanvas);
  const composer = useContext(CanvasComposerSlot);
  const frame = useRef<HTMLIFrameElement>(null);
  const [page, setPage] = useState<Page | null>(null);
  // Bumped to load the page anew, where opening again alone leaves a page that can reconnect.
  const [loads, reload] = useReducer((n: number) => n + 1, 0);
  const [ready, setReady] = useState(false);
  const [board, setBoard] = useState<Board | null>(null);
  const [bar, setBar] = useState<CanvasBarState | null>(null);
  const [failure, setFailure] = useState("");
  const [trouble, setTrouble] = useState("");
  useEditorStatus(name, ready, failure, shown);
  const onSidebar = useContext(CanvasRailSlot)?.onSidebar;
  // Not known while the page loads, when the rail keeps the last width rather than sliding its tabs twice.
  const sidebar = bar && board ? (bar.layers ? board.x : 0) : null;
  useLayoutEffect(() => { if (shown && sidebar !== null) onSidebar?.(sidebar); }, [onSidebar, sidebar, shown]);

  const chatNow = useEffectEvent(() => chat);
  const start = useEffectEvent(async (current: () => boolean) => {
    try {
      const opened = await open();
      const port = await invoke<number>("canvas_editor_port", { server, port: opened.port });
      if (!current()) return;
      const hash = new URLSearchParams({ token: opened.token, look: canvasLook(), chat: String(chatNow()), ...(askTarget && marks && { asks: "1" }) });
      const address = `http://127.0.0.1:${port}/design/${opened.design}`;
      setFailure("");
      const same = page?.src.startsWith(`${address}#token=${opened.token}&`);
      if (!same) setReady(false);
      setPage({ path: opened.path, src: page && same ? page.src : `${address}#${hash}`, at: Date.now() });
    } catch (error) {
      if (current()) setFailure(String(error));
    }
  });
  const [opens, reopen] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    let live = true;
    void start(() => live);
    return () => { live = false; };
  }, [opens]);
  const again = () => {
    setReady(false);
    setBar(null);
    setFailure("");
    setPage(null);
    reload();
    reopen();
  };

  const onFile = useEffectEvent(({ payload, server: from }: { payload: FileEvent; server: string }) => {
    // No path is the whole engine gone, and every canvas with it.
    if (from !== server || !page || (payload.path && payload.path !== page.path)) return;
    if (payload.event === "trouble") setTrouble(payload.error ?? "");
    if (payload.event === "saved") onSaved?.();
    if (payload.event !== "closed") return;
    // One that ends as soon as it opens would be opened for ever.
    if (Date.now() - page.at > 5000) reopen();
    else {
      setPage(null);
      setFailure(tr("The canvas closed right after it opened."));
    }
  });
  useEffect(() => {
    const off = listen<FileEvent>("canvas_file", (event) => onFile(event));
    return () => { void off.then((remove) => remove()); };
  }, []);

  const post = (message: { kind: string; [field: string]: unknown }) =>
    frame.current?.contentWindow?.postMessage({ carbon: true, ...message }, page ? new URL(page.src).origin : "*");
  const focus = () => {
    frame.current?.focus();
    post({ kind: "focus" });
  };
  const idle = () => !document.activeElement || document.activeElement === document.body;
  const run = (id: string) => {
    post({ kind: "command", id });
    // A click out here takes the keyboard from the editor and gives it to nothing.
    if (idle()) focus();
  };
  const exports = useRef<{ name: string; bytes: ArrayBuffer }[]>([]);
  const saveExports = async () => {
    const files = exports.current.splice(0).map(({ name, bytes }) => ({ name, data: base64(bytes) }));
    await invoke("save_canvas_exports", { files }).catch((error) => setTrouble(String(error)));
  };

  // The editor's tools stand level with the chat, and give way to it.
  const [chatWidth, setChatWidth] = useState(0);
  const askTarget = useContext(CanvasAskTarget);
  const asks = !!askTarget && !!marks;
  const tools = asks ? TOOLS + ASK : TOOLS;
  const beside = chatFitsBeside(board, tools);
  const chat = composer && (beside || (chatWidth <= FOLDED && board && board.width >= tools + FOLDED + EDGE * 3)) ? chatWidth : 0;
  const language = useLanguage();
  const localize = useEffectEvent(() => post({ kind: "command", id: `language:${language}` }));
  useEffect(() => { if (ready) localize(); }, [ready, language]);
  const makeRoom = useEffectEvent(() => post({ kind: "command", id: `chat:${chat}` }));
  // The page takes its chat along as it hides, and the tools would slide back into place on the return.
  useEffect(() => { if (ready && shown && frame.current?.offsetWidth) makeRoom(); }, [ready, shown, chat]);

  const here = useEffectEvent(() => { if (people) post({ kind: "people", people: people.here, follow: people.follow }); });
  useEffect(() => { if (ready) here(); }, [ready, people?.here, people?.follow]);

  const [asking, setAsking] = useState(false);
  const [scene, setScene] = useState<AskScene | null>(null);
  const camera = useRef<AskCamera>({ x: 0, y: 0, zoom: 1 });
  const redraw = useRef(() => {});
  const crops = useRef(new Map<number, (bytes: ArrayBuffer | null) => void>());
  const offer = useEffectEvent(() => post({ kind: "command", id: asks ? "ask:offered" : "ask:none" }));
  useEffect(() => { if (ready && shown) offer(); }, [ready, shown, asks]);
  const layAsk = useEffectEvent(() => {
    post({ kind: "command", id: asking ? "ask:on" : "ask:off" });
    if (!asking) setScene(null);
  });
  useEffect(() => { if (ready) layAsk(); }, [ready, asking]);
  const crop = async (page: string | null, rect: [number, number, number, number]) => {
    const id = crypto.getRandomValues(new Uint32Array(1))[0];
    const bytes = await new Promise<ArrayBuffer | null>((resolve) => {
      crops.current.set(id, resolve);
      post({ kind: "crop", id, page, rect });
    });
    return bytes && invoke<Attachment>("canvas_snapshot", { png: base64(bytes) }, LOCAL);
  };
  const onWheel = ({ clientX, clientY, deltaX, deltaY, deltaMode, ctrlKey, metaKey, shiftKey }: BoardTurn) => {
    const at = frame.current?.getBoundingClientRect();
    if (at) post({ kind: "wheel", x: clientX - at.left, y: clientY - at.top, deltaX, deltaY, deltaMode, ctrlKey, metaKey, shiftKey });
  };

  const turn = useEffectEvent(() => {
    post({ kind: "shown", shown });
    if (!shown) frame.current?.blur();
    else if (!embedded && idle()) focus();
  });
  useEffect(() => { if (ready) turn(); }, [ready, shown]);

  const onMessage = useEffectEvent((event: MessageEvent) => {
    if (!page || event.source !== frame.current?.contentWindow || event.origin !== new URL(page.src).origin || !event.data?.carbon) return;
    const message = event.data as FromFrame;
    switch (message.kind) {
      case "ready":
        // The theme may have changed while the page was starting.
        post({ kind: "look", look: canvasLook() });
        post({ kind: "chords", chords: canvasChords() });
        setReady(true);
        return;
      case "failed":
        return setFailure(message.reason);
      case "lost":
        return again();
      case "focus":
        // Rebinding happens out here, so the list is sent again on the way in.
        post({ kind: "chords", chords: canvasChords() });
        // A press inside the frame reaches no listener here, and an open menu waits for one to close.
        frame.current?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        return onUse?.();
      case "key":
        document.body.dispatchEvent(new KeyboardEvent("keydown", { ...message.init, bubbles: true, cancelable: true }));
        return;
      case "board":
        return setBoard(message.board);
      case "bar":
        return setBar(message.bar);
      case "ask":
        return setAsking(message.on && asks);
      case "layers":
        return setScene({ page: message.page, layers: message.layers });
      case "camera":
        camera.current = message.camera;
        return redraw.current();
      case "crop":
        crops.current.get(message.id)?.(message.bytes);
        crops.current.delete(message.id);
        return;
      case "here":
        return people?.onShow(message.state);
      case "follow":
        return people?.onLeave();
      case "link":
        if (/^(https?|mailto):/i.test(message.url)) openLink(message.url);
        return;
      case "download":
        // One export can be several files, a message each, and they are saved under one question.
        if (exports.current.push({ name: message.name, bytes: message.bytes }) === 1) setTimeout(() => void saveExports(), 100);
    }
  });
  useEffect(() => {
    const listener = (event: MessageEvent) => onMessage(event);
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, []);

  const repaint = useEffectEvent(() => post({ kind: "look", look: canvasLook() }));
  useEffect(() => {
    let last = canvasLook();
    const watch = new MutationObserver(() => {
      const next = canvasLook();
      if (next === last) return;
      last = next;
      repaint();
    });
    watch.observe(document.documentElement, { attributes: true });
    return () => watch.disconnect();
  }, []);

  // A drag begun out here, like a panel's edge, would stop dead at the frame, which takes the pointer.
  useEffect(() => {
    const set = (value: string) => { if (frame.current) frame.current.style.pointerEvents = value; };
    const down = (event: PointerEvent) => { if (event.isTrusted) set("none"); };
    const up = () => set("");
    const ends = ["pointerup", "pointercancel", "blur"] as const;
    window.addEventListener("pointerdown", down, true);
    for (const end of ends) window.addEventListener(end, up, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      for (const end of ends) window.removeEventListener(end, up, true);
    };
  }, []);

  const problem = notice || trouble;
  return (
    <section aria-label={tr("Canvas editor")} aria-hidden={!shown || undefined}
      // Hidden, it keeps its size, or it would lay the board out again on the way back. Off to the side
      // rather than only invisible, the editor stops drawing.
      className={cn("ce-editor isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", !shown && "invisible translate-x-full")}>
      {shown && <CanvasBar bar={page && bar} run={run} focus={focus} offline={offline}>{controls}</CanvasBar>}
      <div className="relative min-h-0 flex-1">
        {page && (
          <iframe
            key={`${loads}:${page.src}`}
            ref={frame}
            src={page.src}
            title={tr("Canvas")}
            allow="clipboard-read; clipboard-write"
            // Nothing in it may take the app's own window somewhere else.
            sandbox="allow-scripts allow-same-origin"
            // White until its first paint, whatever the theme. A page that failed says why itself.
            className={cn("absolute inset-0 size-full border-0", !ready && !failure && "opacity-0")}
          />
        )}
        {!(page && (ready || failure)) && (
          <div className="absolute inset-0 grid place-items-center p-6 text-center text-ui text-muted-foreground">
            {failure ? (
              <div role="alert" className="flex max-w-sm flex-col items-center gap-3">
                <p className="text-pretty">{failure}</p>
                <Button size="sm" variant="secondary" onClick={again}>{tr("Try again")}</Button>
              </div>
            ) : <p role="status" className="ce-opening">{tr("Opening the canvas")}</p>}
          </div>
        )}
        {problem && (
          <p role="alert" className="absolute top-3 left-1/2 z-10 max-w-md -translate-x-1/2 rounded-lg border border-edge-surface bg-popover px-3 py-2 text-ui shadow-(--shadow-surface)">
            {problem}
          </p>
        )}
        {shown && ready && board && over && (
          <div className="pointer-events-none absolute z-10" style={{ left: board.x, top: board.y, width: board.width, height: board.height }}>{over}</div>
        )}
        {shown && ready && asking && scene && board && askTarget && marks && (
          <div className="absolute z-10" style={{ left: board.x, top: board.y, width: board.width, height: board.height }}>
            <CanvasAsk canvas={name} {...marks} draftKey={askTarget.draftKey} scene={scene} camera={camera} redraw={redraw}
              chat={chat} edge={EDGE} crop={crop} onWheel={onWheel}
              onSent={() => { setAsking(false); askTarget.reveal(); }}
              onClose={() => { setAsking(false); focus(); }} />
          </div>
        )}
        {shown && composer && (
          <CanvasChatWidth.Provider value={setChatWidth}>
            <div data-beside={beside || undefined} className="ce-composer-place pointer-events-none absolute z-20 flex items-end justify-end" style={composerPlace(board, tools)}>{composer}</div>
          </CanvasChatWidth.Provider>
        )}
      </div>
    </section>
  );
}

/// The editor's tool bar: how wide, and how far it and the chat stand from the edges and each other.
const TOOLS = 306;
/// What the Ask button adds to it.
const ASK = 38;
const EDGE = 12;
const FOLDED = 48;
/// The narrowest the chat gets, whose own room also keeps an `EDGE` clear on each side.
const CHAT = 380;

/** Whether the open chat and the tool bar fit on one level. Until the board is known, they do. */
function chatFitsBeside(board: Board | null, tools: number) {
  return !board || board.width >= tools + CHAT + EDGE * 3;
}

/** In the board's lower right: level with the tool bar, or above it on a board too narrow for both. */
function composerPlace(board: Board | null, tools: number): CSSProperties {
  const top = 80;
  if (!board) return { inset: `${top}px ${EDGE}px 16px` };
  if (chatFitsBeside(board, tools)) {
    const left = board.x + tools;
    return { left, width: board.width - tools - EDGE, top: board.y + top, height: board.height - top - 16 };
  }
  // With the layer list open in a side panel, the board alone is too thin to write in.
  const across = board.width < 300 ? { left: EDGE, right: EDGE } : { left: board.x + EDGE, width: board.width - EDGE * 2 };
  return { ...across, top: board.y + top, height: board.height - top - 74 };
}

function base64(bytes: ArrayBuffer) {
  const all = new Uint8Array(bytes);
  let text = "";
  // In parts, since a call takes only so many arguments.
  for (let at = 0; at < all.length; at += 0x8000) text += String.fromCharCode(...all.subarray(at, at + 0x8000));
  return btoa(text);
}
