import { useContext, useEffect, useMemo, useRef, type RefObject } from "react";
import { VectorEdit } from "../vectorEditState";
import type { Document, Layer } from "@/components/canvases/document";
import { VectorOverlay, type Tool as BoardTool, type VectorControls } from "../VectorOverlay";
import { layerOrientation } from "../canvasCamera";
import type { CanvasSdkApi } from "./parts";
import { typing, type Tool } from "./primitive";
import { soleLayer } from "./doc";

/** The overlay's own tool names. */
const boardTool = (tool: Tool): BoardTool => (tool === "select" ? "Select" : tool === "hand" ? "Hand" : tool);
const sdkTool = (tool: BoardTool): Tool => (tool === "Select" ? "select" : tool === "Hand" ? "hand" : tool);

/**
 * Pen, Pencil and point editing on the SDK board, through `VectorOverlay`. The
 * overlay wants every press before the board does, so this listens in the capture phase and stops
 * what the overlay took; a press it lets go of carries on to the layers and the lasso.
 */
export function VectorTools({
  board,
  doc,
  page,
  tool,
  selected,
  editing,
  locked,
  api,
}: {
  board: RefObject<HTMLDivElement | null>;
  doc: Document;
  page: string;
  tool: Tool;
  selected: string[];
  editing: string | null;
  locked: boolean;
  api: CanvasSdkApi;
}) {
  const controls = useRef<VectorControls>(null);
  const edit = useContext(VectorEdit)!;
  const layer = soleLayer(doc, selected);
  const pointEditing = !!layer?.path && editing === layer.id;
  const latest = useRef({ doc, tool, locked, pointEditing });
  latest.current = { doc, tool, locked, pointEditing };
  const session = useMemo(
    () => ({ change: (apply: (d: Document) => Document, group?: string | Element) => api.write(apply, typeof group === "string" ? group : undefined) }),
    [api],
  );

  useEffect(() => {
    const el = board.current;
    const root = el?.closest("section");
    if (!el || !root) return;
    const layerAt = (target: EventTarget | null): Layer | undefined => {
      const id = (target as Element | null)?.closest?.("[data-layer]")?.getAttribute("data-layer");
      return id ? latest.current.doc.elements.find((l) => l.id === id) : undefined;
    };
    const down = (e: PointerEvent) => {
      if (latest.current.locked || e.button !== 0) return;
      const { tool, pointEditing } = latest.current;
      if (!pointEditing && tool !== "Pen" && tool !== "Pencil") return;
      const hit = layerAt(e.target);
      const parent = hit?.kind === "Frame" ? hit : latest.current.doc.elements.find((l) => l.id === hit?.parent);
      const transform = new DOMMatrix();
      const frame = parent && api.frameOf(parent.id);
      const parentEl = parent && el.querySelector<HTMLElement>(`[data-layer="${CSS.escape(parent.id)}"]`);
      if (frame && parentEl) {
        // `clientLeft` rounds a border to whole pixels.
        const { l, t } = api.borderOf(parent.id);
        transform.translateSelf(frame.left + frame.width / 2, frame.top + frame.height / 2)
          .multiplySelf(layerOrientation(parentEl))
          .translateSelf(l - frame.width / 2, t - frame.height / 2);
      }
      const event = e as unknown as Parameters<VectorControls["down"]>[0];
      if (controls.current?.down(event, parent?.id ?? null, transform, hit)) {
        e.stopPropagation();
        e.preventDefault();
      }
    };
    const move = (e: PointerEvent) => controls.current?.move(e as unknown as Parameters<VectorControls["move"]>[0]);
    const up = (e: PointerEvent) => controls.current?.up(e as unknown as Parameters<VectorControls["up"]>[0]);
    const cancel = (e: PointerEvent) => controls.current?.cancel(e.pointerId);
    const dblclick = (e: MouseEvent) => {
      if (latest.current.locked) return;
      const hit = layerAt(e.target);
      const onPoint = (e.target as Element).closest?.("[data-vpoint],[data-vseg]");
      // A nested path opens once it is the one selected; until then the board steps down to it.
      if (!onPoint && !(hit?.path && latest.current.tool === "select" && api.view().selected.includes(hit.id))) return;
      controls.current?.double(e as unknown as Parameters<VectorControls["double"]>[0], hit);
      e.stopPropagation();
    };
    const keydown = (e: KeyboardEvent) => {
      const target = e.target as Element | null;
      if (latest.current.locked || typing(e)) return;
      // Enter on a button outside the board presses the button; it does not open a path.
      if (target?.closest("button,a") && !el.contains(target)) return;
      if (controls.current?.key(e as unknown as Parameters<VectorControls["key"]>[0])) e.stopPropagation();
    };
    el.addEventListener("pointerdown", down, true);
    el.addEventListener("pointermove", move, true);
    el.addEventListener("pointerup", up, true);
    el.addEventListener("pointercancel", cancel, true);
    el.addEventListener("dblclick", dblclick, true);
    root.addEventListener("keydown", keydown, true);
    return () => {
      el.removeEventListener("pointerdown", down, true);
      el.removeEventListener("pointermove", move, true);
      el.removeEventListener("pointerup", up, true);
      el.removeEventListener("pointercancel", cancel, true);
      el.removeEventListener("dblclick", dblclick, true);
      root.removeEventListener("keydown", keydown, true);
    };
  }, [board, api]);

  return (
    <VectorOverlay
      key={"vector:" + page}
      controls={controls}
      camera={api.camera}
      elements={doc.elements}
      tool={boardTool(tool)}
      setTool={(t) => api.setTool(sdkTool(t))}
      selected={layer}
      select={(id) => api.select(id ? [id] : [])}
      session={session}
      page={page}
      editing={pointEditing}
      setEditing={(on, id) => api.edit(on ? (id ?? layer?.id ?? null) : null)}
      edit={edit}
    />
  );
}
