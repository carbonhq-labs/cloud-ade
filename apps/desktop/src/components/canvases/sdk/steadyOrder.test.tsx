// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { newLayer, type Document, type Layer } from "../document";
import { childrenOf } from "./doc";
import { LayerNode, type CanvasSdkApi } from "./parts";
import { steadyOrder, unstack } from "./steadyOrder";

vi.mock("virtual:react-frame-runtime", () => ({ runtime: "", tailwind: "" }));

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const make = (kind: Layer["kind"], id: string, parent: string | null = null, style: Record<string, string> = {}) => {
  const l = { ...newLayer(kind, "p", parent, 0, 0), id, name: id };
  return { ...l, style: { ...l.style, ...style } };
};
const page = (elements: Layer[]): Document => ({ version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [], elements });
const ids = (layers: readonly Layer[]) => layers.map((l) => l.id).join(" ");
const [a, b, c] = ["a", "b", "c"].map((id) => make("React", id));
const rect = make("Rectangle", "rect");

/** What a browser paints, bottom first: by level, then by the order of the elements. */
const painted = ({ layers, places }: ReturnType<typeof steadyOrder>) =>
  ids([...layers].sort((x, y) => (places?.get(x.id)?.level ?? 0) - (places?.get(y.id)?.level ?? 0)));
const order = (kept: Layer[], next: Layer[], parent: Layer | null = null) => steadyOrder(kept, next, page(parent ? [parent, ...next] : next), parent);

it("keeps every element in place whatever is restacked, and paints the document's order", () => {
  let kept = [a, b, c, rect];
  for (const next of [[rect, a, b, c], [a, rect, c, b], [c, b, a, rect], [b, rect, a, c]]) {
    const steady = order(kept, next);
    expect(ids(steady.layers)).toBe("a b c rect");
    expect(painted(steady)).toBe(ids(next));
    kept = steady.layers;
  }
  expect(order(kept, [a, b, c, rect]).places).toBeUndefined();
});

it("puts a new layer beside the one it follows, and lets a deleted one go", () => {
  const fresh = make("Rectangle", "fresh"), first = make("Text", "first");
  const steady = order([a, b, c, rect], [first, rect, fresh, a, c]);
  expect(ids(steady.layers)).toBe("first a c rect fresh");
  expect(painted(steady)).toBe("first rect fresh a c");
  expect(order([a, rect], [a, fresh, rect]).places).toBeUndefined();
});

it("holds siblings only for a component, at any depth", () => {
  const frame = make("Frame", "frame"), inside = make("React", "inside", "frame"), other = make("Frame", "other");
  expect(order([frame, rect], [rect, frame])).toEqual({ layers: [rect, frame] });
  const steady = steadyOrder([frame, other], [other, frame], page([other, frame, inside]), null);
  expect(ids(steady.layers)).toBe("frame other");
});

it("keeps components running beside a layer with no rotate", () => {
  const bare = make("Rectangle", "bare", null, { rotate: "" });
  const steady = order([a, b, rect], [rect, a, bare, b]);
  expect(ids(steady.layers)).toBe("a bare b rect");
  expect(painted(steady)).toBe("rect a bare b");
});

it("follows the document where a z-index could change what is drawn", () => {
  const bare = make("Frame", "bare", null, { rotate: "none" });
  // A blend inside it reaches what lies behind only while the frame is no stacking context.
  const inside = make("Rectangle", "inside", "bare", { mixBlendMode: "multiply" });
  expect(steadyOrder([a, bare], [bare, a], page([bare, a, inside]), null)).toEqual({ layers: [bare, a] });
  const frame = { ...bare, style: { ...bare.style, rotate: "0deg" } };
  expect(steadyOrder([a, frame], [frame, a], page([frame, a, inside]), null).places).toBeDefined();
  const x = make("React", "x", "bare"), y = make("Rectangle", "y", "bare");
  expect(order([x, y], [y, x], bare)).toEqual({ layers: [y, x] });
});

async function board(first: Layer[]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const api = { attach: () => () => {}, element: () => null } as unknown as CanvasSdkApi;
  const draw = (layers: Layer[], live = true) => {
    const doc = page(layers);
    return act(async () => root.render(<LayerNode layer={layers[0]} doc={doc} childMap={childrenOf(doc, "p")} editing={null} api={live ? api : undefined} />));
  };
  await draw(first);
  const el = (id: string) => host.querySelector<HTMLElement>(`[data-layer="${id}"]`)!;
  return { host, draw, el, unmount: () => act(async () => root.unmount()) };
}

it("moves no element when auto layout reorders, and lays the layers out in the new order", async () => {
  const row = make("Frame", "row", null, { display: "flex" });
  const [x, y, z] = [make("React", "x", "row"), make("Rectangle", "y", "row"), make("React", "z", "row")];
  const shown = await board([row, x, y, z]);
  const moves: Node[] = [];
  const watch = new MutationObserver((records) => moves.push(...records.flatMap((r) => [...r.removedNodes])));
  watch.observe(shown.host, { childList: true, subtree: true });
  await shown.draw([row, z, y, x]);
  expect(moves).toEqual([]);
  expect(["x", "y", "z"].map((id) => shown.el(id).style.order)).toEqual(["2", "1", "0"]);
  // A crop of the board is drawn from a copy, whose elements go back in the document's order.
  const copy = shown.el("row").cloneNode(true) as HTMLElement;
  unstack(copy);
  expect([...copy.children].map((n) => n.getAttribute("data-layer"))).toEqual(["z", "y", "x"]);
  expect([...copy.children].map((n) => (n as HTMLElement).style.zIndex + (n as HTMLElement).style.order)).toEqual(["", "", ""]);
  await shown.draw([row, x, y, z]);
  expect(["x", "y", "z"].map((id) => shown.el(id).style.order + shown.el(id).style.zIndex)).toEqual(["", "", ""]);
  watch.disconnect();
  await shown.unmount();
});
