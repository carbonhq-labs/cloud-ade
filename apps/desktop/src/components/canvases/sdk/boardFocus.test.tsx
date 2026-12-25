// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { newLayer, type Document, type Layer } from "../document";
import { EditorNav, EditorRoot, EditorStage, type CanvasSdkApi } from "./parts";

vi.mock("virtual:react-frame-runtime", () => ({ runtime: "", tailwind: "" }));
vi.mock("@/lib/platform", async (real) => ({ ...(await real<object>()), IS_MAC: true }));

const make = (id: string, kind: Layer["kind"], more: Partial<Layer> = {}): Layer => ({ ...newLayer(kind, "p", null, 0, 0), id, name: id, ...more });
const start: Document = {
  version: 1,
  pages: [{ id: "p", name: "Page", background: "#fff" }, { id: "q", name: "Other", background: "#fff" }],
  tokens: [],
  elements: [make("title", "Text", { text: "Hello" }), make("card", "Rectangle"), make("note", "Rectangle")],
};
const file = { project: "/p", folder: "", name: "Demo" };
const api = { current: null as CanvasSdkApi | null };
let doc: Document, change: (next: Document) => void, unmount: () => Promise<void>;

function Editor() {
  const [shown, setShown] = useState(start);
  doc = shown;
  change = setShown;
  return (
    <TooltipProvider>
      <EditorRoot className="ce-editor" tabIndex={-1} apiRef={api} document={shown} openLayers="all" onDocumentChange={(next) => (setShown(next), true)}>
        <EditorNav />
        <EditorStage file={file} history={{ undo: false, redo: false }} />
        <aside><input aria-label="Width" /></aside>
      </EditorRoot>
      <p>A message</p>
    </TooltipProvider>
  );
}

const board = () => document.querySelector<HTMLElement>(".cs-board")!;
const layer = (id: string) => document.querySelector<HTMLElement>(`[data-layer="${id}"]`)!;
const row = (id: string) => document.querySelector<HTMLElement>(`[data-row="${id}"]`)!;
/** Runs an edit, then lets React draw and the browser's own timers pass. */
const after = (run: () => void) => act(async () => (run(), void (await new Promise((done) => setTimeout(done, 10)))));
/** A key as a person presses it: to whatever has focus. */
const press = (key: string, init: KeyboardEventInit = {}) =>
  after(() => void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })));
const pressPointer = (el: Element, moved: () => void) => after(() => {
  el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
  moved();
});
const has = (id: string) => doc.elements.some((l) => l.id === id);
const x = (id: string) => doc.elements.find((l) => l.id === id)!.x;
const pick = async (...ids: string[]) => {
  // Nothing has a size here, so the board draws only what is selected.
  await after(() => api.current!.select(ids));
  await after(() => layer(ids.at(-1)!).focus());
};
const editTitle = async () => {
  await pick("title");
  await after(() => api.current!.edit("title"));
  expect((document.activeElement as HTMLElement).isContentEditable).toBe(true);
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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

it("hears the next key after Escape out of a text", async () => {
  await editTitle();
  await press("Escape");
  expect(api.current!.view()).toMatchObject({ selected: ["title"], editing: null });
  await press("ArrowRight");
  expect(x("title")).toBe(1);
  await press("Delete");
  expect(has("title")).toBe(false);
});

it("keeps the text selected while its Escape is held", async () => {
  await editTitle();
  await press("Escape");
  for (let i = 0; i < 3; i++) await press("Escape", { repeat: true });
  expect(api.current!.view().selected).toEqual(["title"]);
  await press("Escape");
  expect(api.current!.view().selected).toEqual([]);
});

it("goes on editing after the Escape that closes an input method", async () => {
  await editTitle();
  const text = document.activeElement;
  await press("Escape", { isComposing: true });
  expect(api.current!.view().editing).toBe("title");
  expect(document.activeElement).toBe(text);
});

it.each<[string, () => void]>([
  ["selects another layer", () => api.current!.select(["card"])],
  ["selects the text", () => api.current!.select(["title"])],
  ["saves, which blurs it", () => (document.activeElement as HTMLElement).blur()],
  ["deletes it", () => change({ ...doc, elements: doc.elements.filter((l) => l.id !== "title") })],
  ["switches the page", () => api.current!.setPage("q")],
])("gives the board no keys from a text cut short when an agent %s", async (_, act) => {
  await editTitle();
  await after(act);
  const { length } = doc.elements;
  expect(document.activeElement).toBe(document.body);
  await press("Backspace");
  expect(doc.elements).toHaveLength(length);
});

it("marks focus the reader was given, so only a board tabbed to draws its ring", async () => {
  await editTitle();
  await press("Escape");
  expect(document.activeElement).toBe(board());
  expect(board().hasAttribute("data-focus-given")).toBe(true);
  await after(() => row("card").focus());
  await after(() => board().focus());
  expect(board().hasAttribute("data-focus-given")).toBe(false);
});

it("leaves Tab its place in the list when Collapse all turns itself off", async () => {
  await pick("card", "note");
  await press("g", { code: "KeyG", metaKey: true });
  await after(() => api.current!.fold(api.current!.view().selected[0], true));
  const collapse = document.querySelector<HTMLButtonElement>('[aria-label="Collapse all"]')!;
  await after(() => collapse.focus());
  // Turned off with focus on it, a browser blurs it; happy-dom does not.
  await after(() => (collapse.click(), collapse.blur()));
  expect(document.activeElement).toBe(document.body);
});

it("hears the next key after ⌘G on a clicked layer", async () => {
  await pick("card", "note");
  await press("g", { code: "KeyG", metaKey: true });
  const [group] = api.current!.view().selected;
  await press("ArrowRight");
  expect(has(group)).toBe(true);
  await press("Delete");
  expect(has(group) || has("card")).toBe(false);
});

it("takes the keys back when an edit from elsewhere or a page switch removes what had them", async () => {
  await pick("card", "note");
  await after(() => change({ ...doc, elements: doc.elements.filter((l) => l.id !== "note") }));
  expect(document.activeElement).toBe(board());
  await after(() => row("card").focus());
  await press("Delete");
  expect(document.activeElement).toBe(board());
  await pick("title");
  await after(() => api.current!.setPage("q"));
  expect(document.activeElement).toBe(board());
});

it("leaves a row its focus when its layer hides", async () => {
  await pick("card");
  await after(() => row("card").focus());
  await after(() => api.current!.toggleHidden());
  expect(document.activeElement).toBe(row("card"));
});

it("hears the next key after a tool is pressed out of a text, but leaves a tool worked from the keyboard its focus", async () => {
  const hand = document.querySelector<HTMLElement>('[aria-label="Hand"]')!;
  const click = (detail: number) => after(() => (hand.focus(), void hand.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail }))));
  await editTitle();
  await click(1);
  expect(api.current!.view()).toMatchObject({ selected: ["title"], editing: null, tool: "hand" });
  await press("ArrowRight");
  expect(x("title")).toBe(1);
  await click(0);
  expect(document.activeElement).toBe(hand);
});

it("never takes focus from a field, nor back once a press has left the canvas", async () => {
  await editTitle();
  const field = document.querySelector("input")!;
  await pressPointer(field, () => field.focus());
  await after(() => change({ ...doc, elements: doc.elements.filter((l) => l.id !== "note") }));
  expect(document.activeElement).toBe(field);
  // Enter in a field blurs it; the next key must not land on the selected layer.
  await after(() => field.blur());
  expect(document.activeElement).toBe(document.body);

  await editTitle();
  const text = document.activeElement as HTMLElement;
  await pressPointer(document.querySelector("p")!, () => text.blur());
  await after(() => change({ ...doc, elements: doc.elements.filter((l) => l.id !== "card") }));
  expect(document.activeElement).toBe(document.body);
});

it("outlines the deepest layer while ⌘ is held, and not for a Mac's ⌃, which opens the menu", async () => {
  await pick("card", "note");
  await press("g", { code: "KeyG", metaKey: true });
  const [group] = api.current!.view().selected;
  await after(() => api.current!.fold(group, true));
  const outlined = () => [...document.querySelectorAll("[data-row][data-hovered]")].map((el) => el.getAttribute("data-row"));
  const hold = (key: string, type = "keydown") => after(() => void window.dispatchEvent(new KeyboardEvent(type, { key })));
  const over = (init: PointerEventInit) => after(() => api.current!.hover(new PointerEvent("pointerover", init), "card"));
  await over({});
  expect(outlined()).toEqual([group]);
  await hold("Control");
  expect(outlined()).toEqual([group]);
  await over({ ctrlKey: true });
  expect(outlined()).toEqual([group]);
  await hold("Meta");
  expect(outlined()).toEqual(["card"]);
  await hold("Meta", "keyup");
  expect(outlined()).toEqual([group]);
});
