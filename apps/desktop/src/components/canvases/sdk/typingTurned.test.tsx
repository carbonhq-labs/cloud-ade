// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { invoke } from "@/lib/transport";
import { canvasContent, newLayer, type Document, type Layer } from "../document";
import { openCanvasDocument, releaseParkedCanvases } from "../useCanvasDocument";
import { CanvasEditor } from "./CanvasEditor";
import type { CanvasSdkApi } from "./parts";

vi.mock("virtual:react-frame-runtime", () => ({ runtime: "", tailwind: "" }));
vi.mock("@/lib/servers", async (real) => ({ ...(await real<object>()), watchDocs: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/transport", async (real) => ({ ...(await real<object>()), invoke: vi.fn(), listen: vi.fn(async () => () => {}) }));

const make = (id: string, style: Record<string, string>): Layer => {
  const l = { ...newLayer("Text", "p", null, 100, 100), id, name: id, text: "Hello" };
  return { ...l, style: { ...l.style, width: "max-content", ...style } };
};
const start: Document = {
  version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [],
  elements: [make("level", {}), make("turned", { rotate: "180deg" }), make("centered", { scale: "-1 1", textAlign: "center" })],
};
const api = { current: null as CanvasSdkApi | null };
let file: { project: string; folder: string; name: string }, disk: string, unmount: () => Promise<void>, canvases = 0;
const session = () => openCanvasDocument(file);
const layer = (id: string) => session().get().doc!.elements.find((l) => l.id === id)!;
const settle = (ms = 20) => act(async () => void (await new Promise((done) => setTimeout(done, ms))));
const box = (id: string) => document.querySelector<HTMLElement>(`[data-layer="${id}"]`)!;
const held = (id: string) => [box(id).style.transformOrigin, box(id).style.translate];

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Ten wide a character and twenty high, for the copy the editor lays out.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, (this.textContent ?? "").length * 10, 20);
  });
  file = { project: "/studio", folder: "", name: "turned " + ++canvases };
  disk = canvasContent(start);
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "read_canvas_document") return disk;
    if (command === "save_canvas_document") return void (disk = String(args!.content));
    if (command === "save_canvas_document_gzip") throw Error("unknown command");
    return command === "list_session_index_items" || command === "list_servers" ? [] : null;
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(<TooltipProvider><CanvasEditor rememberView={false} apiRef={api} file={file} projects={[]} collapsed={false} /></TooltipProvider>));
  await settle(50);
  unmount = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
});
afterEach(async () => {
  await unmount();
  releaseParkedCanvases();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const type = async (id: string, said: string) => {
  await act(async () => api.current!.select([id]));
  await act(async () => api.current!.edit(id));
  await settle();
  const el = document.activeElement as HTMLElement;
  expect(el.closest("[data-layer]")).toBe(box(id));
  el.textContent = said;
  await act(async () => void el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: said })));
};
const leave = () => act(async () => (document.activeElement as HTMLElement).blur());

it("turns a text about its start while it is typed in, then writes where that put it", async () => {
  // Fifty by twenty and half a turn, so the start is drawn at the box's far corner.
  for (const [id, css, x] of [["turned", ["0% 0", "calc(50px - 0%) 20px"], 40], ["centered", ["50% 0", "calc(25px - 50%) 0px"], 70]] as const) {
    await type(id, "Hello world");
    expect(held(id)).toEqual(css);
    expect(layer(id)).toMatchObject({ text: "Hello", x: 100 });
    await leave();
    expect(held(id)).toEqual(["", ""]);
    expect(layer(id)).toMatchObject({ text: "Hello world", x, y: 100, style: { rotate: start.elements.find((l) => l.id === id)!.style.rotate } });
  }
});

it("takes text and place back together, in one undo", async () => {
  await type("turned", "Hello world");
  await leave();
  await act(async () => void session().travel(false));
  expect(session().get().doc).toEqual(start);
  await act(async () => void session().travel(true));
  expect(layer("turned")).toMatchObject({ text: "Hello world", x: 40 });
});

it("holds the start through the inspector's edits, and leaves a level text to its left and top", async () => {
  await act(async () => api.current!.setStyle("turned", { fontFamily: "Georgia" }));
  expect(layer("turned")).toMatchObject({ x: 100, y: 100 });
  await act(async () => api.current!.write((d) => ({ ...d, elements: d.elements.map((l) => ({ ...l, text: "Hello world" })) })));
  expect(["level", "turned", "centered"].map((id) => layer(id).x)).toEqual([100, 40, 70]);
  await type("level", "Hello");
  expect(held("level")).toEqual(["", ""]);
});
