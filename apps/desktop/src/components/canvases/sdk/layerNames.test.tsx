// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { newLayer, type Document, type Layer } from "../document";
import { EditorNav, EditorRoot, EditorStage, type CanvasSdkApi } from "./parts";

vi.mock("virtual:react-frame-runtime", () => ({ runtime: "", tailwind: "" }));

const make = (id: string, kind: Layer["kind"], more: Partial<Layer> = {}): Layer => ({ ...newLayer(kind, "p", null, 0, 0), id, name: id, ...more });
const start: Document = {
  version: 1,
  pages: [{ id: "p", name: "Page", background: "#fff" }],
  tokens: [],
  elements: [make("screen", "Frame"), make("card", "Frame", { parent: "screen" }), make("title", "Text", { parent: "card" }), make("other", "Frame"), make("note", "Rectangle", { locked: true })],
};
const file = { project: "/p", folder: "", name: "Demo" };
const api = { current: null as CanvasSdkApi | null };
let doc: Document, steps: number, lock: (on: boolean) => void, unmount: () => Promise<void>;

function Editor() {
  const [shown, setShown] = useState(start);
  const [locked, setLocked] = useState(false);
  doc = shown;
  lock = setLocked;
  return (
    <TooltipProvider>
      <EditorRoot className="ce-editor" tabIndex={-1} apiRef={api} document={shown} locked={locked} onDocumentChange={(next) => (steps++, setShown(next), true)}>
        <EditorNav />
        <EditorStage file={file} history={{ undo: false, redo: false }} />
      </EditorRoot>
    </TooltipProvider>
  );
}

const board = () => document.querySelector<HTMLElement>(".cs-board")!;
const row = (id: string) => document.querySelector<HTMLElement>(`[data-row="${id}"]`)!;
const field = () => document.querySelector<HTMLInputElement>(".cs-row-name");
const after = (run: () => void) => act(async () => (run(), void (await new Promise((done) => setTimeout(done, 10)))));
/** A key as a person presses it: to whatever has focus. Answers whether the app would hear it too. */
const press = async (key: string, init: KeyboardEventInit = {}) => {
  let heard = false;
  const app = () => (heard = true);
  document.addEventListener("keydown", app);
  await after(() => void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })));
  document.removeEventListener("keydown", app);
  return heard;
};
const nameOf = (id: string) => doc.elements.find((l) => l.id === id)!.name;
const rename = (id: string) => after(() => row(id).querySelector("[data-name]")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  steps = 0;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Editor />));
  unmount = () => act(async () => root.unmount());
});
afterEach(async () => {
  await unmount();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("renames on a double-click: Enter keeps the name in one step, Escape and a blank don't", async () => {
  await rename("other");
  expect(document.activeElement).toBe(field());
  field()!.value = "  Second screen ";
  expect(await press("Enter")).toBe(false);
  expect([nameOf("other"), steps, field()]).toEqual(["Second screen", 1, null]);
  await rename("other");
  field()!.value = "Nope";
  await press("Escape");
  await rename("other");
  field()!.value = "   ";
  await press("Enter");
  expect([nameOf("other"), steps, field()]).toEqual(["Second screen", 1, null]);
});

it("keeps the name on a press elsewhere, and leaves an unchanged one alone", async () => {
  await rename("note");
  field()!.value = "Pinned note";
  await after(() => field()!.blur());
  expect(nameOf("note")).toBe("Pinned note");
  await rename("note");
  await after(() => field()!.blur());
  expect(steps).toBe(1);
});

it("opens the frames round a layer to rename it with ⌘R from the board, and gives the board its keys back", async () => {
  await after(() => api.current!.select(["title"]));
  await after(() => api.current!.collapseAll());
  expect(row("title")).toBeNull();
  await after(() => board().focus());
  expect(await press("r", { ctrlKey: true, code: "KeyR" })).toBe(false);
  expect([field()?.value, document.activeElement]).toEqual(["title", field()]);
  field()!.value = "Heading";
  await press("Enter");
  expect([nameOf("title"), document.activeElement]).toEqual(["Heading", board()]);
});

it("leaves ⌘R to the app with nothing selected, and closes the field when an agent takes the canvas", async () => {
  await after(() => board().focus());
  expect(await press("r", { ctrlKey: true, code: "KeyR" })).toBe(true);
  await rename("other");
  field()!.value = "Half typed";
  await after(() => lock(true));
  expect([field(), nameOf("other")]).toEqual([null, "other"]);
  await rename("other");
  expect(field()).toBeNull();
});
