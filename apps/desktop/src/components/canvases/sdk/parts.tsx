import { shortcutCaps } from "@/lib/platform";
import { createContext, memo, startTransition, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type CSSProperties, type MutableRefObject, type ReactNode, type RefObject } from "react";
import { usePart, usePrimitive } from "@ui-sdk/react/primitive";
import { Toolbar, ToolbarButton, ToolbarGroup, ToolbarSeparator } from "@ui-sdk/react/toolbar";
import { Toggle, ToggleGroup } from "@ui-sdk/react/toggle";
import { NumberInput, NumberInputControl, NumberInputScrubArea } from "@ui-sdk/react/number-input";
import { Select, SelectContent, SelectItem, SelectList, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import {
  AlignCenterHorizontal,
  AlignHorizontalSpaceBetween,
  AlignVerticalSpaceBetween,
  Columns2,
  Rows2,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  Link2,
  Lock,
  LockOpen,
  Unlink,
  Radius,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  Atom,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Circle,
  Frame,
  Group,
  Hand,
  Maximize,
  MoveUpRight,
  Pencil,
  MousePointer2,
  PenTool,
  Plus,
  Redo2,
  RotateCw,
  Search,
  Slash,
  Square,
  SquareDashedMousePointer,
  Star as StarIcon,
  Triangle,
  Type,
  Undo2,
  Video,
  Lasso as LassoIcon,
  PaintBucket,
  Spline,
  Scissors,
  Eraser,
  X,
  type LucideIcon,
} from "lucide-react";
import { holdsLayer, type DraftLock } from "../draftLock";
import { createVectorEdit, useVectorEdit, VectorEdit, type EditTool } from "../vectorEditState";
import { mirrorOf, networkOf, setMirror, translateVertices, type Mirror, type Network } from "../vectorNetwork";
import { networkLayer, rotate as turn, sub as minus } from "../vectorEdit";
import { GridOutline18 } from "@/components/icons/nucleo";
import { FlowFreeIcon, FlowHorizontalIcon, FlowVerticalIcon } from "@/components/icons/FlowIcons";
import { boardLayerStyle, degrees, percent, pixels, resolve, uid, type Document, type Layer } from "@/components/canvases/document";
import {
  columnsValue,
  flowOf,
  autoGap,
  gridColumns,
  padValue,
  paddingPatch,
  rotated,
  turnedTo,
  sides,
  sizingOf,
  type Axis,
  type Flow,
  type Place,
  type Sizing,
} from "@/components/canvases/layoutModel";
import { canvasEditor, guideSlots, handles, hugePage, spreadable, type CanvasEditorOptions, type Tool } from "./primitive";
import { keepBoardFocus } from "./boardFocus";
import { useFramePreviews } from "./useFramePreviews";
import { useRelayout } from "./useRelayout";
import { captureBoard } from "./captureBoard";
import { compiledLayer } from "../reactCompile";
import { ReactBody, ReactRuns, ReactStandIn } from "./ReactBody";
import { frameSlots, warmRoots } from "./frameSlots";
import { useSteadyOrder } from "./steadyOrder";
import { createFrameStatuses, FrameStatuses } from "../reactStatus";
import { clipNeed, idleClipSlack, slackAttribute } from "./frameClip";
import { intersects, paintBounds } from "./paintBounds";
import { nextArea, type DrawnArea } from "./drawnArea";
import { drawsAlike } from "./layerMemo";
import { VectorTools } from "./VectorTools";
import { changeShapeCount } from "../shapeTools";
import { editLayers } from "../layerEdit";
import { IconButton } from "../PaintRow";
import { withDimension } from "./transform";
import { layerOrientation } from "../canvasCamera";
import { ancestorsOf, byId, childrenOf, inFlow, isLocked, sized, soleLayer, update, type ShownRow } from "./doc";
import { plainText, selectionIn, withoutFiller } from "./editableText";
import { editText, segments, spanStyle } from "../textRuns.js";
import { TypographySection } from "../InspectorTypography";
import { CanvasAsk } from "../CanvasAsk";
import { CanvasMarkup, type Snapshot } from "../CanvasMarkup";
import { CanvasCommentTarget } from "@/lib/canvasChat";
import { canvasKey, type CanvasFile } from "@/lib/canvasFile";
import { resumeRuns, usePausedRun } from "@/lib/canvasRuns";
import { Button } from "@/components/ui/button";
import { InspectorAppearance, PageAppearance } from "../InspectorAppearance";
import { countLabel, MultiLayerInspector } from "../MultiLayerInspector";
import { PageList } from "../PageList";
import { pageLayers, type Bounds } from "../pageLayers";
import { VectorShape } from "../VectorShape";
import "../editor.css";
import "./editor.css";

const glyph = { Frame, Vector: PenTool, Rectangle: Square, Text: Type, Video, React: Atom };
const flowGlyph = { free: FlowFreeIcon, vertical: FlowVerticalIcon, horizontal: FlowHorizontalIcon, grid: GridOutline18 } satisfies Record<Flow, unknown>;
type ToolItem = { tool: Tool; label: string; key: string; Icon: LucideIcon };
// A slot with several tools shows the one last picked, and a menu for the rest.
const toolSlots: { label: string; items: ToolItem[] }[] = [
  { label: "Move", items: [{ tool: "select", label: "Move", key: "V", Icon: MousePointer2 }] },
  { label: "Hand", items: [{ tool: "hand", label: "Hand", key: "H", Icon: Hand }] },
  { label: "Frame", items: [{ tool: "Frame", label: "Frame", key: "F", Icon: Frame }] },
  {
    label: "Shapes",
    items: [
      { tool: "Rectangle", label: "Rectangle", key: "R", Icon: Square },
      { tool: "Line", label: "Line", key: "L", Icon: Slash },
      { tool: "Arrow", label: "Arrow", key: "⇧L", Icon: MoveUpRight },
      { tool: "Ellipse", label: "Ellipse", key: "O", Icon: Circle },
      { tool: "Polygon", label: "Polygon", key: "", Icon: Triangle },
      { tool: "Star", label: "Star", key: "", Icon: StarIcon },
    ],
  },
  {
    label: "Drawing",
    items: [
      { tool: "Pen", label: "Pen", key: "P", Icon: PenTool },
      { tool: "Pencil", label: "Pencil", key: "⇧P", Icon: Pencil },
    ],
  },
  { label: "Text", items: [{ tool: "Text", label: "Text", key: "T", Icon: Type }] },
  { label: "Ask", items: [{ tool: "Ask", label: "Ask", key: "C", Icon: SquareDashedMousePointer }] },
];

/** A shortcut as key caps, written the way the menus show it: "⌥⌘G" draws ⌥, ⌘ and G. */
export function Shortcut({ keys }: { keys: string }) {
  return shortcutCaps(keys).map((k, i) => <Kbd key={i}>{k}</Kbd>);
}

type Api = ReturnType<typeof usePrimitive<typeof canvasEditor>>["api"];

export type CanvasSdkApi = Api;

const noLayers: Layer[] = [];

type Shown = { building: string[]; doc: Document; page: string; tool: Tool; selected: string[]; editing: string | null; notice: string; api: Api; locked: boolean; lock?: DraftLock | null };
const EditorState = createContext<Shown | null>(null);
/** The video whose controls show: the one selected, with the Move tool. */
const ControlledVideo = createContext<string | null>(null);
const useEditor = () => {
  const state = useContext(EditorState);
  if (!state) throw Error("Canvas editor parts render inside EditorRoot.");
  return state;
};

/**
 * The editor's root: it holds the primitive, and the three regions below read it. They are
 * separate components because the app's shell owns where each one sits — the nav rides the
 * shell's sidebar, the inspector comes and goes — while one store still joins them.
 */
export function EditorRoot({
  document,
  onDocumentChange,
  onUndo,
  onRedo,
  locked = false,
  lock,
  canAsk,
  view,
  openLayers,
  onOpenLayersChange,
  apiRef,
  children,
  ...props
}: CanvasEditorOptions & { apiRef?: MutableRefObject<Api | null>; children: ReactNode } & Omit<ComponentProps<"section">, "children" | "className" | "style"> & {
    className?: string;
  }) {
  const handle = usePrimitive(canvasEditor, { document, onDocumentChange, onUndo, onRedo, locked, lock, canAsk, view, openLayers, onOpenLayersChange });
  const api = handle.api;
  const [vectorEdit] = useState(createVectorEdit);
  if (apiRef) apiRef.current = api;
  return usePart(
    handle,
    "root",
    {},
    {
      ...props,
      children: (state) => (
        <EditorState.Provider value={{ ...state, api, locked, lock }}>
          <VectorEdit.Provider value={vectorEdit}>{children}</VectorEdit.Provider>
        </EditorState.Provider>
      ),
    },
    "section",
  );
}

/** Pages and the layers tree. */
export function EditorNav() {
  const { doc, page, api, locked } = useEditor();
  return (
    <>
      <Pages doc={doc} page={page} api={api} locked={locked} />
      <LayerList />
    </>
  );
}

/**
 * The board under its tool bar. `history` says which of undo and redo have a step to take;
 * `extra` adds the host's own buttons after the tools.
 */
export function EditorStage({ history, file, extra }: { file: CanvasFile; history: { undo: boolean; redo: boolean }; extra?: ReactNode }) {
  const { tool, api, locked, doc, editing } = useEditor();
  const pointEditing = !!editing && !!byId(doc).get(editing)?.path;
  return (
    <>
      {tool !== "Ask" && <Tools tool={tool} history={locked ? { undo: false, redo: false } : history} locked={locked} api={api} extra={extra} />}
      {pointEditing && tool !== "Ask" && <VectorEditBar tool={tool} api={api} locked={locked} />}
      <Board file={file} />
    </>
  );
}

/**
 * The inspector. While the document or the selection is locked it still shows the values, and takes
 * no input. `actions` sit beside one selected layer's kind: what the host can do with it, like export.
 */
export function EditorInspector({ actions }: { actions?: ReactNode }) {
  const { doc, page, selected, api, locked: frozen, lock, editing } = useEditor();
  const locked = frozen || (!!lock && (selected.length ? selected.some((id) => holdsLayer(lock, doc, id)) : lock.pages.has(page)));
  return (
    <div className="cs-inspector-body" inert={locked}>
      <Inspector key={locked ? "locked" : "editable"} doc={doc} page={page} selected={selected} editing={editing} api={api} actions={actions} />
    </div>
  );
}

/** Why the editor refused the last structural edit, until the next edit lands. */
export function EditorNotice() {
  const { notice } = useEditor();
  return notice ? <p className="cs-notice" role="alert">{notice}</p> : null;
}

/** Says why a canvas opened with its components off, naming the ones to look at first. */
export function ComponentsNotice({ file }: { file: CanvasFile }) {
  const { doc } = useEditor();
  const key = canvasKey(file);
  const paused = usePausedRun(key);
  if (!paused || !doc.elements.some((l) => l.kind === "React")) return null;
  const names = paused.flatMap((id) => byId(doc).get(id)?.name ?? []).map((name) => `“${name}”`);
  return (
    <div className="cs-notice" role="alert">
      {names.length
        ? `Carbon closed or stopped responding while starting ${names.join(" and ")}. Check the code before you run components again.`
        : "Carbon closed or stopped responding while this canvas ran components."}
      <Button size="sm" variant="secondary" onClick={() => resumeRuns(key)}>Run components</Button>
    </div>
  );
}

/** The editor's document, page, selection, tool and lock, for a host acting on them from outside the board. */
export function useEditorState() {
  const { doc, page, selected, tool, locked, notice, api } = useEditor();
  return { doc, page, selected, tool, locked, notice, api };
}

/** The pages of the open document and which one shows, for a host drawing its own page switch. */
export function useEditorPages() {
  const { doc, page, api } = useEditor();
  return { pages: doc.pages, page, setPage: api.setPage };
}

/**
 * The page list: icons, dividers, drag or ⌥↑↓ to reorder, double-click to rename.
 * During a preview its edits bounce off the locked editor, and switching pages still works.
 */
function Pages({ doc, page, api, locked }: { doc: Document; page: string; api: Api; locked: boolean }) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const rename = (id: string | null) => setRenaming(locked ? null : id);
  return (
    <section className="cs-section cs-pages-section">
      <div className="cs-section-head">
        <h2>Pages</h2>
        <IconAction
          label="Add page"
          disabled={locked}
          onClick={() => {
            const p = { id: uid(), name: "Page " + (doc.pages.length + 1), background: "#282828" };
            api.write((d) => ({ ...d, pages: [...d.pages, p] }));
            api.setPage(p.id);
            rename(p.id);
          }}
        >
          <Plus size={14} />
        </IconAction>
      </div>
      <PageList doc={doc} active={page} change={api.write} activate={api.setPage} renaming={locked ? null : renaming} rename={rename} />
    </section>
  );
}

/** Fits the page, once the reader agrees where that draws thousands of layers. */
function fitPage(api: Api) {
  const { doc, page } = api.view();
  const count = doc.elements.filter((l) => l.page === page).length;
  if (count > hugePage && !window.confirm(`This page has ${count.toLocaleString()} layers. Fitting them all on screen draws every one, which is slow. Fit anyway?`)) return;
  api.fit();
}

function Tools({ tool, history, locked, api, extra }: { tool: Tool; history: { undo: boolean; redo: boolean }; locked: boolean; api: Api; extra?: ReactNode }) {
  const target = useContext(CanvasCommentTarget);
  const [picks, setPicks] = useState<Record<string, Tool>>({});
  // A key picks a tool too, and the slot should show it.
  useEffect(() => {
    const slot = toolSlots.find((s) => s.items.length > 1 && s.items.some((i) => i.tool === tool));
    if (slot) setPicks((p) => (p[slot.label] === tool ? p : { ...p, [slot.label]: tool }));
  }, [tool]);
  const off = (t: Tool) => (locked && t !== "select" && t !== "hand") || (t === "Ask" && !target);
  return (
    <Toolbar className="cs-toolbar" aria-label="Canvas tools">
      <ToggleGroup value={[tool]} onValueChange={(v) => v[0] && api.setTool(v[0] as Tool)} className="cs-tool-group">
        {toolSlots.map((slot) => {
          const { tool: t, label, key, Icon } = slot.items.find((i) => i.tool === (picks[slot.label] ?? tool)) ?? slot.items[0];
          const button = (
            <Tooltip key={slot.label}>
              <TooltipTrigger asChild>
                <Toggle value={t} aria-label={label} className="cs-tool" disabled={off(t)}>
                  <Icon size={16} />
                </Toggle>
              </TooltipTrigger>
              <TooltipContent>
                {label} {key && <Shortcut keys={key} />}
              </TooltipContent>
            </Tooltip>
          );
          if (slot.items.length === 1) return button;
          return (
            <span key={slot.label} className="cs-tool-slot" role="group" aria-label={slot.label}>
              {button}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className="cs-tool-more" aria-label={slot.label + " tools"} disabled={locked}>
                    <ChevronDown size={11} />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="bottom" sideOffset={8} collisionPadding={8} className="w-max min-w-0" aria-label={slot.label + " tools"}>
                  <DropdownMenuRadioGroup value={t}>
                    {slot.items.map((item) => (
                      <DropdownMenuRadioItem key={item.tool} value={item.tool} onSelect={() => api.setTool(item.tool)}
                        className="pl-7 pr-2 [&_[data-slot=dropdown-menu-radio-item-indicator]]:left-1.5 [&_[data-slot=dropdown-menu-radio-item-indicator]]:right-auto">
                        <item.Icon size={14} />
                        {item.label}
                        {item.key && <KbdGroup className="ml-auto"><Shortcut keys={item.key} /></KbdGroup>}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          );
        })}
      </ToggleGroup>
      {extra && <ToolbarGroup className="cs-tool-group">{extra}</ToolbarGroup>}
      <ToolbarSeparator className="cs-tool-sep" />
      <ToolbarGroup className="cs-tool-group">
        <ToolbarButton className="cs-tool" aria-label="Undo" disabled={!history.undo} onClick={() => api.undo()}>
          <Undo2 size={16} />
        </ToolbarButton>
        <ToolbarButton className="cs-tool" aria-label="Redo" disabled={!history.redo} onClick={() => api.redo()}>
          <Redo2 size={16} />
        </ToolbarButton>
        <ToolbarButton
          className="cs-tool"
          aria-label="Zoom to fit"
          onClick={() => fitPage(api)}
        >
          <Maximize size={16} />
        </ToolbarButton>
      </ToolbarGroup>
      <ZoomMenu />
    </Toolbar>
  );
}

const editTools: { tool: EditTool; label: string; hint?: ReactNode; Icon: LucideIcon }[] = [
  { tool: "move", label: "Move", hint: <Shortcut keys="V" />, Icon: MousePointer2 },
  { tool: "lasso", label: "Lasso", hint: <Shortcut keys="Q" />, Icon: LassoIcon },
  { tool: "paint", label: "Paint", hint: <Shortcut keys="B" />, Icon: PaintBucket },
  { tool: "bend", label: "Bend", hint: <>hold <Shortcut keys="⌘" /></>, Icon: Spline },
  { tool: "cut", label: "Cut", Icon: Scissors },
  { tool: "erase", label: "Erase", Icon: Eraser },
];

/** Point editing's own tools, under the main bar while a vector is open for editing, as Figma's edit bar. */
function VectorEditBar({ tool, api, locked }: { tool: Tool; api: Api; locked: boolean }) {
  const [state, store] = useVectorEdit();
  return (
    <Toolbar className="cs-toolbar cs-vector-bar" aria-label="Vector edit tools">
      <ToggleGroup
        value={tool === "Pen" ? [] : [state.tool]}
        onValueChange={(v) => {
          if (!v[0]) return;
          store.set({ tool: v[0] as EditTool });
          if (tool !== "select") api.setTool("select");
        }}
        className="cs-tool-group"
      >
        {editTools.map(({ tool: t, label, hint, Icon }) => (
          <Tooltip key={t}>
            <TooltipTrigger asChild>
              <Toggle value={t} aria-label={label} className="cs-tool cs-tool-labelled" disabled={locked}>
                <Icon size={15} />
                <span>{label}</span>
              </Toggle>
            </TooltipTrigger>
            <TooltipContent>
              {label} {hint}
            </TooltipContent>
          </Tooltip>
        ))}
      </ToggleGroup>
      <ToolbarSeparator className="cs-tool-sep" />
      <Tooltip>
        <TooltipTrigger asChild>
          <ToolbarButton className="cs-tool" aria-label="Done" onClick={() => api.edit(null)}>
            <X size={16} />
          </ToolbarButton>
        </TooltipTrigger>
        <TooltipContent>
          Done <Shortcut keys="⏎" />
        </TooltipContent>
      </Tooltip>
    </Toolbar>
  );
}

function Zoom() {
  return usePart(canvasEditor, "zoom", {}, { className: "cs-zoom" }, "span");
}

/** The zoom percentage, and the menu it opens. */
function ZoomMenu() {
  const { api, selected } = useEditor();
  // A pick moves the view and hands the keys to the board; a menu only closed gives them back to its button.
  const picked = useRef(false);
  const item = (label: string, keys: string, run: () => void, disabled = false) => (
    <DropdownMenuItem disabled={disabled} onSelect={() => {
      picked.current = true;
      run();
    }}>
      {label}
      {keys && <KbdGroup className="ml-auto"><Shortcut keys={keys} /></KbdGroup>}
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="cs-zoom-menu" aria-label="Zoom options">
          <Zoom />
          <ChevronDown size={11} aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="bottom"
        align="end"
        sideOffset={8}
        collisionPadding={8}
        className="w-52"
        aria-label="Zoom"
        // React bubbles these to the editor's root, where Escape clears the selection.
        onKeyDown={(e) => e.stopPropagation()}
        onCloseAutoFocus={(e) => {
          if (!picked.current) return;
          picked.current = false;
          e.preventDefault();
          api.focusBoard();
        }}
      >
        {item("Zoom in", "+", () => api.viewport.zoomBy(1.25))}
        {item("Zoom out", "-", () => api.viewport.zoomBy(0.8))}
        <DropdownMenuSeparator />
        {item("Zoom to fit", "", () => fitPage(api))}
        {item("Zoom to 50%", "", () => api.viewport.zoomTo(0.5))}
        {item("Zoom to 100%", "0", () => api.viewport.zoomTo(1))}
        {item("Zoom to 200%", "", () => api.viewport.zoomTo(2))}
        {item("Zoom to selection", "⇧2", api.zoomToSelection, !selected.length)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Board({ file }: { file: CanvasFile }) {
  const { doc, page, tool, selected, editing, api, locked, lock, building } = useEditor();
  // Memoized so a selection or tool change leaves every layer's props, and its memo, alone.
  const children = useMemo(() => childrenOf(doc, page), [doc, page]);
  const roots = useMemo(() => (children.get(null) ?? []).map(layer => ({
    layer, bounds: paintBounds(layer, children, doc.tokens),
  })), [children, doc.tokens]);
  // Over the whole page, so a layer culled and drawn again comes back to the place it had.
  const steady = useSteadyOrder(children.get(null) ?? noLayers, doc, null, true);
  const board = useRef<HTMLDivElement>(null);
  useEffect(() => keepBoardFocus(board.current!), []);
  const view = useDrawnArea(api, board);
  const area = view?.area;
  const raster = useRef<HTMLDivElement>(null);
  const layers = useRef<HTMLDivElement>(null);
  useCrispLayers(api, raster, layers);
  // Only the top-level layers near the screen are drawn, as Paper draws its canvas; a layer
  // being worked on stays, so its overlays and drags always have an element to measure.
  // The walk over the page runs when the view moves or the document changes; a selection only
  // adds its own layers to what is already in view.
  const inView = useMemo(() => new Set(area
    ? roots.filter(({ bounds }) => intersects(bounds, area)).map(({ layer }) => layer.id)
    : []), [roots, area]);
  const reactRoots = useMemo(() => new Set(doc.elements
    .filter((l) => l.kind === "React" && l.page === page)
    .map((l) => ancestorsOf(doc, l.id).at(-1) ?? l.id)), [doc, page]);
  const frames = useReactFrames(api, board, doc, roots, canvasKey(file));
  const [warm, setWarm] = useState<string[]>([]);
  const nextWarm = useMemo(() => {
    // A root whose components all wait, or don't compile, has no frame to lose, so it takes no spare place.
    const framed = frames.statuses.ids().filter((id) => compiledLayer(byId(doc).get(id) ?? {}).ok);
    const running = new Set(framed.map((id) => ancestorsOf(doc, id).at(-1) ?? id));
    return warmRoots(warm, reactRoots, inView, (id, limit) => (running.has(id) ? countLayers(children, id, limit) : Infinity));
  }, [warm, reactRoots, inView, children, doc, frames.statuses]);
  if (nextWarm !== warm) setWarm(nextWarm);
  const drawingIn = useSyncExternalStore(api.drawingIn.subscribe, api.drawingIn.get);
  const target = useSyncExternalStore(api.agent.subscribeTarget, api.agent.getTarget);
  const kept = useMemo(() => {
    const ids = editing ? [...selected, editing] : selected;
    const keep = new Set(ids.map(id => ancestorsOf(doc, id).at(-1) ?? id));
    for (const id of nextWarm) keep.add(id);
    if (drawingIn) keep.add(drawingIn);
    return keep;
  }, [doc, selected, editing, nextWarm, drawingIn]);
  const active = useMemo(() => {
    const live = new Set(kept);
    for (const id of lock?.roots ?? []) live.add(id);
    for (const id of building) live.add(ancestorsOf(doc, id).at(-1) ?? id);
    if (target) live.add(ancestorsOf(doc, target).at(-1) ?? target);
    return live;
  }, [doc, kept, lock, building, target]);
  const drawn = useMemo(() => (children.get(null) ?? []).filter(l => inView.has(l.id) || kept.has(l.id)), [children, inView, kept]);
  const { previews, reveal } = useFramePreviews(api, board, roots, drawn, children, doc.tokens, active, view);
  const placed = useMemo(() => {
    const ids = new Set(drawn.map((l) => l.id));
    return steady.places ? steady.layers.filter((l) => ids.has(l.id)) : drawn;
  }, [drawn, steady]);
  const capture = useCallback<Snapshot>((board, view, page, rect, pin) => {
    const left = (rect.x - view.x) / view.zoom, top = (rect.y - view.y) / view.zoom;
    const area = { left, top, right: left + Math.ceil(rect.width) / view.zoom, bottom: top + Math.ceil(rect.height) / view.zoom };
    const layers = roots.filter(({ bounds }) => intersects(bounds, area)).map(({ layer }) => layer);
    return captureBoard(layers, (missing) => missing.map(layer =>
      <LayerNode key={layer.id} layer={layer} doc={doc} childMap={children} editing={null} />,
    ), board, view, page, rect, pin);
  }, [roots, children, doc]);
  const currentPage = doc.pages.find((p) => p.id === page);
  const background = currentPage && `color-mix(in srgb, ${resolve(currentPage.background, doc.tokens)} ${percent(resolve(currentPage.opacity ?? "100%", doc.tokens))}, transparent)`;
  const leaveAsk = useCallback(() => api.setTool("select"), [api]);
  // Where only some of several are held the handles stay, and a press on one says why nothing resizes.
  const resizable = !editing && selected.some((id) => !isLocked(doc, id) && !(lock && holdsLayer(lock, doc, id)));
  function hit(x: number, y: number) {
    const root = board.current;
    if (!root) return null;
    const origin = root.getBoundingClientRect();
    const at = () => document.elementsFromPoint(origin.left + x, origin.top + y)
      .find(node => node.hasAttribute("data-layer") && root.contains(node));
    let el = at();
    if (el?.hasAttribute("data-preview")) {
      reveal(el.getAttribute("data-layer")!);
      el = at();
    }
    const layer = el && byId(doc).get(el.getAttribute("data-layer")!);
    if (!el || !layer) return null;
    const box = el.getBoundingClientRect();
    return { target: { kind: "element" as const, selector: layer.id, tag: layer.kind, text: layer.name },
      rect: { x: box.left - origin.left, y: box.top - origin.top, width: box.width, height: box.height } };
  }
  const controlledVideo = tool === "select" && soleLayer(doc, selected)?.kind === "Video" ? selected[0] : null;
  useRelayout(api, drawn, doc, editing, controlledVideo);
  return usePart(
    canvasEditor,
    "board",
    {},
    {
      ref: board,
      className: "cs-board",
      style: { background },
      children: (
        <>
          <World>
            <ControlledVideo.Provider value={controlledVideo}>
            <FrameStatuses.Provider value={frames.statuses}>
            <ReactRuns.Provider value={frames.runs}>
              {/* A layer of their own, so a change to the overlays above never repaints every layer.
                  `cs-raster` takes that layer over after a zoom; see useCrispLayers. */}
              <div ref={raster} className="cs-raster">
                <div ref={layers} className="cs-layers">
                {placed.map((layer) => (
                  <LayerNode key={layer.id} layer={layer} doc={doc} childMap={children} editing={editing} preview={previews.get(layer.id)} api={api} {...steady.places?.get(layer.id)} />
                ))}
                </div>
              </div>
            </ReactRuns.Provider>
            </FrameStatuses.Provider>
            </ControlledVideo.Provider>
          </World>
          <OverlayLayer>
            {drawn.map((l) => l.kind === "Frame" && !l.group && l.style.visibility !== "hidden" && <FrameName key={l.id} id={l.id} name={l.name} />)}
            {/* Overlays measure layers after the layers' own live styles apply, which holds while
                they bind later; remounting them when the layer set changes keeps that order. */}
            <Overlays key={doc.elements.length + page} selected={selected} handles={resizable} />
            <Draft />
          </OverlayLayer>
          <Lasso />
          <VectorTools board={board} doc={doc} page={page} tool={tool} selected={selected} editing={editing} locked={locked} api={api} />
          {currentPage && <>
            <CanvasMarkup capture={capture} key={page} page={currentPage} change={api.write} camera={api.camera} reference={false} readOnly={locked || !!lock?.pages.has(page)} />
            <CanvasAsk locked={locked} capture={capture} board={board} primary active={tool === "Ask" && !locked} setTool={leaveAsk}
              file={file} page={currentPage} camera={api.camera} hit={hit} />
          </>}
        </>
      ),
    },
    "div",
  );
}

/** The layers in one subtree, or some number past `limit` once there are more than that. */
function countLayers(children: Map<string | null, Layer[]>, id: string, limit: number) {
  const ids = [id];
  for (let i = 0; i < ids.length && ids.length <= limit; i++) for (const child of children.get(ids[i]) ?? []) ids.push(child.id);
  return ids.length;
}

/** The React frame holding focus though the reader never entered it, if one does. */
function strayFrame() {
  const at = document.activeElement;
  return at instanceof HTMLIFrameElement && at.closest(".cs-board") && at.dataset.live !== "true" ? at : null;
}

/** What the board's React frames share: the turns they run in and what each last reported. */
function useReactFrames(api: Api, board: RefObject<HTMLDivElement | null>, doc: Document, roots: { layer: Layer; bounds?: Bounds }[], canvas: string) {
  const [statuses] = useState(createFrameStatuses);
  const slots = frameSlots;
  useEffect(() => {
    const off = api.camera.subscribe(() => slots.hold(200));
    const resize = new ResizeObserver(slots.check);
    if (board.current) resize.observe(board.current);
    return () => {
      off();
      resize.disconnect();
    };
  }, [api, board, slots]);
  // Chromium lets a component focus itself once the page has had a click, inert frame or not, so an
  // agent's new code could take the keyboard mid-sentence. It goes back unless the reader entered.
  useEffect(() => {
    let last: HTMLElement | null = null;
    const remember = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement && !(e.target instanceof HTMLIFrameElement)) last = e.target;
    };
    const giveBack = () => {
      const frame = strayFrame();
      if (!frame || !board.current?.contains(frame)) return;
      frame.blur();
      // The window's own focus too: without it the field looks focused and the keys go to the frame.
      window.focus();
      if (last?.isConnected) last.focus({ preventScroll: true });
    };
    // Once the browser is done moving focus, or its own move lands last.
    const taken = () => void setTimeout(giveBack);
    document.addEventListener("focusin", remember);
    window.addEventListener("blur", taken);
    return () => {
      document.removeEventListener("focusin", remember);
      window.removeEventListener("blur", taken);
    };
  }, [board]);
  // An edit can bring a waiting layer into view with the camera still.
  useEffect(slots.check, [slots, doc]);
  const page = useRef({ doc, roots });
  useLayoutEffect(() => {
    page.current = { doc, roots };
  }, [doc, roots]);
  // A root with no known bounds, such as one that hugs its content, is never culled.
  const stays = useCallback((id: string) => {
    const root = ancestorsOf(page.current.doc, id).at(-1) ?? id;
    return !page.current.roots.find(({ layer }) => layer.id === root)?.bounds;
  }, []);
  const paused = !!usePausedRun(canvas);
  const runs = useMemo(() => ({ slots, canvas, paused, stays }), [slots, canvas, paused, stays]);
  return { statuses, runs };
}

/**
 * Redraws the layers at the zoom the camera settled on. Their compositing layer (`will-change:
 * transform`) keeps the bitmap it was first drawn at, so a zoom stretched it and vectors went soft;
 * a new compositing layer is drawn at the current scale. The hint moves between `.cs-layers` and
 * the `.cs-raster` round it in one style change, so the new layer is drawn once. Dropping the hint
 * for a frame and putting it back drew the page twice: once into the world's layer, once into its own.
 */
function useCrispLayers(api: Api, raster: RefObject<HTMLDivElement | null>, layers: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    let drawnAt = api.camera.get().zoom,
      drawnDpr = devicePixelRatio,
      outer = false,
      timer: ReturnType<typeof setTimeout> | undefined;
    // The layers are painted at the zoom they were last drawn at, so that, not the zoom on screen,
    // is how small a device pixel is for the frames drawn unclipped (see `clipNeed`). It changes
    // in the same style change that redraws the layers, so it costs no redraw of its own.
    const need = (el: HTMLElement) => {
      const value = clipNeed(drawnAt * drawnDpr);
      if (value) el.dataset.clipNeed = value;
      else delete el.dataset.clipNeed;
    };
    if (layers.current) need(layers.current);
    const off = api.camera.subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const zoom = api.camera.get().zoom;
        const wrap = raster.current,
          inner = layers.current;
        // A bitmap drawn larger stays sharp shrunk, so zooming out costs no redraw until it is
        // so far out that the oversized bitmap is the waste. A move to a display of another
        // density redraws it anyway.
        if (!wrap || !inner) return;
        if (devicePixelRatio !== drawnDpr) {
          drawnDpr = devicePixelRatio;
          need(inner);
        }
        if (zoom <= drawnAt && zoom >= drawnAt / 4) return;
        drawnAt = zoom;
        outer = !outer;
        wrap.style.willChange = outer ? "transform" : "";
        inner.style.willChange = outer ? "auto" : "";
        need(inner);
      }, 150);
    });
    return () => {
      off();
      clearTimeout(timer);
      if (raster.current) raster.current.style.willChange = "";
      if (layers.current) layers.current.style.willChange = "";
    };
  }, [api, raster, layers]);
}

/**
 * The part of the page worth drawing: the screen and half a screen past each edge. It moves only when
 * the screen leaves it, so a pan re-renders the board once in a while rather than every frame, and
 * mid-gesture it only grows: what went off screen is unmounted once the camera is still.
 */
function useDrawnArea(api: Api, board: RefObject<HTMLDivElement | null>) {
  type View = { area: DrawnArea; zoom: number; dpr: number; zoomingOut: boolean };
  const [view, setView] = useState<View | null>(null);
  useEffect(() => {
    let queued = false,
      zoom = api.viewport.get().zoom,
      still: ReturnType<typeof setTimeout> | undefined,
      current: View | null = null;
    // Worked out here rather than in a state updater, so a camera step that keeps the area
    // schedules no render at all.
    const check = (settled: boolean, transition = true) => {
      queued = false;
      const v = api.viewport.visible();
      const w = v.right - v.left,
        h = v.bottom - v.top;
      if (!(w > 0 && h > 0)) return;
      const before = zoom;
      zoom = api.viewport.get().zoom;
      const dpr = window.devicePixelRatio || 1;
      const area = nextArea(current?.area ?? null, v, { zoomed: before !== zoom, settled });
      if (area === current?.area && (!settled || (current.zoom === zoom && current.dpr === dpr && !current.zoomingOut))) return;
      const next = { area, zoom, dpr, zoomingOut: !settled && zoom < before };
      current = next;
      if (transition) startTransition(() => setView(next));
      else setView(next);
    };
    // A microtask rather than a frame: a hidden pane runs no frames, and checks pan in one. A
    // transition, so React draws a zoom-out's thousands of new layers over several frames rather
    // than holding one for all of them; the board shows what it had meanwhile.
    const later = () => {
      if (!queued) queueMicrotask(() => check(false));
      queued = true;
      clearTimeout(still);
      still = setTimeout(() => check(true), 200);
    };
    const off = api.camera.subscribe(later);
    window.addEventListener("resize", later);
    const resize = new ResizeObserver(later);
    if (board.current) resize.observe(board.current);
    check(true, false);
    return () => {
      off();
      resize.disconnect();
      window.removeEventListener("resize", later);
      clearTimeout(still);
    };
  }, [api, board]);
  return view;
}

function Overlays({ selected, handles: withHandles }: { selected: string[]; handles: boolean }) {
  return (
    <>
      <Hover />
      {selected.length > 1 && selected.map((id) => <Outline key={id} id={id} />)}
      <Selection>{withHandles && handles.map((h) => <Handle key={h} h={h} />)}</Selection>
      <AgentSelection />
      <AgentCursor />
      {Array.from({ length: guideSlots }, (_, i) => (
        <Guide key={i} i={i} />
      ))}
    </>
  );
}

function World({ children }: { children: ReactNode }) {
  return usePart(canvasEditor, "world", {}, { className: "cs-world", children }, "div");
}

function OverlayLayer({ children }: { children: ReactNode }) {
  return usePart(canvasEditor, "overlays", {}, { className: "cs-overlays", children }, "div");
}

function Draft() {
  return usePart(canvasEditor, "draft", {}, { className: "cs-draft", children: <DraftPath /> }, "svg");
}

function DraftPath() {
  return usePart(canvasEditor, "draftPath", {}, {}, "path");
}

function Lasso() {
  return usePart(canvasEditor, "lasso", {}, { className: "cs-lasso" }, "div");
}

function Hover() {
  return usePart(canvasEditor, "hover", {}, { className: "cs-outline cs-hover" }, "div");
}

function Outline({ id }: { id: string }) {
  return usePart(canvasEditor, "outline", { value: id }, { className: "cs-outline" }, "div");
}

function AgentSelection() {
  return usePart(canvasEditor, "agentSelection", {}, { className: "cs-agent-selection" }, "div");
}

/** The agent's pointer: an arrow and its name, kept the same size at any zoom. */
function AgentCursor() {
  return usePart(
    canvasEditor,
    "agentCursor",
    {},
    {
      className: "cs-agent-cursor",
      children: (
        <svg width="18" height="20" viewBox="0 0 18 20" aria-hidden>
          <path d="M1.5 1.5 16 10.2l-6.4 1.4-3.3 6.4z" fill="var(--agent)" stroke="white" strokeWidth="1.5" strokeLinejoin="round" />
        </svg>
      ),
    },
    "div",
  );
}

function FrameName({ id, name }: { id: string; name: string }) {
  return usePart(canvasEditor, "frameName", { value: id }, { className: "cs-frame-name", children: <span>{name}</span> }, "div");
}

function Selection({ children }: { children: ReactNode }) {
  return usePart(canvasEditor, "selection", {}, { className: "cs-selection", children }, "div");
}

function Guide({ i }: { i: number }) {
  return usePart(canvasEditor, "guide", { value: String(i) }, { className: "cs-guide" }, "div");
}

function Handle({ h }: { h: string }) {
  return usePart(canvasEditor, "handle", { value: h }, { className: "cs-handle" }, "button");
}

/** One layer and its subtree as the board draws it; with no `api` it is a still, as a capture or a thumbnail wants. */
export const LayerNode = memo(function LayerNode({
  layer,
  doc,
  childMap,
  preview,
  editing,
  api,
  level,
  order,
}: {
  layer: Layer;
  doc: Document;
  childMap: Map<string | null, Layer[]>;
  preview?: HTMLImageElement;
  editing: string | null;
  api?: Api;
  /** Its place in the stack and in auto layout, where its element sits elsewhere; see `steadyOrder`. */
  level?: number;
  order?: number;
}) {
  const flow = inFlow(doc, layer);
  const slack = useMemo(() => idleClipSlack(layer, childMap, doc.tokens, flow), [layer, childMap, doc.tokens, flow]);
  const idleClip = slack > 0;
  // Edited text keeps the old paint, so its selection and caret look as they always have.
  const editingText = editing === layer.id && layer.kind === "Text";
  const style = useMemo((): CSSProperties => {
    const base = boardLayerStyle(layer, doc.tokens, flow, editingText);
    // Drags write --resize-* and translate; the committed box is only the fallback.
    return {
      ...base,
      ...(idleClip && { overflow: "visible" }),
      ...(preview && { background: "none", overflow: "hidden" }),
      left: flow ? undefined : `var(--resize-x, ${layer.x}px)`,
      top: flow ? undefined : `var(--resize-y, ${layer.y}px)`,
      width: sized(layer, "width") ? `var(--resize-width, ${layer.style.width})` : base.width,
      height: sized(layer, "height") ? `var(--resize-height, ${layer.style.height})` : base.height,
      ...(level !== undefined && { zIndex: level }),
      ...(flow && order !== undefined && { order }),
    };
  }, [layer, doc.tokens, flow, idleClip, editingText, level, order, preview]);
  const steady = useSteadyOrder(childMap.get(layer.id) ?? noLayers, doc, layer, !!api);
  const children = useMemo(
    () => preview ? (
      <img alt="" draggable={false} src={preview.src} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }} />
    ) : (
      <>
        {layer.kind === "Text" && <TextBody layer={layer} editing={editing === layer.id} api={api} />}
        {layer.kind === "Vector" && layer.path && <VectorShape layer={layer} tokens={doc.tokens} className="cs-vector" />}
        {layer.kind === "React" && (api
          ? <ReactBody layer={layer} live={editing === layer.id} api={api} />
          : <ReactStandIn name={layer.name} />)}
        {layer.kind === "Video" && (api
          ? <VideoBody key={layer.video} layer={layer} />
          : layer.poster && <img className="cs-video" src={layer.poster} alt="" />)}
        {steady.layers.map((child) => (
          <MemoLayerNode key={child.id} layer={child} doc={doc} childMap={childMap} editing={editing} api={api} {...steady.places?.get(child.id)} />
        ))}
      </>
    ),
    [layer, doc, childMap, editing, api, steady, preview],
  );
  const sizesItself = !sized(layer, "width") || !sized(layer, "height");
  const attach = useCallback((el: HTMLDivElement | null) => (el ? api?.attach(el, layer.id, sizesItself) : undefined), [api, layer.id, sizesItself]);
  return (
    <div ref={attach} className="cs-layer" style={style} tabIndex={-1} data-layer={layer.id} data-preview={preview ? "" : undefined} data-kind={layer.kind} data-locked={layer.locked ? "" : undefined} data-idle-clip={slackAttribute(slack)} data-place={order}>
      {children}
    </div>
  );
}, drawsAlike);
// Nested layers go through the memo by this name: inside the function above, `LayerNode` names the
// function itself, so every nested layer drew again whenever its root did.
const MemoLayerNode = LayerNode;

/** A video layer: its poster until played, and its controls while it is the one selected. */
function VideoBody({ layer }: { layer: Layer }) {
  const controls = useContext(ControlledVideo) === layer.id;
  const [failed, setFailed] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (!controls) player.current?.pause();
  }, [controls]);
  useEffect(() => {
    const el = player.current;
    if (!el || !controls) return;
    // A press on the control bar works it rather than dragging the layer. Native, so it stops
    // before the layer's own listeners. The bar is measured in the video's own units, so the
    // press is taken back through the board's zoom, rotations and flips.
    const press = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const world = el.closest(".cs-world");
      const zoom = (world && new DOMMatrix(getComputedStyle(world).transform).a) || 1;
      const offset = layerOrientation(el).inverse().transformPoint({
        x: e.clientX - (r.left + r.width / 2),
        y: e.clientY - (r.top + r.height / 2),
      });
      const y = offset.y / zoom + el.offsetHeight / 2;
      if (y >= el.offsetHeight - Math.min(el.offsetHeight, 48)) e.stopPropagation();
    };
    el.addEventListener("pointerdown", press);
    return () => el.removeEventListener("pointerdown", press);
  }, [controls]);
  if (failed) return <span className="cs-placeholder" role="status">This video format can’t be played here.</span>;
  return (
    <video
      ref={player}
      className="cs-video"
      src={layer.video}
      poster={layer.poster}
      aria-label={layer.name}
      preload={layer.poster ? "metadata" : "auto"}
      playsInline
      controls={controls}
      onError={() => setFailed(true)}
    />
  );
}

/**
 * A text layer's content, its styled runs drawn as spans. Edited in place, each keystroke moves
 * the runs with the text through `editText`, the way the Typography box does, so a styled word
 * stays styled when the reader types around or inside it. The edit lands once, on blur.
 */
function TextBody({ layer, editing, api }: { layer: Layer; editing: boolean; api?: Api }) {
  const ref = useRef<HTMLSpanElement>(null);
  // The layer as typed so far; the DOM is the browser's while editing, so React stays out of it.
  const typed = useRef<Layer | null>(null);
  const asked = useRef(false);
  // Before paint both ways: it goes in the commit that draws the text where the edit put it.
  useLayoutEffect(() => {
    if (editing) return api?.holdStart(ref.current!.parentElement!, layer);
  }, [editing, api, layer]);
  useEffect(() => {
    const el = ref.current;
    if (!editing || !el) return;
    typed.current = layer;
    // Code that blurs the text reads the document next, so it saves at once; see onBlur.
    asked.current = false;
    el.blur = () => {
      asked.current = true;
      HTMLElement.prototype.blur.call(el);
    };
    let before: { start: number; end: number } | undefined;
    let composing = false;
    // React's onBeforeInput is a polyfill that skips deletions, so the native event is read.
    const remember = () => {
      if (!composing) before = selectionIn(el);
    };
    const apply = (e?: InputEvent) => {
      const prev = (typed.current ?? layer).text;
      const text = withoutFiller(plainText(el), prev, before, e);
      const caret = Math.min(selectionIn(el)?.end ?? text.length, text.length);
      typed.current = editText(typed.current ?? layer, text, caret, before);
    };
    // An input method rewrites its own unfinished text many times; counted step by step, each
    // rewrite would read as a separate edit and drag the runs. It lands once, as the word it made.
    const input = (e: Event) => {
      if (!composing && !(e as InputEvent).isComposing) apply(e as InputEvent);
    };
    const start = () => {
      before = selectionIn(el);
      composing = true;
    };
    const end = () => {
      composing = false;
      apply();
    };
    el.addEventListener("beforeinput", remember);
    el.addEventListener("input", input);
    el.addEventListener("compositionstart", start);
    el.addEventListener("compositionend", end);
    // Scrolled into view, the text would move its clipped frame's children under the overlays.
    el.focus({ preventScroll: true });
    getSelection()?.selectAllChildren(el);
    return () => {
      el.removeEventListener("beforeinput", remember);
      el.removeEventListener("input", input);
      el.removeEventListener("compositionstart", start);
      el.removeEventListener("compositionend", end);
    };
    // The layer is read once, when editing starts; later renders of it must not reset the draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);
  const finish = () => {
    const next = typed.current;
    typed.current = null;
    if (next && api && (next.text !== layer.text || next.runs !== layer.runs))
      api.write((d) => update(d, layer.id, (l) => ({ ...l, text: next.text, runs: next.runs })), layer.id + ":text");
    api?.leave(layer.id);
  };
  return (
    <span
      // A fresh element when editing ends, so the spans React draws never meet the browser's edits.
      key={editing ? "editing" : "shown"}
      ref={ref}
      className="cs-text"
      contentEditable={editing ? "plaintext-only" : undefined}
      suppressContentEditableWarning
      onBlur={(e) => {
        const el = e.currentTarget;
        if (asked.current || e.relatedTarget || !document.querySelector(".cs-board iframe[inert]")) return finish();
        // A component nobody entered may have grabbed focus. The board hands it back, so the edit
        // goes on; which it was shows only once the browser is done moving focus.
        setTimeout(() => {
          if (!strayFrame() && !(document.activeElement === el && document.hasFocus())) finish();
        });
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) e.currentTarget.blur();
      }}
    >
      {layer.runs?.length ? segments(layer).map((s) => <span key={s.start} style={spanStyle(s.style)}>{s.text}</span>) : layer.text}
      {/* Wrapped text hides a trailing newline; a filler shows the empty line it makes. */}
      {layer.text.endsWith("\n") && <br />}
    </span>
  );
}

function LayerList() {
  const { api } = useEditor();
  return usePart(
    canvasEditor,
    "tree",
    {},
    {
      className: "cs-section cs-tree",
      children: (state) => {
        // Read first only so a new document is told apart cheaply; see `derive` in primitive.ts.
        void state.rev;
        const { rows, doc, selected, renaming, query } = state;
        return (
          <>
            <div className="cs-section-head">
              <h2>Layers</h2>
              <span className="cs-actions">
                <IconAction label="Search layers" pressed={query !== null} onClick={() => api.search(query === null ? "" : null)}>
                  <Search size={14} />
                </IconAction>
                <IconAction label="Collapse all" onClick={api.collapseAll} disabled={!rows.some((r) => r.open)}>
                  <ChevronsDownUp size={14} />
                </IconAction>
              </span>
            </div>
            {query !== null && (
              <input
                className="ce-search cs-tree-search"
                aria-label="Search layers"
                placeholder="Search by name"
                autoFocus
                value={query}
                onChange={(e) => api.search(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Escape" || composing(e.nativeEvent)) return;
                  // The app closes panels on Escape too.
                  e.preventDefault();
                  e.stopPropagation();
                  api.search(null);
                }}
              />
            )}
            {!!query?.trim() && !rows.length && <p className="cs-none" role="status">No layer has that in its name.</p>}
            <Rows rows={rows} doc={doc} selected={selected} renaming={renaming} searching={!!query?.trim()} />
          </>
        );
      },
    },
    "div",
  );
}

const rowHeight = 26;
const rowsPast = 12;

/**
 * The layer rows in view and a few past each edge, with spacers standing in for the rest, as
 * Paper does: a page of ten thousand layers drew ten thousand rows on every selection.
 */
function Rows({ rows, doc, selected, renaming, searching }: { rows: ShownRow[]; doc: Document; selected: string[]; renaming: string | null; searching: boolean }) {
  const list = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: 0, end: 60 });
  const measure = useCallback(() => {
    const el = list.current,
      scroller = el?.closest<HTMLElement>(".cs-scroll");
    if (!el || !scroller) return;
    const above = scroller.getBoundingClientRect().top - el.getBoundingClientRect().top;
    const first = Math.max(0, Math.floor(above / rowHeight));
    const start = Math.max(0, first - rowsPast),
      end = first + Math.ceil(scroller.clientHeight / rowHeight) + rowsPast;
    setRange((r) => (r.start === start && r.end === end ? r : { start, end }));
  }, []);
  useLayoutEffect(() => {
    const scroller = list.current?.closest<HTMLElement>(".cs-scroll");
    if (!scroller) return;
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(scroller);
    scroller.addEventListener("scroll", measure, { passive: true });
    return () => {
      resize.disconnect();
      scroller.removeEventListener("scroll", measure);
    };
  }, [measure]);
  const bring = (key: string | null) => {
    const el = list.current,
      scroller = el?.closest<HTMLElement>(".cs-scroll");
    const index = key ? rows.findIndex((r) => r.key === key) : -1;
    if (!el || !scroller || index < 0) return;
    const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop + index * rowHeight;
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (top + rowHeight > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = top + rowHeight - scroller.clientHeight;
  };
  // A layer picked on the board brings its row into view, so the list follows the selection. So does
  // one found by a search that then closes, and one whose name is about to be typed.
  useEffect(() => {
    bring(selected.length === 1 ? selected[0] : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, searching]);
  useEffect(() => {
    bring(renaming);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renaming]);
  const layers = byId(doc);
  const end = Math.min(rows.length, range.end);
  const gap = (count: number, key: string) => count > 0 && <div key={key} aria-hidden style={{ height: count * rowHeight, flexShrink: 0 }} />;
  // A name being typed keeps its row while it is scrolled away: dropped, the field would take the typing with it.
  const typed = renaming ? rows.findIndex((r) => r.key === renaming) : -1;
  const above = typed >= 0 && typed < range.start,
    below = typed >= end;
  const drawn = [...(above ? [rows[typed]] : []), ...rows.slice(range.start, end), ...(below ? [rows[typed]] : [])];
  return (
    <div ref={list} className="cs-rows">
      {gap(above ? typed : range.start, "before")}
      {/* One flat list, or the field would be drawn anew as its row leaves the others. */}
      {drawn.flatMap((r) => {
        const layer = layers.get(r.key);
        const row = layer ? <Row key={r.key} layer={layer} row={r} renaming={renaming === r.key} held={!!layer.parent && isLocked(doc, layer.parent)} /> : null;
        if (r.key !== renaming || !(above || below)) return row;
        return above ? [row, gap(range.start - typed - 1, "above")] : [gap(typed - end, "below"), row];
      })}
      {gap(rows.length - (below ? typed + 1 : end), "after")}
    </div>
  );
}

/** `held` says a frame round the layer is locked, which locks the layer with it. */
function Row({ layer, row, held, renaming }: { layer: Layer; row: ShownRow; held: boolean; renaming: boolean }) {
  const { api, doc, locked: frozen, lock } = useEditor();
  const locked = frozen || (!!lock && holdsLayer(lock, doc, layer.id));
  const Icon = layer.kind === "Frame" ? flowGlyph[flowOf(layer.style)] : glyph[layer.kind];
  return usePart(
    canvasEditor,
    "row",
    { value: layer.id },
    {
      className: row.around ? "cs-row cs-around" : "cs-row",
      style: { paddingLeft: 2 + row.depth * 14 },
      "aria-expanded": row.parent ? row.open : undefined,
      children: (
        <>
          {row.parent ? (
            // Out of the tab order: ← and → on the row do the same from the keyboard.
            <button type="button" className="cs-fold" data-fold tabIndex={-1} aria-label={row.open ? "Collapse" : "Expand"}
              onClick={(e) => api.fold(layer.id, !row.open, e.altKey)}>
              <ChevronRight size={12} aria-hidden />
            </button>
          ) : (
            <span className="cs-fold" aria-hidden />
          )}
          <Icon width={13} height={13} aria-hidden />
          {renaming ? <RowName layer={layer} api={api} /> : <span data-name>{layer.name}</span>}
          <span className="cs-row-end">
            {layer.style.visibility === "hidden" && <EyeOff size={13} aria-label="Hidden" />}
            {held ? (
              <Lock size={12} className="cs-held" aria-label="Locked with its frame" />
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button type="button" className="cs-lock" data-lock data-on={layer.locked ? "" : undefined} tabIndex={-1}
                    aria-label={`${layer.locked ? "Unlock" : "Lock"} ${layer.name}`} disabled={locked} onClick={() => api.toggleLocked([layer.id])}>
                    {layer.locked ? <Lock size={12} aria-hidden /> : <LockOpen size={12} aria-hidden />}
                  </button>
                </TooltipTrigger>
                <TooltipContent>{layer.locked ? "Unlock" : "Lock"} <Shortcut keys="⇧⌘L" /></TooltipContent>
              </Tooltip>
            )}
          </span>
        </>
      ),
    },
    "div",
  );
}

/** The key is an input method's: Safari sends the one that ends a word as 229, no longer composing (WebKit bug 165004). */
const composing = (event: KeyboardEvent) => event.isComposing || event.keyCode === 229;

/** A row's name as a field. Enter or a press elsewhere keeps what was typed; Escape doesn't. */
function RowName({ layer, api }: { layer: Layer; api: Api }) {
  const field = useRef<HTMLInputElement>(null);
  // As the field shows it, which drops line breaks the name may hold.
  const opened = useRef("");
  // A field that goes with the list, such as on a switch to Theme, sends no blur everywhere. Still on
  // the page, it is development unmounting it once for show.
  useEffect(() => {
    const el = field.current,
      naming = api.naming();
    return () => {
      if (!el?.isConnected && api.naming() === naming) api.endRename(layer.id, true);
    };
  }, [api, layer.id]);
  return (
    <input
      ref={field}
      className="cs-row-name"
      aria-label="Layer name"
      autoFocus
      defaultValue={layer.name}
      onFocus={(e) => {
        opened.current ||= e.currentTarget.value;
        e.currentTarget.select();
      }}
      onInput={(e) => api.typeName(e.currentTarget.value === opened.current ? null : e.currentTarget.value)}
      onBlur={() => api.endRename(layer.id, true)}
      onKeyDown={(e) => {
        // Every key is the field's: the app's own shortcuts listen on the document.
        e.stopPropagation();
        // Enter also ends a word being composed, and that one is the input method's.
        if (composing(e.nativeEvent) || (e.key !== "Enter" && e.key !== "Escape")) return;
        e.preventDefault();
        api.endRename(layer.id, e.key === "Enter", true);
      }}
    />
  );
}

/** Reads the board's rendered size after it commits, for layers whose CSS hugs or fills. */
function useRendered(api: Api, id: string, doc: Document) {
  const [size, setSize] = useState<{ w: number; h: number }>();
  useLayoutEffect(() => {
    const read = () => {
      const s = api.size(id);
      setSize((was) => (was?.w === s?.w && was?.h === s?.h ? was : s && { w: s.w, h: s.h }));
    };
    read();
    // A React layer's size arrives from its frame, well after the edit that asked for it.
    return api.onLayout(read);
  }, [api, id, doc]);
  return size;
}

function Inspector({ doc, page, selected, editing, api, actions }: { doc: Document; page: string; selected: string[]; editing: string | null; api: Api; actions?: ReactNode }) {
  const tree = useMemo(() => pageLayers(doc.elements, page), [doc.elements, page]);
  if (!selected.length) {
    const current = doc.pages.find(p => p.id === page);
    return current && <PageAppearance page={current} doc={doc} change={api.write} />;
  }
  const layers = byId(doc);
  const many = selected.length > 1;
  const layer = layers.get(selected[0]);
  if (!layer) return null;
  const targets = selected.flatMap(id => layers.get(id) ?? []);
  const ratio = <RatioLock layers={targets} api={api} />;
  return (
    <>
      <section className="cs-section cs-head">
        <div className="cs-section-head">
          {many ? <h2>{selected.length} layers</h2> : <LayerName layer={layer} api={api} />}
          <span className="cs-actions">{many ? <WrapActions api={api} /> : actions}</span>
        </div>
        {!many && layer.shape && (
          <Field label={countLabel(layer.shape.kind)}>
            <Num
              label={countLabel(layer.shape.kind)}
              value={layer.shape.count}
              min={3}
              max={1024}
              onCommit={(n) => api.write((d) => update(d, layer.id, (l) => changeShapeCount(l, Math.round(n))))}
            />
          </Field>
        )}
      </section>
      {!many && layer.path && editing === layer.id ? (
        <VectorPointSection layer={layer} api={api} />
      ) : (
        <>
          <PositionSection key={"position:" + selected.join()} doc={doc} layers={targets} api={api} />
          {!many && <LayoutSection key={layer.id} doc={doc} layer={layer} api={api} ratio={ratio} />}
        </>
      )}
      {!many && layer.kind === "Text" && <TypographySection key={"type:" + selected.join()} layers={targets} doc={doc} change={api.write} />}
      {many ? (
        <MultiLayerInspector key={selected.join()} doc={doc} tree={tree} layers={targets} ratio={ratio}
          ids={new Set(selected)} change={api.write} />
      ) : (
        <InspectorAppearance key={"paint:" + layer.id} tree={tree} doc={doc} layer={layer} change={api.write} />
      )}
    </>
  );
}

function LayerName({ layer, api }: { layer: Layer; api: Api }) {
  const Icon = layer.group ? Group : glyph[layer.kind];
  return <>
    <Icon size={15} />
    <input className="cs-input" aria-label="Name" value={layer.name}
      onChange={e => api.write(d => update(d, layer.id, l => ({ ...l, name: e.target.value })), `${layer.id}:name`)} />
    <span className="cs-label">{layer.group ? "Group" : layer.shape?.kind ?? layer.kind}</span>
  </>;
}

function RatioLock({ layers, api }: { layers: Layer[]; api: Api }) {
  const locked = layers.every(l => l.lockedRatio);
  const mixed = !locked && layers.some(l => l.lockedRatio);
  const toggle = () => {
    const ids = new Set(layers.map(l => l.id));
    api.write(d => editLayers(d, ids, l => {
      if (locked) {
        const next = { ...l };
        delete next.lockedRatio;
        return next;
      }
      const size = api.size(l.id);
      const w = pixels(resolve(l.style.width, d.tokens)) || size?.w;
      const h = pixels(resolve(l.style.height, d.tokens)) || size?.h;
      return w && h && Number.isFinite(w / h) && w / h > 0 ? { ...l, lockedRatio: w / h } : l;
    }));
  };
  return <IconButton label={locked ? "Unlock aspect ratio" : "Lock aspect ratio"} aria-pressed={mixed ? "mixed" : locked} onClick={toggle}>
    {locked ? <Link2 /> : <Unlink />}
  </IconButton>;
}

function WrapActions({ api }: { api: Api }) {
  return (
    <>
      <IconAction label="Group selection" shortcut="⌘G" onClick={() => api.wrap("Group")}>
        <Group size={14} />
      </IconAction>
      <IconAction label="Frame selection" shortcut="⌥⌘G" onClick={() => api.wrap("Frame")}>
        <Frame size={14} />
      </IconAction>
    </>
  );
}

/** A small icon button for a section's heading, its shortcut in a tooltip. */
export function IconAction({ label, shortcut, onClick, disabled, pressed, children }: { label: string; shortcut?: string; onClick: () => void; disabled?: boolean; pressed?: boolean; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className="cs-icon-action" aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {shortcut && <Shortcut keys={shortcut} />}
      </TooltipContent>
    </Tooltip>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="cs-section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="cs-field">
      <span className="cs-label">{label}</span>
      {children}
    </div>
  );
}

const alignX: { place: Place; label: string; Icon: LucideIcon }[] = [
  { place: "start", label: "Align left", Icon: AlignStartVertical },
  { place: "center", label: "Align horizontal centers", Icon: AlignCenterVertical },
  { place: "end", label: "Align right", Icon: AlignEndVertical },
];
const alignY: { place: Place; label: string; Icon: LucideIcon }[] = [
  { place: "start", label: "Align top", Icon: AlignStartHorizontal },
  { place: "center", label: "Align vertical centers", Icon: AlignCenterHorizontal },
  { place: "end", label: "Align bottom", Icon: AlignEndHorizontal },
];

function PositionSection({ doc, layers, api }: { doc: Document; layers: Layer[]; api: Api }) {
  const one = layers.length === 1;
  const free = layers.filter(l => !inFlow(doc, l));
  const spreads = layers.length > 2 && spreadable(doc, layers.map(l => l.id)).length > 0;
  const why = one && !layers[0].parent ? "Align works inside a frame"
    : free.length < (one ? 1 : 2) ? "Auto layout places these layers" : undefined;
  const group = (axis: "x" | "y", items: typeof alignX) => (
    <ToolbarGroup className="cs-seg">
      {items.map(({ place, label, Icon }) => (
        <Tooltip key={place}>
          <TooltipTrigger asChild>
            <ToolbarButton className="cs-icon" aria-label={label} disabled={!!why} onClick={() => api.align(axis, place)}>
              <Icon size={15} />
            </ToolbarButton>
          </TooltipTrigger>
          <TooltipContent>{why ?? label}</TooltipContent>
        </Tooltip>
      ))}
    </ToolbarGroup>
  );
  const change = (fn: (l: Layer) => Layer) => api.write(d => editLayers(d, new Set(layers.map(l => l.id)), fn));
  const turn = (to: (l: Layer) => string) => change(l => ({ ...l, style: { ...l.style, rotate: turnedTo(doc, l, to(l)) } }));
  const value = (read: (l: Layer) => number) => {
    const first = read(layers[0]);
    return layers.every(l => read(l) === first) ? first : NaN;
  };
  return (
    <Section title="Position">
      <Field label="Alignment">
        <Toolbar className="cs-pair" aria-label="Alignment">
          {group("x", alignX)}
          {group("y", alignY)}
        </Toolbar>
      </Field>
      {layers.length > 2 && <Field label="Distribute">
        <Toolbar className="cs-pair" aria-label="Distribute">
          {([["x", "Distribute horizontal spacing", "⌃⌥H", AlignHorizontalSpaceBetween], ["y", "Distribute vertical spacing", "⌃⌥V", AlignVerticalSpaceBetween]] as const).map(([axis, label, keys, Icon]) => (
            <Tooltip key={axis}>
              <TooltipTrigger asChild>
                <ToolbarButton className="cs-seg cs-spread" aria-label={label} disabled={!spreads} onClick={() => api.distribute(axis)}>
                  <Icon size={15} />
                </ToolbarButton>
              </TooltipTrigger>
              <TooltipContent>{spreads ? <>{label} <Shortcut keys={keys} /></> : "Choose layers beside each other in one free frame, or on the page"}</TooltipContent>
            </Tooltip>
          ))}
        </Toolbar>
      </Field>}
      {(one || free.length === layers.length) && <div className="cs-pair">
        {(["x", "y"] as const).map(axis => <Num key={axis} label={axis.toUpperCase()} value={value(l => l[axis])}
          disabled={!free.length} onCommit={n => change(l => ({ ...l, [axis]: n }))} />)}
      </div>}
      <div className="cs-pair">
        <Num label="Rotation" icon="∠" value={value(l => degrees(l.style.rotate))} suffix="°"
          onCommit={r => turn(() => r + "deg")} />
        <div className="cs-transform" role="group" aria-label="Rotation and reflection">
          <IconAction label="Rotate 90° right" onClick={() => turn(l => rotated(l.style.rotate, 90))}>
            <RotateCw size={15} />
          </IconAction>
          <IconAction label="Flip horizontal" shortcut="⇧H" onClick={() => api.flip(true)}><FlipHorizontal2 size={15} /></IconAction>
          <IconAction label="Flip vertical" shortcut="⇧V" onClick={() => api.flip(false)}><FlipVertical2 size={15} /></IconAction>
        </div>
      </div>
    </Section>
  );
}

/** Figma's three mirroring glyphs: handles apart, in line, and in line at equal length. */
const mirrors: { mode: Mirror; label: string; glyph: ReactNode }[] = [
  { mode: "none", label: "No mirroring", glyph: <path d="M2 11 L7 9 L12 3" /> },
  { mode: "angle", label: "Mirror angle", glyph: <path d="M2 12 L14 5" /> },
  { mode: "length", label: "Mirror angle and length", glyph: <path d="M2 11 L14 5" /> },
];
const mirrorDot: Record<Mirror, [number, number]> = { none: [7, 9], angle: [5.4, 10], length: [8, 8] };
/** One value when every item agrees, NaN otherwise, which the number fields draw blank. */
const common = (values: number[]) => (values.length && values.every((v) => Math.abs(v - values[0]) < 1e-6) ? values[0] : NaN);

/**
 * The inspector while points are being edited: where the picked points sit in the layer's parent,
 * alignment between them, their mirroring and their corner radius. With nothing picked the radius
 * applies to every corner, as Figma's does.
 */
function VectorPointSection({ layer, api }: { layer: Layer; api: Api }) {
  const [state] = useVectorEdit();
  const net = useMemo(() => networkOf(layer.path!), [layer.path]);
  const ids = state.vertices.filter((i) => i < net.vertices.length);
  const { width: w, height: h } = layer.path!;
  const angle = degrees(layer.style.rotate);
  const toParent = (p: { x: number; y: number }) => {
    const q = turn(minus(p, { x: w / 2, y: h / 2 }), angle);
    return { x: layer.x + w / 2 + q.x, y: layer.y + h / 2 + q.y };
  };
  const toLocal = (p: { x: number; y: number }) => {
    const q = turn({ x: p.x - layer.x - w / 2, y: p.y - layer.y - h / 2 }, -angle);
    return { x: q.x + w / 2, y: q.y + h / 2 };
  };
  const write = (change: (n: Network) => void, group?: string) => {
    const next = structuredClone(net);
    change(next);
    api.write((d) => update(d, layer.id, (l) => networkLayer(l, next)), group);
  };
  const placed = ids.map((i) => toParent(net.vertices[i]));
  const moveTo = (axis: "x" | "y", value: (i: number) => number) =>
    write((n) =>
      ids.forEach((i, k) => {
        const target = toLocal({ ...placed[k], [axis]: value(k) });
        translateVertices(n, new Set([i]), minus(target, n.vertices[i]));
      }),
    );
  const align = (axis: "x" | "y", place: Place) => {
    const values = placed.map((p) => p[axis]);
    const lo = Math.min(...values),
      hi = Math.max(...values);
    moveTo(axis, () => (place === "start" ? lo : place === "end" ? hi : (lo + hi) / 2));
  };
  const corners = ids.length ? ids : net.vertices.map((_, i) => i);
  const mirrorable = ids.filter((i) => net.segments.filter((g) => g.a === i || g.b === i).length === 2);
  const mirror = mirrorable.length && mirrorable.every((i) => mirrorOf(net, i) === mirrorOf(net, mirrorable[0])) ? mirrorOf(net, mirrorable[0]) : null;
  const group = (axis: "x" | "y", items: typeof alignX) => (
    <ToolbarGroup className="cs-seg">
      {items.map(({ place, label, Icon }) => (
        <ToolbarButton key={place} className="cs-icon" aria-label={label} disabled={ids.length < 2} onClick={() => align(axis, place)}>
          <Icon size={15} />
        </ToolbarButton>
      ))}
    </ToolbarGroup>
  );
  return (
    <Section title="Points">
      <Field label="Alignment">
        <Toolbar className="cs-pair" aria-label="Point alignment">
          {group("x", alignX)}
          {group("y", alignY)}
        </Toolbar>
      </Field>
      <Field label="Position">
        <div className="cs-pair">
          <Num label="X" value={common(placed.map((p) => p.x))} disabled={!ids.length} onCommit={(x) => moveTo("x", () => x)} />
          <Num label="Y" value={common(placed.map((p) => p.y))} disabled={!ids.length} onCommit={(y) => moveTo("y", () => y)} />
        </div>
      </Field>
      <Field label="Mirroring">
        <ToggleGroup
          className="cs-seg cs-mirroring"
          aria-label="Mirroring"
          value={mirror ? [mirror] : []}
          onValueChange={(v) => v[0] && write((n) => mirrorable.forEach((i) => setMirror(n, i, v[0] as Mirror)))}
        >
          {mirrors.map(({ mode, label, glyph }) => (
            <Tooltip key={mode}>
              <TooltipTrigger asChild>
                <Toggle value={mode} className="cs-icon" aria-label={label} disabled={!mirrorable.length}>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round">
                    {glyph}
                    <circle cx={mirrorDot[mode][0]} cy={mirrorDot[mode][1]} r="1.6" fill="currentColor" stroke="none" />
                  </svg>
                </Toggle>
              </TooltipTrigger>
              <TooltipContent>{label}</TooltipContent>
            </Tooltip>
          ))}
        </ToggleGroup>
      </Field>
      <Field label="Corner radius">
        <Num
          label="Point radius" icon={<Radius />}
          value={common(corners.map((i) => net.vertices[i].radius ?? 0))}
          min={0}
          onCommit={(r) =>
            write((n) =>
              corners.forEach((i) => {
                if (r > 0) n.vertices[i].radius = r;
                else delete n.vertices[i].radius;
              }),
            )
          }
        />
      </Field>
    </Section>
  );
}

const flows = [
  { flow: "free", label: "Freeform", Icon: flowGlyph.free },
  { flow: "vertical", label: "Vertical", Icon: flowGlyph.vertical },
  { flow: "horizontal", label: "Horizontal", Icon: flowGlyph.horizontal },
  { flow: "grid", label: "Grid", Icon: flowGlyph.grid },
] satisfies { flow: Flow; label: string; Icon: unknown }[];
const places: Place[] = ["start", "center", "end"];

function LayoutSection({ doc, layer, api, ratio }: { doc: Document; layer: Layer; api: Api; ratio: ReactNode }) {
  const rendered = useRendered(api, layer.id, doc);
  const flow = flowOf(layer.style);
  const frame = layer.kind === "Frame";
  const parent = layer.parent ? byId(doc).get(layer.parent) : undefined;
  const parentFlow = parent ? flowOf(parent.style) : undefined;
  const auto = frame && flow !== "free";
  const can = (mode: Sizing) => mode === "fixed" || (mode === "hug" ? auto || layer.kind === "Text" || layer.kind === "React" : parentFlow === "grid");
  const sizing = (axis: Axis) => (
    <Size
      axis={axis}
      value={pixels(resolve(layer.style[axis], doc.tokens)) || (axis === "width" ? rendered?.w : rendered?.h)}
      mode={sizingOf(layer, axis, parentFlow)}
      modes={(["fixed", "hug", "fill"] as Sizing[]).filter(can)}
      onValue={v => api.write(d => update(d, layer.id, l => withDimension(l, axis, v + "px", d.tokens)))}
      onMode={(m) => api.setSizing(layer.id, axis, m)}
    />
  );
  const pad = padValue(layer.style, flow);
  const [top, right, bottom, left] = sides(layer.style.padding, doc.tokens).map(v => pixels(resolve(v, doc.tokens)));
  return (
    <Section title={auto ? "Auto layout" : "Layout"}>
      {frame && (
        <Field label="Flow">
          <ToggleGroup className="cs-seg cs-flow" value={[flow]} onValueChange={(v) => v[0] && api.setFlow(layer.id, v[0] as Flow)} aria-label="Flow">
            {flows.map(({ flow: f, label, Icon }) => (
              <Tooltip key={f}>
                <TooltipTrigger asChild>
                  <Toggle value={f} className="cs-icon" aria-label={label}><Icon width={15} height={15} /></Toggle>
                </TooltipTrigger>
                <TooltipContent>{label}</TooltipContent>
              </Tooltip>
            ))}
          </ToggleGroup>
        </Field>
      )}
      <div className="cs-pair cs-dimensions">
        {sizing("width")}
        {sizing("height")}
        {ratio}
      </div>
      {auto && (
        <>
          <div className="cs-pair cs-top">
            <Field label="Alignment">
              <ToggleGroup
                className="cs-pad"
                data-flow={flow}
                aria-label="Align children"
                value={pad.x && pad.y ? [`${pad.x} ${pad.y}`] : []}
                onValueChange={(v) => {
                  const [x, y] = (v[0] ?? "").split(" ") as Place[];
                  if (x && y) api.setPad(layer.id, x, y);
                }}
              >
                {places.flatMap((y) =>
                  places.map((x) => <Toggle key={`${x} ${y}`} value={`${x} ${y}`} className="cs-cell" aria-label={`${y} ${x}`} />),
                )}
              </ToggleGroup>
            </Field>
            <div className="cs-stack">
              <Field label="Gap">
                <Num label="Gap" icon={flow === "vertical" ? <AlignVerticalSpaceBetween /> : <AlignHorizontalSpaceBetween />} value={autoGap(layer.style) ? NaN : pixels(resolve(layer.style.gap, doc.tokens)) || 0} placeholder={autoGap(layer.style) ? "Auto" : undefined} min={0} onCommit={(g) => api.setStyle(layer.id, { gap: g + "px", ...(autoGap(layer.style) && { justifyContent: "flex-start" }) }, `${layer.id}:gap`)} />
              </Field>
              {flow === "grid" && (
                <Field label="Columns">
                  <Num label="Columns" icon="#" value={gridColumns(layer.style) ?? 3} min={1} max={64} onCommit={(n) => api.setStyle(layer.id, { gridTemplateColumns: columnsValue(n) })} />
                </Field>
              )}
            </div>
          </div>
          <Field label="Padding">
            <div className="cs-pair">
              <Num label="Horizontal padding" icon={<Columns2 />} value={left === right ? left : NaN} min={0}
                onCommit={h => api.setStyle(layer.id, paddingPatch(layer.style, doc.tokens, [1, 3], h + "px"))} />
              <Num label="Vertical padding" icon={<Rows2 />} value={top === bottom ? top : NaN} min={0}
                onCommit={v => api.setStyle(layer.id, paddingPatch(layer.style, doc.tokens, [0, 2], v + "px"))} />
            </div>
          </Field>
        </>
      )}
      {frame && (
        <label className="cs-check">
          <Checkbox
            className="cs-box"
            checked={layer.style.overflow === "hidden"}
            onCheckedChange={(c) => api.setStyle(layer.id, { overflow: c ? "hidden" : "visible" })}
          >
            <CheckboxIndicator className="cs-box-mark">
              <Check size={11} />
            </CheckboxIndicator>
          </Checkbox>
          Clip content
        </label>
      )}
    </Section>
  );
}

const modeLabel: Record<Sizing, string> = { fixed: "Fixed", hug: "Hug", fill: "Fill" };

function Size({
  axis,
  value,
  mode,
  modes,
  onValue,
  onMode,
}: {
  axis: Axis;
  value?: number;
  mode: Sizing;
  modes: Sizing[];
  onValue: (v: number) => void;
  onMode: (m: Sizing) => void;
}) {
  return (
    <div className="cs-size">
      <Num label={axis === "width" ? "W" : "H"} value={value ?? NaN} min={1} onCommit={onValue} />
      <Select value={mode} onValueChange={(m) => m && onMode(m as Sizing)}>
        <SelectTrigger className="cs-mode" aria-label={`${axis} sizing`} disabled={modes.length < 2}>
          <SelectValue>{modeLabel[mode]}</SelectValue>
        </SelectTrigger>
        <SelectContent className="cs-menu" side="bottom" align="end">
          <SelectList>
            {modes.map((m) => (
              <SelectItem key={m} value={m} className="cs-menu-item">
                {modeLabel[m]}
              </SelectItem>
            ))}
          </SelectList>
        </SelectContent>
      </Select>
    </div>
  );
}

function Num({
  label,
  icon,
  value,
  min,
  max,
  suffix,
  placeholder = "Mixed",
  disabled,
  onCommit,
}: {
  label: string;
  icon?: ReactNode;
  value: number;
  min?: number;
  max?: number;
  suffix?: string;
  placeholder?: string;
  disabled?: boolean;
  onCommit: (v: number) => void;
}) {
  const shown = Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
  return (
    <NumberInput className="cs-num" value={shown} min={min} max={max} disabled={disabled} onValueCommit={(v) => v !== null && v !== shown && onCommit(v)}>
      <Tooltip>
        <TooltipTrigger asChild>
          <NumberInputScrubArea className="cs-num-label">{icon ?? label}</NumberInputScrubArea>
        </TooltipTrigger>
        <TooltipContent>{label} · Drag to adjust</TooltipContent>
      </Tooltip>
      <NumberInputControl className="cs-num-input" aria-label={label} placeholder={placeholder} />
      {suffix && <span className="cs-num-suffix">{suffix}</span>}
    </NumberInput>
  );
}
