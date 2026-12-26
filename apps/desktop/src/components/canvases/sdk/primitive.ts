import {
  createChange,
  createMove,
  createResize,
  createSelection,
  createTreeReorder,
  createViewport,
  css,
  definePrimitive,
  live,
  matchesShortcut,
  treeReorderMessage,
  type MoveDraft,
  type ResizeDraft,
  type ResizeHandle,
  type TreeReorderDraft,
  type Viewport,
} from "@ui-sdk/core";
import { degrees, duplicateLayer, pixels, resolve, usesFlow, type Document, type Layer, type LayerKind } from "@/components/canvases/document";
import { copyLayers, ownSize, placeIn, type PasteTarget } from "@/components/canvases/layerClipboard";
import { toggleHidden, toggleLocked } from "@/components/canvases/layerEdit";
import { rotatedBounds, wrapSelection } from "@/components/canvases/layerSelection";
import { measureExport } from "@/components/canvases/measureExport";
import { isShapeTool, shapeGeometry, type ShapeTool } from "@/components/canvases/shapeTools";
import { IS_MAC } from "@/lib/platform";
import {
  alignedOffset,
  flowOf,
  padPatch,
  rotated,
  turnedTo,
  sizingOf,
  switchFlow,
  withSizing,
  type Axis,
  type Flow,
  type Place,
  type Sizing,
} from "@/components/canvases/layoutModel";
import {
  ancestorsOf,
  boxOf,
  byId,
  duplicate,
  inFlow,
  isLocked,
  drawnLayer,
  foundRows,
  fitPaths,
  remove,
  reorder,
  reparent,
  placeOfRow,
  rowsOf,
  shownRows,
  subtree,
  topmost,
  underFrames,
  update,
  withBoxes,
  withPositions,
  type Box,
  type Order,
  type Point,
  type Row,
  type ShownRow,
} from "./doc";
import { alignments, distances, shift, snapEdges, snapMove, union, type Line, type Rect } from "./guides";
import { boardAngle, boardDelta, flipSelection, insideTransform, localDelta, localResize, parentTransform, snapProportionally, turnBetween, turnedOut, turns, type Turn } from "./transform";
import { SHARED, scaledBox, shareBox, spread, withShared, type Shared } from "./sharedResize";
import { focusBoard } from "./boardFocus";
import { borders } from "./frameClip";
import { crossesLock, HELD, holdsLayer, type DraftLock } from "../draftLock";
import { deeperAt, parentsOf, pickAt } from "./pick";
import { foldWheel, stepsOf, wheelFrame } from "./wheelFrame";
import { keepsStacking, MAX_LIFTED, onDevicePixels } from "./liftedDrafts";

const MIN_ZOOM = 0.05,
  MAX_ZOOM = 16;

/** What a press on the board makes: a box tool or a shape drags to size, Pen and Pencil draw paths. */
export type DrawTool = Extract<LayerKind, "Frame" | "Rectangle" | "Text"> | ShapeTool;
export type Tool = "select" | "hand" | "Ask" | "Pen" | "Pencil" | DrawTool;
const isDrawTool = (tool: Tool): tool is DrawTool => isShapeTool(tool) || tool === "Frame" || tool === "Rectangle" || tool === "Text";
/** A lasso drag, in board pixels, and the page-level layers it touches. */
type Lasso = { left: number; top: number; right: number; bottom: number; start: Point; base: string[]; keys: string[]; moved: boolean; pointer: number };
/** A drag making a new layer, in canvas units. */
type Drawing = { tool: DrawTool; start: Point; end: Point; pointer: number };
/** Where a frame's children start on the page, and how it and the frames round it turn them. `fine` says a border there is part of a pixel wide. */
type Inside = { origin: Point; turn?: Turn; fine?: true };

/**
 * The document is the owner's, never the editor's: an agent or another window can change the
 * file while it is open, so the editor asks for each edit and shows whatever comes back.
 * History lives with the owner for the same reason.
 */
export type CanvasEditorOptions = {
  document: Document;
  /**
   * Asks the owner to take an edit; `false` refuses it. `base` is the document the edit was made
   * from, so an owner whose document has moved on can refuse rather than lose the newer one.
   * Edits sharing a `group` are one undo step.
   */
  onDocumentChange?: (doc: Document, details: { base: Document; group?: string }) => boolean | void;
  onUndo?: () => void;
  onRedo?: () => void;
  /** Look, do not touch: an agent is drafting on this document. Panning, zooming and selecting stay. */
  locked?: boolean;
  /** What an agent's draft holds, where the rest of the document stays the reader's to edit. */
  lock?: DraftLock | null;
  canAsk?: boolean;
  /** The view a page last had, to open it there again; none opens it fresh. */
  view?: (page: string) => Viewport | undefined;
  /** The layers open in the layers panel when the editor starts; `"all"` opens every one. Defaults to none. */
  openLayers?: string[] | "all";
  /** Hears the open layers change, to keep them for the next time the file opens. */
  onOpenLayersChange?: (open: string[]) => void;
};

type State = {
  /** Moves with every document taken in; see `derive`. */
  rev: number;
  doc: Document;
  page: string;
  tool: Tool;
  selected: string[];
  hovered: string | null;
  editing: string | null;
  viewport: Viewport;
  positions: Record<string, Point>;
  rows: Row[];
  /** Layers whose children show in the layers panel. Not the document's: folding is the reader's view. */
  open: string[];
  /** The layer whose name is a field in the layers panel. */
  renaming: string | null;
  /** What the layers panel searches for; null while its field is closed. */
  query: string | null;
  moving: MoveDraft | null;
  resizing: ResizeDraft | null;
  lasso: Lasso | null;
  reordering: TreeReorderDraft | null;
  panning: boolean;
  /** Snap guides and the auto layout insertion line, written while a drag runs. */
  guides: Line[];
  /** ⌥ is held: distances from the selection to the hovered layer. */
  measuring: boolean;
  /**
   * Bumped once React has drawn a render, and when a layer's size changes. A commit's live
   * pass runs before React redraws the layers, so overlays measuring then would read the
   * layer where it was; this is their second look.
   */
  layout: number;
  /** An agent working on the board, drawn as a named cursor and a selection of its own. */
  agent: Agent | null;
  agentTarget: string | null;
  /** Layers an agent has placed but not finished: drawn as skeletons, and locked. */
  building: string[];
  drawing: Drawing | null;
  /** Why the last structural edit was refused, such as a wrap that would move auto layout children. */
  notice: string;
};

export type Agent = { name: string; color: string };

/** An overlay box in canvas units; `rotate` follows a single rotated layer. */
export type Frame = { left: number; top: number; width: number; height: number; rotate: number };

// Rounded, so an unchanged box writes the same string and the write is skipped, leaving layout clean.
const frameCss = (f: Frame) =>
  css({ left: round(f.left) + "px", top: round(f.top) + "px", width: round(f.width) + "px", height: round(f.height) + "px", rotate: f.rotate ? f.rotate + "deg" : undefined });

const round = (n: number) => Math.round(n * 100) / 100;

/** Whether a double-click or Enter goes into the layer: to its text, or to the component it runs. */
const opens = (layer: Layer | undefined) => layer?.kind === "Text" || layer?.kind === "React";

/** Blurs the text layer being edited, which is what saves it: clearing `editing` alone throws the typing away. */
function blurEditing(from: Element, editing: string) {
  const active = from.ownerDocument.activeElement;
  if (active instanceof HTMLElement && active.isContentEditable && active.closest("[data-layer]")?.getAttribute("data-layer") === editing) active.blur();
}

/** Caches one derivation per store state, since every overlay part reads it on each change. */
function perState<T>(read: (s: State) => T) {
  let last: State | undefined;
  let value!: T;
  return (s: State) => {
    if (s !== last) {
      last = s;
      value = read(s);
    }
    return value;
  };
}

/** The layers "distribute" spreads: three or more, side by side in one free frame or on the page. None where it can't. */
export function spreadable(doc: Document, selected: string[]): string[] {
  const keys = topmost(doc, selected),
    all = byId(doc),
    first = all.get(keys[0]);
  return keys.length > 2 && first && !inFlow(doc, first) && keys.every((k) => all.get(k)?.parent === first.parent) ? keys : [];
}

/** Every layer with a child, which is every one a fold could close. */
const openAll = (doc: Document) => [...new Set(doc.elements.flatMap((l) => (l.parent ? [l.parent] : [])))];

/**
 * A part re-checks what it read on every store write and compares by value, and when a new document
 * equals the drawn one it keeps the old snapshot, so a reload or a save coming back cost a walk over
 * every layer per pan and zoom step from then on (CBN-352). Parts read `rev` before `doc`: checked in
 * that order, a new document fails on the number and re-renders once instead.
 */
let revs = 0;
const derive = (doc: Document, page: string) => ({
  rev: ++revs,
  doc,
  positions: Object.fromEntries(doc.elements.map((l) => [l.id, { x: l.x, y: l.y }])),
  rows: rowsOf(doc, page),
});

/** The key went to a field, editable text or a playing video's controls, so it is theirs, not the canvas's. */
export const typing = (event: Event) => typingAt(event.target);
/** `typing` for an element with focus, where the event names none: a clipboard event lands on `body`. */
export const typingAt = (t: EventTarget | null) => {
  return t instanceof HTMLElement && (
    t.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT", "VIDEO"].includes(t.tagName) ||
    !!t.closest('[role="combobox"], [role="listbox"]')
  );
};

/**
 * The React adapter hands slot handlers the native event, so stopPropagation there never
 * stops React's own bubbling: a press on a nested layer reaches every ancestor layer's
 * handler too. Each layer handler acts only for the innermost layer under the event.
 */

/** How far a drawing drag went, rounded as it will land; none while it is still a click. */
function dragged(d: Drawing, zoom: number) {
  const delta = { x: Math.round(d.end.x - d.start.x), y: Math.round(d.end.y - d.start.y) };
  return Math.hypot(delta.x, delta.y) * zoom > 4 ? delta : undefined;
}

/** The outline a drag draws, placed on the page. */
function draftShape(d: Drawing, zoom: number) {
  const delta = dragged(d, zoom);
  if (!delta) return;
  const { x: dx, y: dy } = delta;
  if (isShapeTool(d.tool)) {
    const g = shapeGeometry(d.tool, dx, dy);
    return { ...g, x: d.start.x + g.x, y: d.start.y + g.y, width: Math.max(1, g.width), height: Math.max(1, g.height) };
  }
  const width = Math.abs(dx),
    height = Math.abs(dy);
  return { x: d.start.x + Math.min(0, dx), y: d.start.y + Math.min(0, dy), width, height, d: `M0 0H${width}V${height}H0Z` };
}

/** Past this many layers a page is huge: fitting it all on screen would draw every one. */
export const hugePage = 2000;
export const isHugePage = (doc: Document, page: string) => {
  let count = 0;
  for (const l of doc.elements) if (l.page === page && ++count > hugePage) return true;
  return false;
};

// Keyed by the letter, with ⇧ in front for a shifted one.
const toolKeys: Record<string, Tool> = {
  c: "Ask", v: "select", h: "hand", f: "Frame", r: "Rectangle", t: "Text",
  p: "Pen", "⇧p": "Pencil", l: "Line", "⇧l": "Arrow", o: "Ellipse",
};

/** A press that opens the right-click menu, so it neither picks nor drags: ⌃-click is one on a Mac. */
const menuPress = (event: PointerEvent) => event.button === 2 || (IS_MAC && event.button === 0 && event.ctrlKey);
/** ⌘, or Ctrl off a Mac, picks the deepest layer. On a Mac ⌃ opens the menu, which picks the outer one. */
const deepKey = (key: string) => key === "Meta" || (!IS_MAC && key === "Control");
const deepPress = (event: PointerEvent) => event.metaKey || (!IS_MAC && event.ctrlKey);

/**
 * The stacking `]` and `[` ask for. Read by the key's place too, since many layouts have no bracket
 * there, but never off a + or -, which zoom. ⌥ is how some layouts type a bracket; with ⌘ it is the
 * app's chord for the side tabs.
 */
export function stackingKey(event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): Order | undefined {
  const mod = event.metaKey || event.ctrlKey;
  const typed = event.key === "]" || event.key === "[";
  if (event.shiftKey || (event.altKey && (mod || !typed)) || (!typed && /^[-+=]$/.test(event.key))) return;
  if (typed ? event.key === "]" : event.code === "BracketRight") return mod ? "front" : "forward";
  if (typed || event.code === "BracketLeft") return mod ? "back" : "backward";
}

/**
 * ⌘ and a letter, by the letter typed: on Dvorak the key where R sits is another chord. A layout with
 * no Latin letters goes by the key's place.
 */
export function chord(event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">, letter: string, shift = false) {
  const typed = event.key.toLowerCase();
  return (event.metaKey || event.ctrlKey) && !event.altKey && event.shiftKey === shift &&
    (/^[a-z]$/.test(typed) ? typed === letter : event.code === "Key" + letter.toUpperCase());
}

export const handles: Exclude<ResizeHandle, "move">[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** How many guide lines the board keeps mounted; lines past it are not drawn. */
export const guideSlots = 16;

/**
 * The canvas editor as one ui-sdk primitive: board, layers panel and selection share one
 * store, so a pick in either shows in both without wiring.
 */
export const canvasEditor = definePrimitive({
  name: "canvas-editor",
  options: { document: "value", onDocumentChange: "action", onUndo: "callback", onRedo: "callback", locked: "boolean", lock: "value", canAsk: "boolean", view: "callback",
    openLayers: "value", onOpenLayersChange: "callback" },
  state: (options: CanvasEditorOptions): State => ({
    ...derive(options.document, options.document.pages[0]?.id ?? ""),
    page: options.document.pages[0]?.id ?? "",
    open: options.openLayers === "all" ? openAll(options.document) : (options.openLayers ?? []),
    tool: "select",
    selected: [],
    hovered: null,
    editing: null,
    renaming: null,
    query: null,
    viewport: { x: 0, y: 0, zoom: 1 },
    moving: null,
    resizing: null,
    lasso: null,
    reordering: null,
    panning: false,
    guides: [],
    measuring: false,
    layout: 0,
    agent: null,
    agentTarget: null,
    building: [],
    notice: "",
    drawing: null,
  }),
  live: ["viewport", "moving", "resizing", "lasso", "hovered", "panning", "guides", "measuring", "layout", "agentTarget", "drawing"],
  api: (context) => {
    const change = createChange(context);
    const get = () => context.store.get();
    // Text layers size themselves; the board reports what it measured so handles fit them.
    const measured = new Map<string, { width: number; height: number }>();
    const observed = new WeakMap<Element, string>();
    const reportOnce = new WeakSet<Element>();
    // Frame names mounted, and size reports counted per named top-level layer, so a frame's name
    // measures again when something inside it changed size, not when any layer on the page did.
    const names = new Set<string>();
    const resized = new Map<string, number>();
    const rootOf = (doc: Document, key: string) => ancestorsOf(doc, key).at(-1) ?? key;
    const sizes = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const key = observed.get(entry.target),
          el = entry.target as HTMLElement;
        if (key) {
          measured.set(key, { width: el.offsetWidth, height: el.offsetHeight });
          const root = rootOf(get().doc, key);
          if (names.has(root)) resized.set(root, (resized.get(root) ?? 0) + 1);
        }
        if (reportOnce.delete(el)) sizes.unobserve(el);
      }
      context.store.set({ layout: get().layout + 1 });
    });

    /**
     * Asks the owner for an edit and shows it at once, without waiting for the document to come
     * back as an option: the behaviors read the store straight after they commit.
     */
    function commit(doc: Document, extra: Partial<State> = {}, group?: string) {
      if (frozen()) return false;
      doc = fitPaths(doc, get().doc);
      const { lock } = context.options();
      if (lock && doc !== get().doc && crossesLock(lock, get().doc, doc)) {
        context.store.set({ notice: HELD });
        return false;
      }
      if (context.options().onDocumentChange?.(doc, { base: get().doc, group }) === false) return false;
      const { editing, page } = get();
      // An edit that lands answers whatever the last refusal said. A layer it took away is no longer
      // open, or undo would bring it back already entered.
      context.store.set({ ...derive(doc, page), notice: "", ...(editing && (!byId(doc).has(editing) || isLocked(doc, editing)) && { editing: null }), ...extra });
      return true;
    }
    // A document the editor did not ask for: an undo, an agent's edit, a reload. Whatever
    // pointed at a layer or page that is gone lets go of it.
    context.onOptions(({ document: doc, locked, lock, canAsk }) => {
      const s = get();
      if (!lock && s.notice === HELD) context.store.set({ notice: "" });
      const editing = s.editing && !locked && !(lock && holdsLayer(lock, doc, s.editing)) ? s.editing : null;
      const renaming = s.renaming && !locked && !(lock && holdsLayer(lock, doc, s.renaming)) ? s.renaming : null;
      const tool = (locked && s.tool !== "hand") || (s.tool === "Ask" && !canAsk) ? "select" : s.tool;
      if (doc === s.doc && tool === s.tool && editing === s.editing && renaming === s.renaming) return;
      const page = doc.pages.some((p) => p.id === s.page) ? s.page : (doc.pages[0]?.id ?? "");
      const index = byId(doc);
      const onPage = (id: string) => index.get(id)?.page === page;
      const kept = (keys: string[], has: (id: string) => boolean) => (keys.every(has) ? keys : keys.filter(has));
      context.store.set({
        ...derive(doc, page),
        page,
        selected: kept(s.selected, onPage),
        building: kept(s.building, (id) => index.has(id)),
        tool,
        editing: editing && onPage(editing) ? editing : null,
        renaming: renaming && onPage(renaming) ? renaming : null,
        hovered: s.hovered && onPage(s.hovered) ? s.hovered : null,
        agentTarget: s.agentTarget && index.has(s.agentTarget) ? s.agentTarget : null,
      });
      // Text being typed as its lock arrives is saved, onto this document, once the owner is done handing it over.
      if (s.editing && isLocked(doc, s.editing)) queueMicrotask(leaveLocked);
    });
    /** Ends the editing of a layer that is locked now, keeping what was typed. */
    function leaveLocked() {
      const { editing } = get(),
        board = context.element("board");
      if (!editing || !pinned(editing)) return;
      if (board) blurEditing(board, editing);
      if (get().editing === editing) context.store.set({ editing: null });
    }
    const layers = () => byId(get().doc);
    const label = (key: string) => (key === SHARED ? `${get().selected.length} layers` : layers().get(key)?.name);
    /** The React layer whose component has the pointer and the keyboard, if one does. */
    const enteredReact = () => {
      const { editing } = get();
      return editing && layers().get(editing)?.kind === "React" ? editing : null;
    };
    /** A layer an agent is still building takes no edits from the reader. */
    const locked = (key: string) => get().building.includes(key);
    /** No edit lands while the owner has the document locked; `commit` is where every one of them passes. */
    const frozen = () => !!context.options().locked;
    /** Part of what an agent's draft holds. */
    const held = (key: string) => {
      const { lock } = context.options();
      return !!lock && holdsLayer(lock, get().doc, key);
    };
    const fixed = (key: string) => frozen() || (key === SHARED ? get().selected : [key]).some((k) => locked(k) || pinned(k) || held(k));
    /** What had focus when a name became a field, and what was typed there since, if anything. */
    let named: Element | null = null,
      typedName: string | null = null,
      namings = 0;
    /** Closes the name field, keeping what was typed unless it is blank. A field nobody typed in changes nothing. */
    function closeName(keep: boolean) {
      const { renaming: key } = get();
      if (!key) return;
      const next = keep ? typedName?.trim() : "";
      typedName = null;
      context.store.set({ renaming: null });
      if (next && layers().has(key) && next !== layers().get(key)!.name) commit(update(get().doc, key, (l) => ({ ...l, name: next })));
    }
    /** A locked layer still takes a name: it says what the layer is, not what the board shows. */
    const fixedName = (key: string) => frozen() || locked(key) || held(key) || !layers().has(key);
    /** The reader locked this layer, or a frame round it: the board and its keys leave it alone. */
    const pinned = (key: string) => isLocked(get().doc, key);
    /** Says why some of `keys` were left alone: an agent is drafting them, or the reader locked them. */
    function sayKept(keys: string[]) {
      if (frozen()) return;
      if (keys.some(held)) context.store.set({ notice: HELD });
      else if (keys.some(pinned)) context.store.set({ notice: "Locked layers were left as they are. Right-click one to unlock it." });
    }
    /** Does something to those of `keys` that `free` lets go, then says why nothing happened to the rest: an edit clears what was said before it. */
    function toFree(act: (keys: string[]) => void, free = (key: string) => !pinned(key) && !held(key), keys = get().selected) {
      const some = keys.filter(free);
      if (some.length) act(some);
      sayKept(keys.filter((key) => !some.includes(key)));
    }
    /** Whether neither a lock nor a draft holds any selected layer, for what takes all of them or none. */
    function allFree() {
      const { selected } = get();
      sayKept(selected);
      return !selected.some((key) => pinned(key) || held(key));
    }
    const boxes = (state: State) => {
      const out: Record<string, Box> = {};
      for (const l of state.doc.elements) if (l.page === state.page) out[l.id] = boxOf(l, measured.get(l.id));
      if (shared) out[SHARED] = shared.box;
      return out;
    };
    /** Several layers as they stood when the resize of the box round them began. */
    let shared: Shared | undefined;
    /** The layers a resize in flight changes. */
    const resizedKeys = (s: State): string[] => (!s.resizing ? [] : s.resizing.key === SHARED ? [...(shared?.parts.keys() ?? [])] : [s.resizing.key]);

    // Layers are plain elements, registered by their ref: as SDK parts each one cost a check
    // and a binding on every change to the editor, which a page of thousands paid per pan step.
    const nodes = new Map<string, HTMLElement>();
    const element = (key: string) => nodes.get(key);
    // The world's zoom as it stands on screen, parsed once per transform rather than per layer.
    let transform = "",
      parsed = NaN;
    const appliedZoom = (t: string) => {
      if (t !== transform) [transform, parsed] = [t, t ? new DOMMatrix(t).a : NaN];
      return parsed;
    };
    /** Where the world sits on screen and its zoom; none before it has a transform. */
    type Origin = { left: number; top: number; zoom: number } | undefined;
    const origin = (): Origin => {
      const world = context.element("world") as HTMLElement | null | undefined;
      const zoom = world ? appliedZoom(world.style.transform) : NaN;
      if (!world || !(zoom > 0)) return;
      const w = world.getBoundingClientRect();
      return { left: w.left, top: w.top, zoom };
    };
    // Measured against the world as it is on screen, not through the viewport: on a pan or zoom an
    // overlay can re-read before the world takes its new transform, and `rectOf` would mix the old
    // transform with the new viewport, leaving the selection a step behind the layer.
    const rectIn = (el: HTMLElement, at: Origin): Rect => {
      if (!at) return viewport.rectOf(el);
      const r = el.getBoundingClientRect();
      return { left: (r.left - at.left) / at.zoom, top: (r.top - at.top) / at.zoom, right: (r.right - at.left) / at.zoom, bottom: (r.bottom - at.top) / at.zoom };
    };
    /** A layer's bounding box on the page, read off the board, so auto layout and drafts in flight count. */
    const rect = (key: string): Rect | undefined => {
      const el = element(key);
      return el && rectIn(el, origin());
    };
    /** A layer's own box: its unrotated size about the rendered centre, which CSS rotation keeps. */
    const frameFrom = (key: string, r: Rect, width: number, height: number): Frame => ({
      left: (r.left + r.right) / 2 - width / 2,
      top: (r.top + r.bottom) / 2 - height / 2,
      width,
      height,
      rotate: boardAngle(get().doc, key),
    });
    /** A layer's own box read off the board now, for callers outside the overlays' shared measurement. */
    const frameOf = (key: string): Frame | undefined => {
      const el = element(key),
        r = rect(key);
      return el && r && frameFrom(key, r, el.offsetWidth, el.offsetHeight);
    };

    /** A layer's size before any rotation, with the fraction `offsetWidth` rounds off, which moves its centre. */
    const sizeOf = (key: string) => {
      const el = element(key),
        css = el && getComputedStyle(el),
        b = boxOf(layers().get(key)!, measured.get(key));
      return { width: parseFloat(css?.width ?? "") || b.width, height: parseFloat(css?.height ?? "") || b.height };
    };
    /** A frame's border widths. Read off the board where it is drawn, which resolves any unit and rounds as the browser does. */
    const borderOf = (key: string) => {
      const el = element(key),
        css = el && getComputedStyle(el);
      if (!css) return borders(layers().get(key)!.effects, get().doc.tokens) ?? { t: 0, r: 0, b: 0, l: 0 };
      const [t, r, b, l] = [css.borderTopWidth, css.borderRightWidth, css.borderBottomWidth, css.borderLeftWidth].map((w) => parseFloat(w) || 0);
      return { t, r, b, l };
    };
    /**
     * The corner of a layer's `frameOf` box, off the document so it is exact at any zoom. Only an
     * auto layout child is measured, since the document does not say where it sits. `seen` keeps
     * each parent's answer, for a caller asking about many layers at once.
     */
    const pageAt = (key: string, seen = new Map<string, Inside>()): Point => {
      const l = layers().get(key)!;
      const f = inFlow(get().doc, l) ? frameOf(key) : undefined;
      if (f) {
        const { width, height } = sizeOf(key);
        return { x: f.left + (f.width - width) / 2, y: f.top + (f.height - height) / 2 };
      }
      if (!l.parent) return { x: l.x, y: l.y };
      const { origin: from, turn } = insideOf(l.parent, seen);
      if (!turn) return { x: from.x + l.x, y: from.y + l.y };
      const { width, height } = sizeOf(key);
      const centre = boardDelta(turn, l.x + width / 2, l.y + height / 2);
      return { x: from.x + centre.x - width / 2, y: from.y + centre.y - height / 2 };
    };
    /**
     * Where a frame's children start on the page, inside its border, and how it and the frames
     * round it turn them, if they do.
     */
    const insideOf = (key: string, seen = new Map<string, Inside>()): Inside => {
      const known = seen.get(key);
      if (known) return known;
      const at = pageAt(key, seen),
        { parent } = layers().get(key)!,
        turn = insideTransform(get().doc, key),
        border = borderOf(key);
      const inside: Inside = { origin: { x: at.x + border.l, y: at.y + border.t } };
      if (turns(turn)) {
        const { width, height } = sizeOf(key);
        const corner = boardDelta(turn, border.l - width / 2, border.t - height / 2);
        inside.origin = { x: at.x + width / 2 + corner.x, y: at.y + height / 2 + corner.y };
        inside.turn = turn;
      }
      if (border.l % 1 || border.t % 1 || (parent && insideOf(parent, seen).fine)) inside.fine = true;
      seen.set(key, inside);
      return inside;
    };

    /**
     * A layer's size and `pageAt`, and `insideOf(frame).origin`, off a copy laid out for the purpose:
     * for a document not drawn yet, and for layers the board leaves out because they are off screen.
     */
    const laidOut = (doc: Document, key: string, frame: string | null, board: HTMLElement) => {
      const all = byId(doc);
      let at: Point = { x: 0, y: 0 },
        start: Point = { x: 0, y: 0 };
      const sizes = measureExport(doc, [key, ...(frame ? [frame] : [])].map((id) => all.get(id)!), board, "border", (drawn) => {
        const onPage = (id: string, r: DOMRect): Point => {
          const page = drawn.get(rootOf(doc, id))!.parentElement!.getBoundingClientRect();
          return { x: (r.left + r.right) / 2 - page.left, y: (r.top + r.bottom) / 2 - page.top };
        };
        at = onPage(key, drawn.get(key)!.getBoundingClientRect());
        if (!frame) return;
        const mark = document.createElement("div");
        Object.assign(mark.style, { position: "absolute", left: "0", top: "0" });
        drawn.get(frame)!.append(mark);
        start = onPage(frame, mark.getBoundingClientRect());
      }, (l) => {
        // The copy runs no component, so one that hugs its content has no size there.
        if (l.kind !== "React") return;
        const { width, height } = sizeOf(l.id);
        return { ...(width && { width: width + "px" }), ...(height && { height: height + "px" }) };
      });
      const { width, height } = sizes.get(key)!;
      return { at: { x: at.x - width / 2, y: at.y - height / 2 }, width, height, start };
    };
    /** The document with a layer moved to another parent and drawn the same there. An auto layout places it, so there only its angle and flip hold. */
    const movedInto = (key: string, parent: string | null, index: number): Document => {
      const { doc } = get(),
        l = layers().get(key)!;
      if (l.parent === parent) return reparent(doc, key, parent, index);
      const board = context.element("board") as HTMLElement | null | undefined;
      const now = board && (!element(key) || (parent && !element(parent))) ? laidOut(doc, key, parent, board) : undefined;
      const { width, height } = element(key) || !now ? sizeOf(key) : now,
        at = element(key) || !now ? pageAt(key) : now.at,
        to = insideTransform(doc, parent),
        origin = !parent ? { x: 0, y: 0 } : element(parent) || !now ? insideOf(parent).origin : now.start;
      const flow = !!parent && usesFlow(layers().get(parent));
      const turn = turnBetween(parentTransform(doc, key), to);
      const drawn = turns(turn) ? turnedOut(l, turn) : l;
      // A layer that shows nothing, or a component not drawn yet, has no size to write down and keeps its own.
      let sized = flow || !width || !height ? drawn : ownSize(drawn, { width, height, turned: true }, doc.tokens);
      const placed = (dx = 0, dy = 0) => {
        const centre = localDelta(to, at.x + width / 2 - origin.x - dx, at.y + height / 2 - origin.y - dy);
        const hundredths = (n: number) => Math.round(n * 100) / 100;
        return reparent(doc, key, parent, index, { ...sized, x: hundredths(centre.x - width / 2), y: hundredths(centre.y - height / 2) });
      };
      const next = placed();
      const hugs = !(pixels(resolve(sized.style.width, doc.tokens)) >= 0);
      // Taking a layer out of an auto layout closes the gap it leaves, which can move the frame it goes to.
      const shifts = !!parent && inFlow(doc, l) && [parent, ...ancestorsOf(doc, parent)].some((id) => inFlow(doc, layers().get(id)!));
      if (flow || !board || !(hugs || shifts)) return next;
      const after = laidOut(next, key, parent, board);
      // A width that hugs wraps to the room its parent gives, so it is written down where that differs.
      if (width && Math.abs(after.width - width) > 0.02) sized = { ...sized, style: { ...sized.style, width: Math.ceil(width * 100) / 100 + "px" } };
      if (!shifts) return placed();
      const { start } = now ?? laidOut(doc, key, parent, board);
      return placed(after.start.x - start.x, after.start.y - start.y);
    };

    /** A layer's bounds on the page and its own size, exact at any zoom, where `rect` reads screen pixels. */
    const boundsOf = (key: string) => {
      const { width, height } = sizeOf(key);
      const { x, y, w, h } = rotatedBounds({ ...pageAt(key), w: width, h: height }, boardAngle(get().doc, key));
      return { rect: { left: x, top: y, right: x + w, bottom: y + h }, width, height };
    };

    type Look = { rect: Rect; width: number; height: number };
    const look = (key: string, at: Origin): Look | undefined => {
      const el = element(key);
      return el && { rect: rectIn(el, at), width: el.offsetWidth, height: el.offsetHeight };
    };
    // The box each mounted name last measured, with what it was measured under.
    const nameBoxes = new Map<string, { at: unknown[]; frame: Frame | undefined }>();
    // Bumped by `relayout`: React has drawn, so any layer may sit somewhere new.
    let drawnAt = 0;
    /** Has the overlays measure the board again; see `State.layout`. */
    const relayout = () => {
      drawnAt++;
      context.store.set({ layout: get().layout + 1 });
    };
    const resizingRoots = perState((s: State) => new Set(resizedKeys(s).map((key) => rootOf(s.doc, key))));
    /**
     * What a name's box depends on. A drag moves only its own layers, and a translate moves nothing
     * else; a resize or a size report reaches no further than the top-level layer it lands under.
     * `rev` rather than `doc`, so an entry holds no document alive.
     */
    const nameAt = (s: State, key: string): unknown[] => [
      s.rev,
      s.page,
      drawnAt,
      resized.get(key) ?? 0,
      s.moving?.keys.includes(key) ? s.moving : null,
      resizingRoots(s).has(key) ? s.resizing : null,
      s.reordering,
    ];
    const nameFresh = (s: State, key: string, at = nameAt(s, key)) => {
      const last = nameBoxes.get(key);
      return !!last && last.at.every((v, i) => v === at[i]);
    };
    /** The layers this state's overlays will read: stale names, the selection, hover and the agent's target. */
    const wanted = (s: State, ats: Map<string, unknown[]>) => {
      const keys = new Set<string>();
      for (const key of names) {
        const at = nameAt(s, key);
        ats.set(key, at);
        if (!nameFresh(s, key, at)) keys.add(key);
      }
      // Outlines draw every selected layer through a lasso too, though the selection box hides.
      for (const key of s.selected) keys.add(key);
      if (s.hovered && (s.measuring || (!s.moving && !s.resizing && !s.lasso))) keys.add(s.hovered);
      if (s.agentTarget) keys.add(s.agentTarget);
      return keys;
    };
    /**
     * What can move a layer on the page; never the camera, which the world and the overlays both
     * take as a transform. `layout` covers relayouts and size reports, which is how an edited text,
     * a playing video or a window resize lands. No `page`: a page switch derives a new `rev`.
     */
    const placedAt = (s: State): unknown[] => [s.rev, s.layout, s.moving, s.resizing];
    /**
     * One look at the board per placement, shared by every overlay: reading per overlay put a layout
     * between each overlay's write and the next one's read. Kept while `placedAt` holds, so a pan or
     * zoom step reads nothing, where each read forced a layout right after the world's transform.
     */
    let pass: { placed: unknown[]; looks: Map<string, Look | undefined>; batched?: State } | undefined;
    // The state the overlays last asked for, and what its names depend on.
    let asked: { s: State; placed: unknown[]; ats: Map<string, unknown[]> } | undefined;
    /** Reads the keys the pass lacks, after one fresh read of the world, since a binding may have moved it. */
    const lookInto = (p: NonNullable<typeof pass>, keys: Iterable<string>) => {
      let at: Origin | null = null;
      for (const k of keys) {
        if (p.looks.has(k)) continue;
        if (at === null) at = origin();
        p.looks.set(k, look(k, at));
      }
    };
    const seen = (s: State, key: string) => {
      if (asked?.s !== s) asked = { s, placed: placedAt(s), ats: new Map() };
      if (!pass || pass.placed.some((v, i) => v !== asked!.placed[i])) pass = { placed: asked.placed, looks: new Map() };
      if (pass.batched !== s) {
        pass.batched = s;
        lookInto(pass, wanted(s, asked.ats));
      }
      lookInto(pass, [key]);
      return pass.looks.get(key);
    };
    const frameAt = (s: State, key: string) => {
      const l = seen(s, key);
      return l && frameFrom(key, l.rect, l.width, l.height);
    };
    const rectAt = (s: State, key: string) => seen(s, key)?.rect;
    /** Where the board put a layer inside its parent, and its size. */
    const local = (key: string) => {
      const el = element(key);
      return el ? { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight } : undefined;
    };
    const onPage = () => get().doc.elements.filter((l) => l.page === get().page);
    const threshold = () => 6 / get().viewport.zoom;

    // Where a drag of an auto layout child would land among its siblings.
    type Landing = { key: string; parent: string; index: number; line: Line };
    let landing: Landing | null = null;
    function landingFor(key: string, dx: number, dy: number): Landing | undefined {
      const doc = get().doc;
      const layer = byId(doc).get(key);
      const self = rect(key);
      if (!layer?.parent || !inFlow(doc, layer) || !self) return;
      const flow = flowOf(byId(doc).get(layer.parent)!.style);
      const others = doc.elements
        .filter((l) => l.parent === layer.parent && l.id !== key)
        .flatMap((l) => {
          const r = rect(l.id);
          return r ? [r] : [];
        });
      const at = shift(self, dx, dy);
      const cx = (at.left + at.right) / 2,
        cy = (at.top + at.bottom) / 2;
      const across = flow !== "vertical";
      const after = (r: Rect) =>
        flow === "grid"
          ? cy > r.bottom || (cy >= r.top && cx > (r.left + r.right) / 2)
          : across
            ? cx > (r.left + r.right) / 2
            : cy > (r.top + r.bottom) / 2;
      const index = others.filter(after).length;
      const prev = others[index - 1],
        next = others[index];
      const near = next ?? prev ?? self;
      let line: Line;
      if (across) {
        const x = prev && next ? (prev.right + next.left) / 2 : next ? next.left - 2 : (prev ?? self).right + 2;
        line = { kind: "insert", x1: x, y1: near.top, x2: x, y2: near.bottom };
      } else {
        const span = union(others) ?? self;
        const y = prev && next ? (prev.bottom + next.top) / 2 : next ? next.top - 2 : (prev ?? self).bottom + 2;
        line = { kind: "insert", x1: span.left, y1: y, x2: span.right, y2: y };
      }
      return { key, parent: layer.parent, index, line };
    }

    // Figma-style snapping without forking the SDK: createMove and createResize write their
    // drafts through this store, and both commit from the draft, so a snapped draft is what lands.
    let snap: { targets: Rect[]; moving?: Rect; origin?: Point; flow?: boolean } | null = null;
    const targetsBesides = (keys: string[]) => {
      const page = onPage();
      const hidden = page.filter(l => l.style.visibility === "hidden").map(l => l.id);
      const family = subtree(get().doc, [...keys, ...hidden]);
      const at = origin();
      return page.flatMap((l) => {
        const el = family.has(l.id) ? undefined : element(l.id);
        return el ? [rectIn(el, at)] : [];
      });
    };
    let control = false, shiftHeld = false, altHeld = false;
    const resizeModifiers = (event: PointerEvent) => {
      control = event.ctrlKey;
      shiftHeld = event.shiftKey;
      altHeld = event.altKey;
    };
    window.addEventListener("pointermove", resizeModifiers, true);
    let proportionalDraft: ResizeDraft | null = null;
    /** Where the last step of a shared resize put the box. */
    let sharedTo: Box | undefined;
    function snapped(patch: Partial<State>): Partial<State> {
      if ("moving" in patch) {
        const d = patch.moving;
        if (!d) {
          snap = null;
          return { ...patch, guides: [] };
        }
        if (!snap) {
          const flow = d.keys.length === 1 && !!landingFor(d.keys[0], 0, 0);
          snap = flow
            ? { targets: [], flow }
            : { targets: targetsBesides(d.keys), moving: union(d.keys.flatMap((k) => rect(k) ?? [])) };
          landing = null;
        }
        if (snap.flow) {
          landing = landingFor(d.keys[0], d.dx, d.dy) ?? null;
          return { ...patch, guides: landing ? [landing.line] : [] };
        }
        if (!snap.moving) return patch;
        const r = snapMove(snap.moving, snap.targets, d.dx, d.dy, threshold());
        return { ...patch, moving: { ...d, dx: r.dx, dy: r.dy }, guides: r.guides };
      }
      if ("resizing" in patch) {
        const d = patch.resizing;
        if (!d) {
          snap = null;
          return { ...patch, guides: [] };
        }
        if (!snap) {
          const f = frameOf(d.key),
            l = layers().get(d.key);
          snap = { targets: targetsBesides(d.key === SHARED ? resizedKeys({ ...get(), resizing: d }) : [d.key]), origin: f && l ? { x: f.left - l.x, y: f.top - l.y } : { x: 0, y: 0 } };
        }
        const o = snap.origin!;
        const at: Rect = { left: d.box.x + o.x, top: d.box.y + o.y, right: d.box.x + d.box.width + o.x, bottom: d.box.y + d.box.height + o.y };
        const e = snapEdges(at, d.handle, snap.targets, threshold());
        const proportional = (!control && ratioOf(d.key)) || shiftHeld;
        const box = proportional && d.box.width > 0 && d.box.height > 0
          ? snapProportionally(d.box, d.handle, e)
          : { x: d.box.x + e.left, y: d.box.y + e.top, width: d.box.width - e.left + e.right, height: d.box.height - e.top + e.bottom };
        proportionalDraft = proportional ? { ...d, box } : null;
        if (d.key === SHARED) sharedTo = box;
        const moved: Rect = { left: box.x + o.x, top: box.y + o.y, right: box.x + o.x + box.width, bottom: box.y + o.y + box.height };
        return { ...patch, resizing: { ...d, box }, guides: alignments(moved, snap.targets) };
      }
      return patch;
    }
    /** The ratio a resize keeps: a layer's own, or the shared box's where any layer in it has one. */
    const ratioOf = (key: string) => {
      if (key !== SHARED) return layers().get(key)?.lockedRatio;
      if (shared && shared.box.height > 0 && [...shared.parts.keys()].some((k) => layers().get(k)?.lockedRatio)) return shared.box.width / shared.box.height;
    };
    const snapping = {
      store: { ...context.store, set: (patch: Partial<State>) => context.store.set(snapped(patch)) } as typeof context.store,
      onDestroy: context.onDestroy,
    };

    const viewport = createViewport(context, {
      key: "viewport",
      surface: () => context.element("board"),
      minZoom: () => MIN_ZOOM,
      maxZoom: () => MAX_ZOOM,
    });
    const wheels = wheelFrame((events) => {
      const surface = context.element("board") as HTMLElement | null | undefined;
      if (!surface) return;
      viewport.setViewport(foldWheel(viewport.get(), stepsOf(events, surface), MIN_ZOOM, MAX_ZOOM), { reason: "wheel", event: events.at(-1) });
    });
    context.onDestroy(() => wheels.cancel());
    const searching = () => !!get().query?.trim();
    const selection = createSelection(context, {
      key: "selected",
      set: (value, details) => change("selected", value, details),
      order: () => (searching() ? shown(get()) : get().rows).map((r) => r.key),
      multiple: () => true,
    });
    /** A layer's box on the page: as drawn when it is, else from the document, for culled ones. */
    const pageBox = (l: Layer, at: Origin) => {
      const el = element(l.id);
      if (el) return rectIn(el, at);
      const b = boxOf(l, measured.get(l.id));
      return { left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height };
    };
    /**
     * Follows a lasso drag. Like the real board, it picks what sits on the page, never inside a
     * frame, and a shift drag adds to the selection.
     */
    function lassoTo(event: PointerEvent, done: boolean) {
      const d = get().lasso;
      const board = context.element("board") as HTMLElement | null | undefined;
      if (!d || d.pointer !== event.pointerId || !board) return false;
      const r = board.getBoundingClientRect();
      const x = event.clientX - r.left,
        y = event.clientY - r.top;
      const area = { left: Math.min(d.start.x, x), top: Math.min(d.start.y, y), right: Math.max(d.start.x, x), bottom: Math.max(d.start.y, y) };
      const moved = d.moved || Math.hypot(x - d.start.x, y - d.start.y) > 3;
      const a = viewport.toCanvas(r.left + area.left, r.top + area.top),
        b = viewport.toCanvas(r.left + area.right, r.top + area.bottom);
      // The world read once for the whole page, not once per layer.
      const at = moved ? origin() : undefined;
      const keys = moved
        ? onPage()
            .filter((l) => {
              if (l.parent || l.locked || locked(l.id) || l.style.visibility === "hidden") return false;
              const box = pageBox(l, at);
              return box.left <= b.x && box.top <= b.y && box.right >= a.x && box.bottom >= a.y;
            })
            .map((l) => l.id)
        : [];
      if (!done) context.store.set({ lasso: { ...d, ...area, keys, moved } });
      else {
        context.store.set({ lasso: null });
        if (moved) change("selected", [...new Set([...d.base, ...keys])], { reason: "lasso", event });
      }
      return true;
    }
    const move = createMove(snapping, {
      key: "positions",
      draft: "moving",
      // An auto layout child has no position of its own: a drag drops it where the insertion
      // line was, and an arrow key steps it one place along the flow.
      set: (value, details) => {
        let doc = get().doc;
        const all = byId(doc);
        let moved = Object.entries(value).filter(([key, at]) => {
          const l = all.get(key);
          return l && (at.x !== l.x || at.y !== l.y);
        });
        // A lock or an agent's hold can arrive with the drag under way: that layer stays, and the rest land.
        const stay = moved.map(([key]) => key).filter((key) => pinned(key) || held(key));
        moved = moved.filter(([key]) => !stay.includes(key));
        if (!moved.length) {
          sayKept(stay);
          return false;
        }
        // ⌥ held at the drop leaves the layers where they were and moves copies, in the same commit.
        const copies = new Map<string, string>();
        if (details.reason === "drag" && (details.event as PointerEvent | undefined)?.altKey)
          for (const [key] of moved) {
            const { elements, copies: [copy] } = duplicateLayer(doc, { id: key });
            doc = { ...doc, elements };
            copies.set(key, copy.id);
          }
        const free: typeof value = {};
        for (const [key, at] of moved) {
          const l = all.get(key)!,
            id = copies.get(key) ?? key;
          if (!inFlow(doc, l)) {
            const delta = localDelta(parentTransform(doc, key), at.x - l.x, at.y - l.y);
            free[id] = { x: l.x + delta.x, y: l.y + delta.y };
          } else if (landing?.key === key) {
            // The landing counted siblings without the dragged layer, which a copy leaves in place.
            const stays = doc.elements.filter((x) => x.parent === l.parent && x.id !== id).findIndex((x) => x.id === key);
            doc = reparent(doc, id, landing.parent, id !== key && landing.index >= stays ? landing.index + 1 : landing.index);
          } else if (id === key) {
            const siblings = doc.elements.filter((x) => x.parent === l.parent);
            const step = Math.sign(at.x - l.x + at.y - l.y);
            const index = Math.max(0, Math.min(siblings.length - 1, siblings.indexOf(l) + step));
            doc = reparent(doc, key, l.parent, index);
          }
        }
        landing = null;
        const landed = commit(withPositions(doc, free), copies.size ? { selected: [...copies.values()] } : {});
        sayKept(stay);
        return landed;
      },
      group: (key) => (get().selected.includes(key) ? topmost(get().doc, get().selected) : [key]),
      scale: () => get().viewport.zoom,
      disabled: fixed,
      label,
    });
    const resize = createResize(snapping, {
      boxes,
      draft: "resizing",
      aspect: (key) => control && get().resizing ? undefined : ratioOf(key),
      // The SDK hands back every box; writing them all would pin content-sized text to pixels.
      set: (value, details) => {
        if (shared) {
          // They share one box, so a hold on one keeps them all.
          if (fixed(SHARED)) {
            sayKept(get().selected);
            return false;
          }
          const dragged = details.reason === "drag";
          // The drop's own box is rounded, which would scale the side a drag never touched.
          const next = withShared(get().doc, shared, dragged && sharedTo ? sharedTo : value[SHARED], !dragged || !!proportionalDraft);
          return next !== get().doc && commit(next);
        }
        const now = boxes(get());
        const same = (a: Box, b?: Box) => !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
        // The SDK rounds both axes at drop. Keep the proportional draft to avoid rounding drift.
        const draft = details.reason === "drag" ? proportionalDraft : null;
        const changed: Record<string, Box> = {};
        for (const [k, box] of Object.entries(value)) {
          const b = draft?.key === k ? draft.box : box;
          if (!now[k] || same(b, now[k])) continue;
          if (pinned(k) || held(k)) {
            sayKept([k]);
            return false;
          }
          changed[k] = localResize(get().doc, k, now[k], b);
        }
        return Object.keys(changed).length > 0 && commit(withBoxes(get().doc, changed, details.reason === "drag" && !draft));
      },
      scale: () => get().viewport.zoom,
      disabled: fixed,
      label,
    });
    const holds = (key: string) => layers().get(key)?.kind === "Frame" && !pinned(key) && !held(key);
    // Only a frame holds layers, and a file where anything else does won't open again. The SDK lets a
    // row go under any other, so its draft is put right on the way into the store.
    let stayed = false;
    const nesting = {
      store: { ...context.store, set: (patch: Partial<State>) => {
        const draft = patch.reordering, now = get().reordering;
        if (!draft) return context.store.set(patch);
        const row = (rows: Row[]) => rows.findIndex((r) => r.key === draft.key);
        const rows = underFrames(draft.rows, draft.keys, holds, draft.pointer || !now ? undefined : row(draft.rows) < row(now.rows));
        stayed = !!now && rows.length === now.rows.length && rows.every((r, i) => r.key === now.rows[i].key && r.depth === now.rows[i].depth);
        if (!stayed) context.store.set({ ...patch, reordering: { ...draft, rows } });
      } } as typeof context.store,
      onDestroy: context.onDestroy,
    };
    const tree = createTreeReorder(nesting, {
      key: "rows",
      draft: "reordering",
      // A layer dropped into a closed frame opens it, so the reader sees where it went.
      set: (_rows, { key, parent, index }) => !fixed(key) && (!parent || (holds(parent) && !subtree(get().doc, [key]).has(parent))) && commit(movedInto(key, parent, index)) && (reveal([key]), true),
      indent: () => 14,
      preview: true,
      // A search leaves rows out, so a drop between two of them names no one place.
      disabled: (key) => fixed(key) || searching(),
      label,
      // The SDK words a step from the rows it asked for, not from where they were put right to.
      message: (said) => {
        const draft = get().reordering;
        if (said.type !== "move" || !draft) return treeReorderMessage(said);
        if (stayed) return "";
        const place = placeOfRow(draft.rows, draft.key);
        return treeReorderMessage({ ...said, ...place, parent: place.parent && label(place.parent) });
      },
    });

    /**
     * The layers panel's rows with what closed layers hide left out. Cached on its inputs, not per
     * state: a fresh array on every store change redrew the whole list, which a huge page pays for.
     */
    let last: { rows: Row[]; open: string[]; query: string | null; moving?: string[]; value: ShownRow[] } | undefined;
    const shown = (s: State): ShownRow[] => {
      const rows = tree.rows(s),
        moving = s.reordering?.keys;
      if (last?.rows !== rows || last.open !== s.open || last.query !== s.query || last.moving !== moving)
        last = { rows, open: s.open, query: s.query, moving, value: s.query?.trim() ? foundRows(s.doc, rows, s.query) : shownRows(rows, new Set(s.open), moving) };
      return last.value;
    };
    const setOpen = (keys: string[]) => {
      // A deleted layer's fold goes with it, or the saved list only ever grows. Not during an
      // agent's preview: the board shows its draft then, and a layer missing there still exists.
      const open = frozen() || context.options().lock ? keys : keys.filter((k) => byId(get().doc).has(k));
      context.store.set({ open });
      context.options().onOpenLayersChange?.(open);
    };
    /** Opens every layer above these, so their rows show. */
    function reveal(keys: string[]) {
      const open = new Set(get().open);
      const before = open.size;
      for (const key of keys) for (const a of ancestorsOf(get().doc, key)) open.add(a);
      if (open.size !== before) setOpen([...open]);
    }
    /** Opens or closes a layer; `deep` does the same to every layer inside it. */
    function fold(key: string, to: boolean, deep = false) {
      const parents = new Set(openAll(get().doc));
      const keys = deep ? [...subtree(get().doc, [key])].filter((k) => parents.has(k)) : [key];
      const open = new Set(get().open);
      for (const k of keys) {
        if (to) open.add(k);
        else open.delete(k);
      }
      setOpen([...open]);
    }
    /** ← and → on a row, as in a file tree: → opens or steps in, ← closes or steps out. */
    function foldKey(event: KeyboardEvent, key: string) {
      if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return false;
      const rows = shown(get());
      const at = rows.findIndex((r) => r.key === key);
      const row = rows[at];
      if (!row) return false;
      const right = event.key === "ArrowRight";
      if (row.parent && row.open !== right) fold(key, right);
      else {
        const next = right ? (row.open ? rows[at + 1]?.key : undefined) : layers().get(key)?.parent;
        if (next) {
          selection.choose(next, { reason: "item-press", event });
          // The row may be past the drawn range until the list follows the selection.
          requestAnimationFrame(() => context.element("tree")?.querySelector<HTMLElement>(`[data-row="${CSS.escape(next)}"]`)?.focus());
        }
      }
      return true;
    }

    /** Presses a layer. ⌘ takes a range in the layers list; on the board, which has no such order, it only picks. */
    function press(event: PointerEvent | MouseEvent, key: string, onBoard = false) {
      if (locked(key) || (onBoard && pinned(key))) return;
      const details = { reason: "item-press" as const, event };
      if (event.shiftKey) selection.toggle(key, details);
      else if (!onBoard && (event.metaKey || event.ctrlKey)) selection.extend(key, { ...details, from: get().selected.at(-1) ?? null });
      else if (!get().selected.includes(key)) selection.choose(key, details);
    }

    /** The layer a board press on `key` picks; `deep`, as ⌘ asks, picks `key` itself. */
    const pick = (key: string, deep = false) => (deep ? key : pickAt(get().doc, get().selected, key));

    // The deepest layer under the pointer, and whether ⌘ is held: the outline shows what a press would pick.
    let over: string | null = null,
      deepHeld = false;
    function hoverPicked() {
      const hovered = over && byId(get().doc).get(over)?.page === get().page ? pick(over, deepHeld) : null;
      if (get().hovered !== hovered) context.store.set({ hovered });
    }
    const holdDeep = (held: boolean) => {
      if (deepHeld === held) return;
      deepHeld = held;
      if (over) hoverPicked();
    };

    const bordered = (key: string) => Object.values(borderOf(key)).some((width) => width > 0);
    /** A point on the page as a turned frame's own box has it, about the centre it turns on. */
    const turnedBack = (frame: Layer, at: Point): Point => {
      const turn = insideTransform(get().doc, frame.id);
      if (!turns(turn)) return at;
      const { width, height } = sizeOf(frame.id), x = frame.x + width / 2, y = frame.y + height / 2;
      const from = localDelta(turn, at.x - x, at.y - y);
      return { x: x + from.x, y: y + from.y };
    };
    /**
     * A layer `drawnLayer` made, put inside its frame's border and turned against the frame, so it
     * shows where it was drawn. A frame with neither keeps `drawnLayer`'s numbers to the last digit.
     */
    const underPointer = (layer: Layer): Layer => {
      const frame = layer.parent && layers().get(layer.parent);
      if (!frame || (!bordered(frame.id) && !turns(insideTransform(get().doc, frame.id)))) return layer;
      const { doc } = get(), inside = insideOf(frame.id), onPage = { ...layer, parent: null, x: frame.x + layer.x, y: frame.y + layer.y };
      const board = context.element("board") as HTMLElement | null | undefined;
      // A text is as high as its words, which only a layout says, and it turns about its centre.
      const shown = inside.turn && board && !(pixels(layer.style.height) > 0) ? laidOut({ ...doc, elements: [...doc.elements, onPage] }, layer.id, null, board) : undefined;
      const placed = placeIn(inside, onPage, shown);
      return { ...placed, parent: frame.id, x: round(placed.x), y: round(placed.y) };
    };

    /** Ends a drag made with a drawing tool: a drag sizes the layer, a click places the default size. */
    function finishDrawing(d: Drawing) {
      const layer = underPointer(drawnLayer(get().doc, get().page, d.tool, d.start, dragged(d, get().viewport.zoom), turnedBack));
      if (!commit({ ...get().doc, elements: [...get().doc.elements, layer] }, { selected: [layer.id], tool: "select", drawing: null })) {
        context.store.set({ drawing: null });
        return;
      }
      if (d.tool === "Text") context.store.set({ editing: layer.id });
    }

    function nudge(dx: number, dy: number) {
      toFree((free) => move.moveBy(topmost(get().doc, free), dx, dy, { reason: "move-key" }));
    }

    /** The page's top-level layers' bounds, walked rather than spread: Math.min(...) overflows on a big page. */
    function pageBounds() {
      const page = get().page;
      let left = Infinity,
        top = Infinity,
        right = -Infinity,
        bottom = -Infinity;
      for (const l of get().doc.elements) {
        if (l.page !== page || l.parent) continue;
        const b = boxOf(l, measured.get(l.id));
        left = Math.min(left, b.x);
        top = Math.min(top, b.y);
        right = Math.max(right, b.x + b.width);
        bottom = Math.max(bottom, b.y + b.height);
      }
      return left === Infinity ? undefined : { left, top, right, bottom };
    }

    function fit() {
      const bounds = pageBounds();
      if (!bounds) return viewport.setViewport({ x: 0, y: 0, zoom: 1 });
      viewport.fit(bounds, { padding: 64, maxZoom: 1 });
    }

    const giveFocus = () => {
      const board = context.element("board") as HTMLElement | null | undefined;
      if (board) focusBoard(board);
    };

    /** Fills the view with the selection, however small: Figma's ⇧2. */
    function zoomToSelection() {
      const bounds = union(get().selected.map((key) => boundsOf(key).rect));
      if (bounds) viewport.fit(bounds, { padding: 64, maxZoom: MAX_ZOOM });
    }

    /**
     * Opens the page: at the view it last had, else fitted, unless it is huge. Fitted, a huge page
     * puts every layer on screen and the board draws them all, so it opens at 100% on its top-left.
     */
    function open() {
      const page = get().page;
      const saved = context.options().view?.(page);
      if (saved) return viewport.setViewport(saved);
      if (!isHugePage(get().doc, page)) return fit();
      const bounds = pageBounds();
      viewport.setViewport({ x: 48 - (bounds?.left ?? 0), y: 48 - (bounds?.top ?? 0), zoom: 1 });
    }

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === " ") context.store.set({ panning: false });
      if (event.key === "Alt") {
        altHeld = false;
        context.store.set({ measuring: false });
      }
      if (deepKey(event.key)) holdDeep(false);
    };
    // ⌥ measures wherever focus is, as in Figma, so it is read off the window.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Alt") context.store.set({ measuring: true });
      if (deepKey(event.key)) holdDeep(true);
    };
    const onBlur = () => {
      context.store.set({ measuring: false, panning: false });
      holdDeep(false);
    };
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onBlur);
    // Layers can move with no observer or edit saying so: one sized in vw or vh when the window or
    // the webview zoom changes (`applyZoom` sends a resize too), and every child of a frame that
    // scrolls, by caret or scrollbar. The overlays measure again, once a frame.
    let relayoutFrame = 0;
    const relayoutSoon = () => {
      relayoutFrame ||= requestAnimationFrame(() => {
        relayoutFrame = 0;
        relayout();
      });
    };
    window.addEventListener("resize", relayoutSoon);
    // A drag or a lasso touches a few layers. One subscriber writes their styles, rather than a
    // live binding on every layer, which ran on every pan step for every layer on the page.
    const drafted = new Map<string, string[]>();
    let lassoed: string[] = [];
    let marked = { selected: [] as string[], building: [] as string[] };
    let ringed = new Set<string>(),
      ringedAt = 0;
    /**
     * Whether a drafted layer is lifted onto a compositing layer of its own (`data-lifted`): on the
     * layers' shared one every drag step repainted it, text glyphs and all (Board task
     * carbonlabs/cloud-ade #850 (Design canvas 120 fps)). A move already rides on `translate`, so a
     * lift changes no stacking; a resize lifts only where its subtree paints the same in a stacking
     * context of its own. A drag of more than `MAX_LIFTED` layers lifts none.
     */
    const lifts = (s: State, key: string, count: number) =>
      count <= MAX_LIFTED && (!!s.moving?.keys.includes(key) || keepsStacking(s.doc, key));
    /**
     * A drafted layer's live style. A lifted layer moves by `translate` alone, a resize's new corner
     * included, so a step only moves its compositing layer; a lifted move goes by whole device pixels
     * at the current zoom, so its bitmap is never resampled. An unlifted resize places its corner
     * with `left`/`top`, as it always did.
     */
    const draftStyle = (s: State, key: string, up: boolean) => {
      const out: [string, string][] = [];
      let dx = 0,
        dy = 0;
      // Only a move is rounded: a resize redraws the layer at its new size anyway, and rounding its
      // corner but not its size would shake the anchored edge by half a device pixel.
      if (s.moving?.keys.includes(key)) [dx, dy] = up
        ? [onDevicePixels(s.moving.dx, s.viewport.zoom, devicePixelRatio), onDevicePixels(s.moving.dy, s.viewport.zoom, devicePixelRatio)]
        : [s.moving.dx, s.moving.dy];
      if (dx || dy) {
        ({ x: dx, y: dy } = localDelta(parentTransform(s.doc, key), dx, dy));
      }
      if (s.resizing && resizedKeys(s).includes(key)) {
        const l = layers().get(key);
        const box = l && (s.resizing.key === key ? localResize(s.doc, key, boxOf(l, measured.get(key)), s.resizing.box) : scaledBox(s.doc, key, shared!, s.resizing.box));
        if (!l || !box) return out;
        out.push(["--resize-width", box.width + "px"], ["--resize-height", box.height + "px"]);
        // Read off the document each time, so an undo or an agent's edit mid-resize moves it too.
        // An auto layout child is placed by its parent, which never reads a resize's corner.
        if (!inFlow(s.doc, l)) {
          if (up) [dx, dy] = [dx + box.x - l.x, dy + box.y - l.y];
          else out.push(["--resize-x", box.x + "px"], ["--resize-y", box.y + "px"]);
        }
      }
      if (dx || dy) out.push(["translate", `${dx}px ${dy}px`]);
      return out;
    };
    // A lift outlives its drop by two frames, so the commit's frame never pays for the repaint as
    // well. Each layer keeps its own two frames: one shared timer, restarted by the next drop,
    // left the first layer lifted through the whole of the next drag.
    const lifted = new Set<string>(),
      lowering = new Map<string, number>();
    let liftedAt = 0,
      styledAt = 0,
      lowered = false,
      reliftFrame = 0,
      relifting: ReturnType<typeof setTimeout> | undefined;
    const lift = (keys: Iterable<string>, on: boolean) => {
      for (const key of keys) element(key)?.toggleAttribute("data-lifted", on);
    };
    const twoFrames = (then: () => void, set: (frame: number) => void) =>
      set(requestAnimationFrame(() => set(requestAnimationFrame(then))));
    const raise = (key: string) => {
      cancelAnimationFrame(lowering.get(key) ?? 0);
      lowering.delete(key);
      if (lifted.has(key)) return;
      lifted.add(key);
      lift([key], true);
    };
    const lowerSoon = (key: string) => {
      if (!lifted.has(key) || lowering.has(key)) return;
      twoFrames(
        () => {
          lowering.delete(key);
          if (drafted.has(key)) return;
          lifted.delete(key);
          lift([key], false);
        },
        (frame) => lowering.set(key, frame),
      );
    };
    const lowerAll = () => {
      for (const frame of lowering.values()) cancelAnimationFrame(frame);
      lowering.clear();
      lift(lifted, false);
      lifted.clear();
    };
    const unsubscribeDrafts = context.store.subscribe((_, __, changed) => {
      const s = get();
      for (const attr of ["selected", "building"] as const) {
        if (!changed.includes(attr)) continue;
        const now = s[attr];
        for (const key of marked[attr]) if (!now.includes(key)) element(key)?.removeAttribute("data-" + attr);
        for (const key of now) element(key)?.setAttribute("data-" + attr, "");
        marked = { ...marked, [attr]: now };
      }
      // A ring round a lassoed or building layer keeps one screen pixel, so those few layers take
      // the zoom themselves: on the world above them it restyled every layer per zoom step.
      // A pan leaves the zoom alone, so it rewrites nothing.
      if (changed.includes("building") || changed.includes("lasso") || (changed.includes("viewport") && s.viewport.zoom !== ringedAt)) {
        ringedAt = s.viewport.zoom;
        const now = new Set([...s.building, ...(s.lasso?.keys ?? [])]);
        for (const key of ringed) if (!now.has(key)) element(key)?.style.removeProperty("--px");
        for (const key of now) element(key)?.style.setProperty("--px", 1 / s.viewport.zoom + "px");
        ringed = now;
      }
      // A lifted layer keeps the scale it was lifted at, as the layers' shared compositing layer does
      // (see `useCrispLayers`), so once a zoom in mid-drag settles the lift is dropped for a frame and
      // taken again at the new scale.
      if (changed.includes("viewport") && lifted.size && s.viewport.zoom !== liftedAt) {
        clearTimeout(relifting);
        relifting = setTimeout(() => {
          const zoom = get().viewport.zoom;
          if (!drafted.size || (zoom <= liftedAt && zoom >= liftedAt / 4)) return;
          liftedAt = zoom;
          lowerAll();
          lowered = true;
          // The first frame paints the layers on the shared layer, the second lifts them at this scale.
          cancelAnimationFrame(reliftFrame);
          twoFrames(() => {
            lowered = false;
            const now = get();
            for (const key of drafted.keys()) if (lifts(now, key, drafted.size)) raise(key);
          }, (frame) => (reliftFrame = frame));
        }, 150);
      }
      // `rev`: the document changed under a resize, which places its corner against the committed box.
      // A zoom: a lifted move is rounded to the device pixels of the zoom it was written at.
      const rezoomed = changed.includes("viewport") && drafted.size > 0 && s.viewport.zoom !== styledAt;
      if (!rezoomed && !changed.some((k) => k === "moving" || k === "resizing" || k === "lasso" || (k === "rev" && drafted.size))) return;
      styledAt = s.viewport.zoom;
      const keys = new Set([...(s.moving?.keys ?? []), ...resizedKeys(s)]);
      for (const [key, props] of drafted) {
        if (keys.has(key)) continue;
        const el = element(key);
        for (const prop of props) el?.style.removeProperty(prop);
        el?.removeAttribute("data-drafted");
        drafted.delete(key);
        lowerSoon(key);
      }
      if (keys.size && !drafted.size) liftedAt = s.viewport.zoom;
      for (const key of keys) {
        const el = element(key);
        if (!el) continue;
        const up = lifts(s, key, keys.size);
        const pairs = draftStyle(s, key, up);
        for (const [prop, value] of pairs) el.style.setProperty(prop, value);
        for (const prop of drafted.get(key) ?? []) if (!pairs.some(([p]) => p === prop)) el.style.removeProperty(prop);
        // Every drafted layer, lifted or not: an unclipped frame over it takes its clip back.
        if (!drafted.has(key)) el.setAttribute("data-drafted", "");
        drafted.set(key, pairs.map(([p]) => p));
        if (up && !lowered) raise(key);
        else if (!up && lifted.has(key)) {
          lifted.delete(key);
          lift([key], false);
        }
      }
      const touched = s.lasso?.keys ?? [];
      for (const key of lassoed) if (!touched.includes(key)) element(key)?.removeAttribute("data-lassoed");
      for (const key of touched) element(key)?.setAttribute("data-lassoed", "");
      lassoed = touched;
    });
    // A layer selected anywhere, on the board or by an agent, opens its parents so its row shows.
    const unsubscribeFolds = context.store.subscribe((_, __, changed) => {
      if (!changed.includes("selected")) return;
      reveal(get().selected);
      // Picking another layer leaves the component, however it was picked.
      const { selected } = get(),
        entered = enteredReact();
      if (entered && !selected.includes(entered)) context.store.set({ editing: null });
      if (over) hoverPicked();
    });
    // ⌥ through a drag leaves a still copy of each dragged layer where it was, since that is where the
    // drop leaves the original. A clone of the drawn element, kept out of hit tests and the tree.
    let standIns: HTMLElement[] = [];
    const unsubscribeStandIns = context.store.subscribe((_, __, changed) => {
      if (!changed.includes("moving") && !changed.includes("measuring")) return;
      // The key, or the pointer's own flag where ⌥ went down before the window had focus.
      const s = get(),
        want = !!s.moving && (s.measuring || altHeld);
      if (want === !!standIns.length) return;
      for (const el of standIns) el.remove();
      standIns = [];
      for (const key of want ? s.moving!.keys : []) {
        const el = element(key),
          layer = layers().get(key);
        // A copy in auto layout would take a place in the flow and push its siblings along.
        if (!el || !layer || inFlow(s.doc, layer)) continue;
        const copy = el.cloneNode(true) as HTMLElement;
        // A cloned frame would run its component again, outside the slots and the freeze guard.
        for (const frame of copy.querySelectorAll<HTMLIFrameElement>("iframe")) {
          const name = document.createElement("span");
          name.className = "cs-placeholder";
          name.textContent = "React · " + frame.title;
          name.style.width = frame.style.width;
          name.style.height = frame.style.height;
          if (frame.previousElementSibling?.classList.contains("cs-placeholder")) frame.remove();
          else frame.replaceWith(name);
        }
        for (const node of [copy, ...copy.querySelectorAll("[data-layer]")]) {
          for (const attr of ["data-layer", "data-selected", "data-drafted", "data-lifted", "id"]) node.removeAttribute(attr);
        }
        for (const prop of ["translate", "--move-x", "--move-y"]) copy.style.removeProperty(prop);
        copy.inert = true;
        copy.setAttribute("aria-hidden", "true");
        copy.style.pointerEvents = "none";
        el.before(copy);
        standIns.push(copy);
      }
    });
    context.onDestroy(() => {
      unsubscribeStandIns();
      for (const el of standIns) el.remove();
      unsubscribeDrafts();
      for (const frame of lowering.values()) cancelAnimationFrame(frame);
      cancelAnimationFrame(reliftFrame);
      clearTimeout(relifting);
      unsubscribeFolds();
      window.removeEventListener("pointermove", resizeModifiers, true);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", relayoutSoon);
      cancelAnimationFrame(relayoutFrame);
      sizes.disconnect();
    });

    return {
      viewport,
      /** Pans or zooms with a wheel event, written with the rest of its frame's events (see `wheelFrame`). */
      wheel(event: WheelEvent) {
        if (!context.element("board")) return;
        event.preventDefault();
        wheels.push(event);
      },
      camera: {
        get: viewport.get,
        subscribe: (notify: () => void) => context.store.subscribe((_, __, changed) => {
          if (changed.includes("viewport")) notify();
        }),
      },
      selection,
      move,
      resize,
      /** What a press on a handle resizes: the one layer selected, or the box round several, measured now. */
      resizeTarget(): string | undefined {
        const { doc, selected, resizing } = get();
        if (resizing) return resizing.key;
        if (selected.some((key) => pinned(key) || held(key))) return void sayKept(selected);
        shared = sharedTo = undefined;
        if (selected.length < 2) return selected[0];
        shared = shareBox(new Map(topmost(doc, selected).map((key) => [key, boundsOf(key)])));
        return shared && SHARED;
      },
      tree,
      shown,
      fold,
      foldKey,
      /** Closes every layer in the panel. */
      collapseAll: () => setOpen([]),
      press,
      pick,
      /** Hears which layer is under the pointer, or none, and outlines the one a press would pick. */
      hover(event: PointerEvent, key: string | null) {
        over = key;
        deepHeld = deepPress(event);
        hoverPicked();
      },
      /** Reads ⌘ off a pointer move: a key let go while another window had focus is never heard here. */
      readDeep: (event: PointerEvent) => holdDeep(deepPress(event)),
      /** A double-click: selects one level deeper, or opens the pressed layer once it is the selected one. */
      enter(event: MouseEvent, key: string) {
        const { doc, selected, tool } = get();
        const deeper = deeperAt(doc, selected, key);
        if (!deeper) return void (selected.includes(key) && opens(layers().get(key)) && this.edit(key));
        if (tool === "select" && !locked(deeper) && !pinned(deeper)) selection.choose(deeper, { reason: "item-press", event });
      },
      /** Starts a drag with a drawing tool; the board follows it until the pointer lets go. */
      startDrawing(event: PointerEvent, el: Element) {
        const { tool } = get();
        if (frozen() || !isDrawTool(tool)) return;
        const at = viewport.toCanvas(event.clientX, event.clientY);
        el.setPointerCapture?.(event.pointerId);
        context.store.set({ drawing: { tool, start: at, end: at, pointer: event.pointerId } });
      },
      followDrawing(event: PointerEvent, done: boolean) {
        const d = get().drawing;
        if (!d || d.pointer !== event.pointerId) return;
        const next = { ...d, end: viewport.toCanvas(event.clientX, event.clientY) };
        if (done) finishDrawing(next);
        else context.store.set({ drawing: next });
      },
      cancelDraw: () => context.store.set({ drawing: null }),
      fit,
      zoomToSelection,
      focusBoard: giveFocus,
      open,
      frameOf,
      borderOf,
      /**
       * A frame's box for its name. Boxes are in canvas units, so only these fields move one; a pan,
       * zoom or hover reuses the last, and a page of frames measures nothing per pan step.
       */
      nameBox(s: State, key: string) {
        const at = (asked?.s === s && asked.ats.get(key)) || nameAt(s, key);
        if (nameFresh(s, key, at)) return nameBoxes.get(key)!.frame;
        const frame = frameAt(s, key);
        nameBoxes.set(key, { at, frame });
        return frame;
      },
      /** Has a frame's name measured with the other overlays; the cleanup drops it once it leaves the board, culled or deleted. */
      watchName(key: string) {
        names.add(key);
        return () => {
          names.delete(key);
          nameBoxes.delete(key);
          resized.delete(key);
        };
      },
      /** A layer's box as this state's overlays see it, measured once for all of them. */
      frameAt,
      /** A drawn layer's element, for presses that start outside it, as on a frame's name. */
      element,
      /**
       * Registers a drawn layer: its element for every measurement, and its rendered size, for layers
       * whose CSS hugs or fills (`sizesItself`). One observer serves every layer, and a batch of new sizes asks the
       * overlays to measure again once: per layer, opening a page re-ran every layer's bindings n² times.
       */
      attach(el: HTMLElement, key: string, sizesItself = true) {
        nodes.set(key, el);
        pass = undefined;
        observed.set(el, key);
        // A layer with a size in pixels is observed for its first report alone. WebKit checks every
        // observed element on every frame, which was a quarter of each pan step on a page of
        // thousands (#400). That first report is still needed: it is what tells the overlays a
        // layer has arrived, after layout, and without it a selected layer mounting out of view
        // kept its selection box hidden.
        sizes.observe(el);
        if (!sizesItself) reportOnce.add(el);
        const s = get();
        el.toggleAttribute("data-selected", s.selected.includes(key));
        el.toggleAttribute("data-building", s.building.includes(key));
        if (ringed.has(key)) el.style.setProperty("--px", 1 / s.viewport.zoom + "px");
        return () => {
          sizes.unobserve(el);
          observed.delete(el);
          if (nodes.get(key) === el) nodes.delete(key);
          pass = undefined;
        };
      },
      /** Starts a lasso on empty board. */
      lassoFrom(event: PointerEvent, board: Element) {
        const r = board.getBoundingClientRect();
        const at = { x: event.clientX - r.left, y: event.clientY - r.top };
        board.setPointerCapture?.(event.pointerId);
        context.store.set({
          lasso: { left: at.x, top: at.y, right: at.x, bottom: at.y, start: at, base: event.shiftKey ? get().selected : [], keys: [], moved: false, pointer: event.pointerId },
        });
      },
      followLasso: (event: PointerEvent, done: boolean) => lassoTo(event, done),
      cancelLasso: () => context.store.set({ lasso: null }),
      relayout,
      /** Hears the board draw again or a layer change size. */
      onLayout: (notify: () => void) => context.store.subscribe((_, __, changed) => {
        if (changed.includes("layout")) notify();
      }),
      /** Has the overlays measure again when anything in the world scrolls; scroll does not bubble, so it is caught on the way down. */
      followScroll(world: Element) {
        world.addEventListener("scroll", relayoutSoon, { capture: true, passive: true });
        return () => world.removeEventListener("scroll", relayoutSoon, { capture: true });
      },
      /** The rendered box of a layer inside its parent, for fields whose CSS says hug or fill. */
      size: (key: string) => local(key),
      /** The selection's box: the layer's own for one, the bounding box of all for several. */
      selectionFrame: perState((s: State): Frame | undefined => {
        if (s.selected.length === 1) return frameAt(s, s.selected[0]);
        const u = union(s.selected.flatMap((k) => rectAt(s, k) ?? []));
        return u && { left: u.left, top: u.top, width: u.right - u.left, height: u.bottom - u.top, rotate: 0 };
      }),
      /** The size badge, like Figma's "97 Hug × 26 Hug". */
      sizeLabel(s: State, f: Frame) {
        const lock = s.selected.every((key) => isLocked(s.doc, key)) ? " · Locked" : "";
        const one = s.selected.length === 1 ? layers().get(s.selected[0]) : undefined;
        const parent = one?.parent ? layers().get(one.parent) : undefined;
        const mode = (axis: Axis) => {
          if (!one) return "";
          const m = sizingOf(one, axis, parent ? flowOf(parent.style) : undefined);
          return m === "fixed" ? "" : m === "hug" ? " Hug" : " Fill";
        };
        return `${round(f.width)}${mode("width")} × ${round(f.height)}${mode("height")}${lock}`;
      },
      /** Guides from the drag in flight, else ⌥'s distances to the hovered layer. */
      lines: perState((s: State): Line[] => {
        if (s.guides.length) return s.guides;
        if (!s.measuring || s.moving || s.resizing || !s.hovered || !s.selected.length || s.selected.includes(s.hovered)) return [];
        const sel = union(s.selected.flatMap((k) => rectAt(s, k) ?? [])),
          hov = rectAt(s, s.hovered);
        return sel && hov ? distances(sel, hov) : [];
      }),
      /** Figma's alignment buttons: inside the parent for one layer, to each other for several. */
      align(axis: "x" | "y", where: Place) {
        const doc = get().doc,
          all = byId(doc);
        const keys = topmost(doc, get().selected).filter((k) => !inFlow(doc, all.get(k)!));
        if (keys.length === 1) {
          const l = all.get(keys[0])!,
            own = local(keys[0]),
            parent = l.parent ? element(l.parent) : null;
          if (!own || !parent) return;
          const inner = axis === "x" ? parent.clientWidth : parent.clientHeight;
          const [size, cross] = axis === "x" ? [own.w, own.h] : [own.h, own.w];
          const reverse = parentTransform(doc, l.id)[axis] < 0;
          const place = !reverse || where === "center" ? where : where === "start" ? "end" : "start";
          const at = alignedOffset(place, inner, size, cross, degrees(l.style.rotate));
          if (at !== l[axis]) commit(update(doc, l.id, (x) => ({ ...x, [axis]: at })));
          return;
        }
        const rects = keys.flatMap((k) => {
          const r = rect(k);
          return r ? [{ k, r }] : [];
        });
        const u = union(rects.map((x) => x.r));
        if (!u || rects.length < 2) return;
        let next = doc;
        for (const { k, r } of rects) {
          const [lo, hi, a, b] = axis === "x" ? [r.left, r.right, u.left, u.right] : [r.top, r.bottom, u.top, u.bottom];
          const d = where === "start" ? a - lo : where === "end" ? b - hi : (a + b) / 2 - (lo + hi) / 2;
          if (Math.abs(d) < 0.01) continue;
          const delta = localDelta(parentTransform(doc, k), axis === "x" ? d : 0, axis === "y" ? d : 0);
          next = update(next, k, l => ({ ...l, x: round(l.x + delta.x), y: round(l.y + delta.y) }));
        }
        if (next !== doc) commit(next);
      },
      /** Spreads three or more layers of one free frame, or of the page, evenly between the outermost two. */
      distribute(axis: "x" | "y") {
        const { doc, selected } = get();
        const keys = spreadable(doc, selected);
        if (!keys.length) return;
        // The gaps run across all of them, so a hold on one keeps them all.
        if (keys.some(held)) return sayKept(keys);
        const moves = spread(keys.map((key) => ({ key, rect: boundsOf(key).rect })), axis);
        if (!moves) return void (frozen() || context.store.set({ notice: "These layers overlap too much to space them evenly." }));
        const at: Record<string, Point> = {};
        for (const [key, by] of moves) {
          if (!by) continue;
          const l = layers().get(key)!,
            delta = localDelta(parentTransform(doc, key), axis === "x" ? by : 0, axis === "y" ? by : 0);
          // A layer on whole pixels stays on them, as after a resize; one that isn't keeps hundredths.
          const put = (from: number, step: number) => {
            const to = round(from + step);
            return Math.abs(step) < 0.005 ? from : Number.isInteger(from) ? Math.round(to) : to;
          };
          const to = { x: put(l.x, delta.x), y: put(l.y, delta.y) };
          if (to.x !== l.x || to.y !== l.y) at[key] = to;
        }
        if (Object.keys(at).length) commit({ ...doc, elements: doc.elements.map((l) => (at[l.id] ? { ...l, ...at[l.id] } : l)) });
      },
      flip(horizontal: boolean) {
        const { doc, selected } = get();
        if (!selected.length || frozen() || selected.some(locked)) return;
        const at = origin();
        commit(flipSelection(doc, selected, horizontal, id => rectAt(get(), id) ?? pageBox(byId(doc).get(id)!, at)));
      },
      setFlow(id: string, flow: Flow) {
        commit(switchFlow(get().doc, id, flow, (key) => {
          const box = local(key);
          return box && { ...box, w: sizeOf(key).width };
        }));
      },
      setSizing(id: string, axis: Axis, mode: Sizing) {
        const size = element(id) && sizeOf(id);
        commit(update(get().doc, id, (l) => withSizing(l, axis, mode, size?.[axis])));
      },
      setPad(id: string, x: Place, y: Place) {
        commit(update(get().doc, id, (l) => ({ ...l, style: { ...l.style, ...padPatch(l.style, flowOf(l.style), x, y) } })));
      },
      setStyle(id: string, patch: Record<string, string>, group?: string) {
        commit(update(get().doc, id, (l) => ({ ...l, style: { ...l.style, ...patch } })), {}, group);
      },
      rotate(id: string, by: number) {
        commit(update(get().doc, id, (l) => ({ ...l, style: { ...l.style, rotate: turnedTo(get().doc, l, rotated(l.style.rotate, by)) } })));
      },
      /**
       * How an agent's presence is drawn. The layers themselves arrive in the document, from its
       * preview; this only says who is working, which layers have just arrived and still show as
       * skeletons, and where its cursor and selection sit.
       */
      agent: {
        start: (agent: Agent) => context.store.set({ agent, agentTarget: null, building: [] }),
        /** The owner can learn who the agent is after it has started. */
        identify: (agent: Agent) => context.store.set({ agent }),
        arrive: (ids: string[]) => context.store.set({ building: [...new Set([...get().building, ...ids])] }),
        done(ids: string[]) {
          if (!ids.length) return;
          const ready = new Set(ids);
          context.store.set({ building: get().building.filter((k) => !ready.has(k)) });
        },
        target: (id: string | null) => context.store.set({ agentTarget: id }),
        stop: () => context.store.set({ agent: null, agentTarget: null, building: [] }),
      },
      /** The layers still showing as skeletons. */
      building: () => get().building,
      /** What `carbon canvas view state` reports of the editor. */
      view: () => {
        const { doc, page, selected, editing, tool, viewport: at } = get();
        return { doc, page, selected, editing, tool, viewport: at };
      },
      /** Selects layers from outside a press: an agent's `view select`, or a host's own list. */
      select: (ids: string[]) => context.store.set({ selected: ids, editing: null }),
      setTool(tool: Tool) {
        if (tool === "Ask" && !context.options().canAsk) return;
        if (!frozen() || tool === "select" || tool === "hand")
          context.store.set({ tool, ...(tool !== "select" && enteredReact() && { editing: null }) });
      },
      setPage(page: string) {
        closeName(true);
        context.store.set({ ...derive(get().doc, page), page, selected: [], editing: null, hovered: null });
        // The new page's layers mount on the next render; open it once they have.
        requestAnimationFrame(open);
      },
      setHovered: (hovered: string | null) => context.store.set({ hovered }),
      /** Filters the layers list by name; null closes its field, and the keys go back to the board. */
      search(query: string | null) {
        context.store.set({ query });
        if (query === null) giveFocus();
      },
      /** Whether the layers list is on screen; a canvas beside a chat has none. */
      listed: () => !!context.element("tree"),
      /** Makes a layer's name in the layers panel a field, its row brought into view. False where no field can open. */
      rename(key: string) {
        if (!context.element("tree")) return false;
        if (fixedName(key)) {
          if (held(key)) sayKept([key]);
          return false;
        }
        closeName(true);
        // A search that leaves its row out would leave no field to type in.
        if (searching() && !shown(get()).some((r) => r.key === key)) context.store.set({ query: null });
        reveal([key]);
        named = document.activeElement;
        namings++;
        context.store.set({ renaming: key });
        return true;
      },
      /** Which rename is under way, so what is left of a closed field can't end the next one. */
      naming: () => namings,
      /** Hears each change to the name field; none once it reads as it did when it opened. */
      typeName: (name: string | null) => void (typedName = name),
      /**
       * Closes this layer's name field, keeping the name typed or not. `back` says a key closed it, which
       * gives focus back to what had it: a press elsewhere has already put it where the reader wants it.
       */
      endRename(key: string, keep: boolean, back = false) {
        if (get().renaming !== key) return;
        const from = named;
        closeName(keep);
        if (!back) return;
        const held = from?.isConnected && [context.element("board"), context.element("tree")].some((el) => el?.contains(from));
        if (held) (from as HTMLElement).focus({ preventScroll: true });
        else giveFocus();
      },
      edit: (editing: string | null) => context.store.set({ editing: editing && (frozen() || held(editing) || pinned(editing)) ? null : editing }),
      /** Whether an agent's draft holds any of these layers. */
      holds: (keys: string[]) => keys.some(held),
      /** Stops editing this layer, or does nothing where another has been opened since. */
      leave: (key: string) => void (get().editing === key && context.store.set({ editing: null })),
      /** Inspector writes. Typing into one field joins one undo step. */
      write(apply: (doc: Document) => Document, group?: string) {
        const doc = get().doc,
          next = apply(doc);
        if (next !== doc) commit(next, {}, group);
      },
      // Undo is an edit too: while the document is locked it would rewrite what the agent drafts on.
      undo: () => void (frozen() || context.options().onUndo?.()),
      redo: () => void (frozen() || context.options().onRedo?.()),
      remove() {
        toFree((free) => commit(remove(get().doc, free), { selected: get().selected.filter((key) => !free.includes(key)) }));
      },
      /**
       * Wraps the selection in a new group or frame, measured off the board so layers that hug or
       * sit in auto layout keep the size they show. A wrap that would move auto layout children is
       * refused, with the reason left in `notice`.
       */
      wrap(kind: "Group" | "Frame") {
        const { doc, page, selected } = get();
        const board = context.element("board") as HTMLElement | null | undefined;
        if (selected.length < 2 || !board || frozen() || selected.some(locked) || !allFree()) return;
        try {
          const wrapped = wrapSelection(doc, page, selected, board, kind);
          commit(wrapped.doc, { selected: wrapped.ids, notice: "" });
        } catch (error) {
          context.store.set({ notice: error instanceof Error ? error.message : String(error) });
        }
      },
      duplicate() {
        toFree((free) => {
          const { doc, copies } = duplicate(get().doc, free);
          commit(doc, { selected: copies });
        });
      },
      /** Moves the selection in front of or behind its siblings, in one undo step. */
      reorder(to: Order) {
        const { doc, selected } = get();
        if (selected.some(locked) || !allFree()) return;
        const next = reorder(doc, selected, to);
        if (next !== doc) commit(next);
      },
      /** Hides the selection, or shows it when any of it is hidden. */
      toggleHidden() {
        const { selected } = get();
        if (!selected.length || selected.some(locked)) return;
        // The reader's own lock doesn't keep a layer in sight, as in Figma.
        toFree((free) => commit(toggleHidden(get().doc, new Set(free))), (key) => !held(key));
      },
      /** Locks these layers, or unlocks them when all of them are. One locked with its frame waits for the frame. */
      toggleLocked(keys = get().selected) {
        const { doc } = get();
        const drafted = keys.filter(held);
        keys = keys.filter((key) => !held(key));
        const own = keys.filter((key) => !ancestorsOf(doc, key).some((a) => byId(doc).get(a)?.locked));
        if (own.some(locked)) return;
        const { editing } = get(), board = context.element("board");
        if (editing && board) blurEditing(board, editing);
        if (own.length) commit(toggleLocked(get().doc, new Set(own)));
        else if (keys.length) context.store.set({ notice: "This layer is locked with the frame around it. Unlock the frame instead." });
        sayKept(drafted);
      },
      /** A drag, a lasso or a drawing is under way. */
      dragging() {
        const { moving, resizing, lasso, drawing, reordering } = get();
        return !!(moving || resizing || lasso || drawing || reordering);
      },
      /**
       * Picks what a plain click on `pressed` would, on the board or in the layers list, and on the board
       * the layer whose lock holds `pressed`: the menu is where it unlocks. False where no menu opens.
       */
      pickForMenu(pressed: string, onBoard = false) {
        const { tool, editing } = get();
        const board = context.element("board");
        const held = onBoard && [pressed, ...ancestorsOf(get().doc, pressed)].filter((k) => layers().get(k)?.locked).at(-1);
        const key = held || (onBoard && editing !== pressed ? pick(pressed) : pressed);
        if ((tool !== "select" && tool !== "hand") || editing === key || locked(key)) return false;
        if (editing && board) blurEditing(board, editing);
        if (editing) context.store.set({ editing: null });
        // A bare event: the ⌃ of a Mac's ⌃-click would extend the selection.
        press(new MouseEvent("contextmenu"), key);
        return get().selected.length > 0;
      },
      /** Whether ⌘C and ⌘X mean the selected layers. While points are edited or Ask is on they don't, as Delete doesn't. */
      copies: () => get().selected.length > 0 && !get().editing && get().tool !== "Ask",
      /** The selection as clipboard text, each top-level layer placed and sized as it shows on the page. */
      copy: () => {
        const seen = new Map<string, Inside>();
        return copyLayers(get().doc, get().selected, (id) => {
          const { parent } = layers().get(id)!;
          const { turn, fine } = parent ? insideOf(parent, seen) : ({} as Partial<Inside>);
          return { ...pageAt(id, seen), ...sizeOf(id), turn, fine };
        });
      },
      /**
       * Where a paste goes: into the one selected frame, else beside the selection, else onto the
       * page. `beside` names frames a paste never goes into, such as the one that was copied.
       */
      pasteTarget(beside: (id: string) => boolean): PasteTarget {
        const { doc, page, selected, viewport: v } = get();
        const chosen = topmost(doc, selected);
        const first = layers().get(chosen[0]);
        const into = chosen.length === 1 && first?.kind === "Frame" && !first.group && !beside(first.id);
        let parent = (into ? first.id : first?.parent) ?? null;
        // Beside a frame the reader locked or an agent holds, since nothing goes into it.
        while (parent && (pinned(parent) || held(parent))) parent = layers().get(parent)?.parent ?? null;
        if (parent) {
          const f = frameOf(parent);
          const inside = insideOf(parent), { x, y } = inside.origin, { t, r, b, l } = borderOf(parent);
          return { page, parent, flow: usesFlow(layers().get(parent)), ...inside,
            area: f && { left: x, top: y, right: x + f.width - l - r, bottom: y + f.height - t - b } };
        }
        const board = context.element("board") as HTMLElement | null | undefined;
        return { page, parent, origin: { x: 0, y: 0 },
          area: board ? { left: -v.x / v.zoom, top: -v.y / v.zoom, right: (board.clientWidth - v.x) / v.zoom, bottom: (board.clientHeight - v.y) / v.zoom } : undefined };
      },
      keydown(event: KeyboardEvent) {
        // A handle, a tree row or a layer already took the key; see `innermost`.
        if (get().tool === "Ask" || typing(event) || event.defaultPrevented || (event.target as Element | null)?.closest(".ce-markup, carbon-annotate")) return;
        const { selected } = get();
        // Keys that change layers answer only from the board and the layers tree: the root also
        // holds the inspector and whatever the host floats over the stage, and Delete pressed on
        // a button there must not take the selection with it.
        const target = event.target as Node | null;
        const onLayers = !!target && [context.element("board"), context.element("tree")].some((el) => el?.contains(target));
        const letter = event.key.toLowerCase();
        const stacking = stackingKey(event);
        // A shifted letter with no tool of its own still picks the plain one, as it did before ⇧P and ⇧L.
        const toolKey = !event.metaKey && !event.ctrlKey && !event.altKey ? (event.shiftKey && toolKeys["⇧" + letter]) || toolKeys[letter] : undefined;
        if (matchesShortcut(event, "mod+shift+z")) this.redo();
        else if (matchesShortcut(event, "mod+z")) this.undo();
        else if (event.key === "Escape" && get().drawing) this.cancelDraw();
        else if (event.key === "Escape" && enteredReact()) this.edit(null);
        else if (event.key === "Escape" && selected.length) {
          // Held down, the Escape that ended a text would go on to clear the selection.
          if (!event.repeat) change("selected", parentsOf(get().doc, selected), { reason: "escape-key", event });
        }
        else if (onLayers && selected.length && (matchesShortcut(event, "shift+h") || matchesShortcut(event, "shift+v"))) allFree() && this.flip(letter === "h");
        else if (toolKey) this.setTool(toolKey);
        // By the key's place too: ⇧2 types another character on most layouts, and a 2 on a French one.
        else if (event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && (event.code === "Digit2" || event.key === "2") && selected.length) zoomToSelection();
        else if (!onLayers) return;
        else if (matchesShortcut(event, "mod+d")) this.duplicate();
        // Only with a selection: otherwise ⌘[ and ⌘] stay the app's, which go back and forward.
        else if (stacking && selected.length) this.reorder(stacking);
        // Figma's own chord, by code: ⌥ turns both letters into others on a Mac.
        else if (event.ctrlKey && event.altKey && !event.metaKey && !event.shiftKey && (event.code === "KeyH" || event.code === "KeyV") && spreadable(get().doc, selected).length)
          allFree() && this.distribute(event.code === "KeyH" ? "x" : "y");
        else if (matchesShortcut(event, "mod+shift+h") && selected.length) this.toggleHidden();
        // Only with a layer to name: otherwise ⌘R stays the app's, which refreshes a panel. With several it
        // does nothing here either, rather than reload what is beside the canvas.
        else if (chord(event, "r") && selected.length && context.element("tree")) selected.length === 1 && this.rename(selected[0]);
        else if (chord(event, "l", true) && selected.length) this.toggleLocked();
        // By code: ⌥ turns G into another character on a Mac.
        // Only with something to wrap: otherwise ⌘G stays the app's, which opens a notification.
        else if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.code === "KeyG" && selected.length > 1) this.wrap(event.altKey ? "Frame" : "Group");
        else if (matchesShortcut(event, "mod+a")) {
          // In the list a search narrows it to the layers found.
          const rows = searching() && context.element("tree")?.contains(target) ? shown(get()).filter((r) => !r.around) : get().rows;
          const free = rows.map((r) => r.key).filter((key) => !pinned(key));
          const all = free.every((key) => selected.includes(key));
          change("selected", all ? selected.filter((key) => !free.includes(key)) : [...new Set([...selected, ...free])], { reason: "list-navigation", event });
        }
        else if (event.key === "Backspace" || event.key === "Delete") this.remove();
        else if (event.key === " " && !event.repeat) context.store.set({ panning: true });
        else if (event.key === "Enter" && selected.length === 1 && opens(layers().get(selected[0]))) this.edit(selected[0]);
        else if (event.key.startsWith("Arrow") && !event.altKey && selected.length) {
          const step = event.shiftKey ? 10 : 1;
          const [dx, dy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key]!;
          nudge(dx, dy);
        } else return;
        event.preventDefault();
        // The app binds some of the same chords on the document — ⌘G opens a notification, ⌘D
        // dictates — and those listeners ignore defaultPrevented, so a key used here ends here.
        event.stopPropagation();
      },
    };
  },
  slots: (slot) => ({
    root: slot({
      // `rev` first: the root's consumer spreads this, so it is read, and checked, before `doc`.
      state: (s: State) => ({ rev: s.rev, doc: s.doc, page: s.page, tool: s.tool, selected: s.selected, editing: s.editing, notice: s.notice }),
      attrs: () => ({}),
      on: { keydown: (event, { api }) => api.keydown(event as KeyboardEvent) },
    }),
    board: slot({
      role: "region",
      attrs: (s: State) => ({
        tabindex: "0",
        "aria-label": "Canvas",
        "data-tool": s.tool,
        style: css({ position: "relative", overflow: "clip", "touch-action": "none", "user-select": "none" }),
      }),
      live: live((s: State) => ({
        "data-panning": s.panning ? "" : undefined,
        "data-measuring": s.measuring ? "" : undefined,
        // Point editing draws its own handles, so the selection box and hover step aside.
        "data-vector-editing": s.editing && byId(s.doc).get(s.editing)?.path ? "" : undefined,
      })),
      // Fit once the board has a size; on mount it may have none yet.
      bind: (el, part) => {
        const observer = new ResizeObserver(() => {
          if (!el.clientWidth || !el.clientHeight) return;
          observer.disconnect();
          part.api.open();
        });
        observer.observe(el);
        return () => observer.disconnect();
      },
      on: {
        wheel: (event, { api }) => {
          if (!(event.target as Element)?.closest(".ce-comment-box")) api.wheel(event as WheelEvent);
        },
        keydown: (event, { api, store }) => {
          // A focused layer's arrows move the selected layer it is or sits in; the board's own pan the view.
          const layer = (event.target as Element | null)?.closest?.<HTMLElement>("[data-layer]");
          if (layer) {
            const { doc, selected } = store.get(),
              key = layer.dataset.layer!;
            api.move.keydown(event as KeyboardEvent, [key, ...ancestorsOf(doc, key)].find((k) => selected.includes(k)) ?? api.pick(key));
          }
          if (!event.defaultPrevented && !typing(event) && !(event.target as Element)?.closest(".ce-markup")) api.viewport.keydown(event as KeyboardEvent);
        },
        pointerdown: (e, { el, api, store }) => {
          const event = e as PointerEvent;
          const { tool, panning, editing } = store.get();
          if (menuPress(event)) return;
          if (event.button === 1 || tool === "hand" || panning) return api.viewport.pointerdown(event);
          if (event.button !== 0 || !el || tool === "Ask") return;
          // Pen and Pencil presses are taken before they reach here, by the vector tools.
          if (tool !== "select") return api.startDrawing(event, el);
          const layer = (event.target as Element).closest<HTMLElement>("[data-layer]");
          if (editing && editing !== layer?.dataset.layer && (layer || event.target === el)) blurEditing(el, editing);
          if (layer && el.contains(layer)) {
            if (editing === layer.dataset.layer) return;
            store.set({ editing: null });
            const key = api.pick(layer.dataset.layer!, event.metaKey || event.ctrlKey);
            api.press(event, key, true);
            return api.move.pointerdown(event, key, api.element(key) ?? layer);
          }
          // Handles and overlays take their own presses; only empty board starts a lasso.
          if (event.target !== el) return;
          store.set({ editing: null, ...(!event.shiftKey && { selected: [] }) });
          api.lassoFrom(event, el);
        },
        pointermove: (e, { api }) => {
          api.readDeep(e as PointerEvent);
          if (!api.followLasso(e as PointerEvent, false)) api.followDrawing(e as PointerEvent, false);
        },
        pointerup: (e, { api }) => void (api.followLasso(e as PointerEvent, true) || api.followDrawing(e as PointerEvent, true)),
        pointercancel: (_e, { api }) => {
          api.cancelDraw();
          api.cancelLasso();
        },
        dblclick: (event, { api }) => {
          const layer = (event.target as Element).closest<HTMLElement>("[data-layer]");
          if (layer) api.enter(event as MouseEvent, layer.dataset.layer!);
        },
        pointerover: (event, { api }) =>
          api.hover(event as PointerEvent, (event.target as Element).closest("[data-layer]")?.getAttribute("data-layer") ?? null),
        pointerleave: (event, { api }) => api.hover(event as PointerEvent, null),
      },
    }),
    // The outline of a layer being dragged out, drawn in canvas units inside the world.
    draft: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State) => {
        const g = s.drawing && draftShape(s.drawing, s.viewport.zoom);
        return g
          ? { style: `position:absolute;left:${g.x}px;top:${g.y}px;width:${g.width}px;height:${g.height}px;overflow:visible;pointer-events:none`, viewBox: `0 0 ${g.width} ${g.height}` }
          : { style: "display:none" };
      }),
    }),
    draftPath: slot({
      attrs: () => ({}),
      live: live((s: State) => ({ d: (s.drawing && draftShape(s.drawing, s.viewport.zoom)?.d) || "M0 0" })),
    }),
    // The transform alone, never the SDK's `viewport.style`: that also sets `--canvas-zoom`, an
    // inherited custom property, so every zoom step restyled every layer on the page (CBN-352).
    world: slot({
      attrs: () => ({ style: css({ position: "absolute", left: "0", top: "0" }) }),
      bind: (el, { api }) => api.followScroll(el),
      live: live((s: State) => ({ style: `transform:translate(${s.viewport.x}px,${s.viewport.y}px) scale(${s.viewport.zoom});transform-origin:0 0` })),
    }),
    // What draws at a constant screen size reads the zoom here, beside the layers rather than above
    // them. The overlays sit beside the world, not in it, so they take its transform themselves.
    overlays: slot({
      attrs: () => ({}),
      live: live((s: State) => ({
        style: `transform:translate(${s.viewport.x}px,${s.viewport.y}px) scale(${s.viewport.zoom});transform-origin:0 0;--canvas-zoom:${s.viewport.zoom}`,
      })),
    }),
    zoom: slot({
      attrs: () => ({}),
      live: live((s: State) => ({ "data-zoom": Math.round(s.viewport.zoom * 100) + "%" })),
    }),
    lasso: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State) => ({
        style: s.lasso?.moved
          ? `position:absolute;pointer-events:none;left:${s.lasso.left}px;top:${s.lasso.top}px;width:${s.lasso.right - s.lasso.left}px;height:${s.lasso.bottom - s.lasso.top}px`
          : "display:none",
      })),
    }),
    // Overlays read the board rather than the document, so auto layout, hug sizes and drafts
    // in flight all show as drawn. Layers bind before overlays, so their live styles land first.
    outline: slot<{ value: string }>({
      props: { value: "string" },
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api, key }) => {
        const f = s.selected.length > 1 ? api.frameAt(s, key) : undefined;
        return { style: f ? frameCss(f) : "display:none" };
      }),
    }),
    // The agent's own selection, in its colour with its name, apart from the reader's.
    agentSelection: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api }) => {
        const f = s.agent && s.agentTarget ? api.frameAt(s, s.agentTarget) : undefined;
        return f
          ? { style: frameCss(f) + `;--agent:${s.agent!.color}`, "data-name": s.agent!.name }
          : { style: "display:none", "data-name": undefined };
      }),
    }),
    agentCursor: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api }) => {
        const f = s.agentTarget ? api.frameAt(s, s.agentTarget) : undefined;
        return s.agent && f
          ? { style: css({ left: f.left + f.width * 0.6 + "px", top: f.top + f.height * 0.6 + "px", "--agent": s.agent.color }), "data-name": s.agent.name }
          : { style: "display:none", "data-name": undefined };
      }),
    }),
    hover: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api }) => {
        const f = s.hovered && !s.selected.includes(s.hovered) && !s.moving && !s.resizing && !s.lasso ? api.frameAt(s, s.hovered) : undefined;
        return { style: f ? frameCss(f) : "display:none" };
      }),
    }),
    // A top-level frame's name above its corner, as Figma draws it. The box is the frame's own, so
    // the name turns with it; only the name takes presses, which select and drag the frame.
    frameName: slot<{ value: string }>({
      props: { value: "string" },
      attrs: (s: State, { key }) => ({ "aria-hidden": "true", "data-name-of": key, "data-selected": s.selected.includes(key) ? "" : undefined, "data-locked": byId(s.doc).get(key)?.locked ? "" : undefined }),
      bind: (_el, { api, key }) => api.watchName(key),
      live: live((s: State, { api, key }) => {
        // The agent's name chip takes the same corner while it works on this frame.
        const f = s.agent && s.agentTarget === key ? undefined : api.nameBox(s, key);
        return { style: f ? frameCss(f) : "display:none" };
      }),
      on: {
        pointerdown: (e, { api, key, store }) => {
          const event = e as PointerEvent;
          const { tool, panning, editing } = store.get();
          const layer = api.element(key);
          if (event.button !== 0 || menuPress(event) || tool !== "select" || panning || !layer) return;
          if (editing && editing !== key) blurEditing(layer, editing);
          store.set({ editing: null });
          api.press(event, key, true);
          api.move.pointerdown(event, key, layer);
        },
        // After the board's pointerover, which finds no layer under the name and clears the hover.
        pointerenter: (_event, { api, key }) => api.setHovered(key),
      },
    }),
    selection: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api }) => {
        const f = s.selected.length && !s.lasso ? api.selectionFrame(s) : undefined;
        return f ? { style: frameCss(f), "data-size": api.sizeLabel(s, f) } : { style: "display:none", "data-size": undefined };
      }),
    }),
    guide: slot<{ value: string }>({
      props: { value: "string" },
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api, key }) => {
        const line = api.lines(s)[Number(key)];
        if (!line) return { style: "display:none", "data-kind": undefined, "data-axis": undefined, "data-label": undefined };
        const vertical = Math.abs(line.x1 - line.x2) < Math.abs(line.y1 - line.y2);
        return {
          "data-kind": line.kind,
          "data-axis": vertical ? "y" : "x",
          "data-label": line.label,
          style: css({
            left: Math.min(line.x1, line.x2) + "px",
            top: Math.min(line.y1, line.y2) + "px",
            width: Math.abs(line.x2 - line.x1) + "px",
            height: Math.abs(line.y2 - line.y1) + "px",
          }),
        };
      }),
    }),
    handle: slot<{ value: string }>({
      props: { value: "string" },
      attrs: (_s: State, { key, api }) => ({
        type: "button",
        "aria-label": `Resize ${key}`,
        ...api.resize.handleAttrs(key as ResizeHandle),
      }),
      on: {
        pointerdown: (event, { el, api, key }) => {
          const target = api.resizeTarget();
          if (el && target) api.resize.pointerdown(event as PointerEvent, target, key as ResizeHandle, el);
        },
        keydown: (event, { api, key }) => {
          const target = api.resizeTarget();
          if (target && api.resize.keydown(event as KeyboardEvent, target, key as ResizeHandle)) event.preventDefault();
        },
      },
    }),
    tree: slot({
      // `rev` before `rows` and `doc`, for the reason on `derive`; the tree reads it first.
      state: (s: State, { api }) => ({ rev: s.rev, rows: api.shown(s), selected: s.selected, renaming: s.renaming, query: s.query, doc: s.doc }),
      attrs: () => ({ "aria-label": "Layers" }),
    }),
    row: slot<{ value: string }>({
      props: { value: "string" },
      attrs: (s: State, { key, api }) => ({
        tabindex: "0",
        "data-row": key,
        "data-selected": s.selected.includes(key) ? "" : undefined,
        "data-moving": api.tree.moving(s, key) ? "" : undefined,
      }),
      live: live((s: State, { key }) => ({ "data-hovered": s.hovered === key ? "" : undefined })),
      bind: (el, part) => part.api.tree.bind(el, part.key),
      on: {
        pointerdown: (event, { api, key }) => {
          // The fold chevron opens and closes, and the lock locks; neither selects nor drags. Nor does
          // a press in the name's field, which places the caret.
          if (typing(event) || (event.target as Element).closest?.("[data-fold], [data-lock]") || menuPress(event as PointerEvent)) return;
          api.press(event as PointerEvent, key);
          api.tree.pointerdown(event as PointerEvent, key);
        },
        pointerenter: (_event, { api, key }) => api.setHovered(key),
        pointerleave: (_event, { api }) => api.setHovered(null),
        dblclick: (event, { api, key }) => {
          if ((event.target as Element).closest?.("[data-name]")) api.rename(key);
        },
        keydown: (event, { api, key }) => {
          if (typing(event)) return;
          if (api.tree.keydown(event as KeyboardEvent, key) || api.foldKey(event as KeyboardEvent, key)) event.preventDefault();
        },
      },
    }),
  }),
});
