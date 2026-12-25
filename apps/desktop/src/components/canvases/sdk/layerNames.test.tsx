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
  pages: [{ id: "p", name: "Page", background: "#fff" }, { id: "q", name: "Other", background: "#fff" }],
  tokens: [],
  elements: [make("screen", "Frame"), make("card", "Frame", { parent: "screen" }), make("title", "Text", { parent: "card" }), make("other", "Frame"), make("note", "Rectangle", { locked: true })],
};
const file = { project: "/p", folder: "", name: "Demo" };
const api = { current: null as CanvasSdkApi | null };
let doc: Document, steps: number, lock: (on: boolean) => void, change: (next: Document) => void, list: (on: boolean) => void, unmount: () => Promise<void>;

function Editor() {
  const [shown, setShown] = useState(start);
  const [locked, setLocked] = useState(false);
  const [listed, setListed] = useState(true);
  doc = shown;
  change = setShown;
  list = setListed;
  lock = setLocked;
  return (
    <TooltipProvider>
      <EditorRoot className="ce-editor" tabIndex={-1} apiRef={api} document={shown} locked={locked} onDocumentChange={(next) => (steps++, setShown(next), true)}>
        {listed && <EditorNav />}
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
  await type("  Second screen ");
  expect(await press("Enter")).toBe(false);
  expect([nameOf("other"), steps, field()]).toEqual(["Second screen", 1, null]);
  await rename("other");
  await type("Nope");
  await press("Escape");
  await rename("other");
  await type("   ");
  await press("Enter");
  expect([nameOf("other"), steps, field()]).toEqual(["Second screen", 1, null]);
});

it("keeps the name on a press elsewhere, and leaves an unchanged one alone", async () => {
  await rename("note");
  await type("Pinned note");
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
  await type("Heading");
  await press("Enter");
  expect([nameOf("title"), document.activeElement]).toEqual(["Heading", board()]);
});

const names = () => [...document.querySelectorAll(".cs-row")].map((r) => r.getAttribute("data-row") + (r.classList.contains("cs-around") ? "*" : ""));
const fill = (input: HTMLInputElement, text: string) => after(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const search = (text: string) => fill(document.querySelector<HTMLInputElement>(".cs-tree-search")!, text);
/** Types a whole name into the open field, as the browser tells of it. */
const type = (text: string) => fill(field()!, text);

it("searches by name, keeps the frames round each match, and clears with Escape", async () => {
  expect(names()).toEqual(["screen", "other", "note"]);
  await after(() => document.querySelector<HTMLElement>('button[aria-label="Search layers"]')!.click());
  await search(" TIT");
  expect(names()).toEqual(["screen*", "card*", "title"]);
  await search("r");
  expect(names()).toEqual(["screen", "card", "other"]);
  await search("zebra");
  expect([names(), document.querySelector(".cs-none")?.textContent]).toEqual([[], "No layer has that in its name."]);
  await search("tit");
  await after(() => api.current!.press(new PointerEvent("pointerdown"), "title"));
  expect(await press("Escape")).toBe(false);
  // The list is whole again, with the layer found still selected and its row open to see.
  expect(names()).toEqual(["screen", "card", "title", "other", "note"]);
  expect([document.querySelector(".cs-tree-search"), document.activeElement, api.current!.view().selected]).toEqual([null, board(), ["title"]]);
});

it("takes only what a search found with ⌘A in the list, and drags nothing meanwhile", async () => {
  await after(() => api.current!.search("o"));
  expect(names()).toEqual(["other", "note"]);
  await after(() => row("other").focus());
  await press("a", { ctrlKey: true });
  expect(api.current!.view().selected).toEqual(["other"]);
  const carry = async () => {
    for (const key of [" ", "ArrowDown", " "]) await press(key);
  };
  const order = () => doc.elements.map((l) => l.id).join();
  const before = order();
  await carry();
  expect(order()).toBe(before);
  await after(() => api.current!.search(null));
  await after(() => row("other").focus());
  await carry();
  expect(order()).not.toBe(before);
});

it("leaves ⌘R to the app with nothing selected, and closes the field when an agent takes the canvas", async () => {
  await after(() => board().focus());
  expect(await press("r", { ctrlKey: true, code: "KeyR" })).toBe(true);
  await rename("other");
  await type("Half typed");
  await after(() => lock(true));
  expect([field(), nameOf("other")]).toEqual([null, "other"]);
  await rename("other");
  expect(field()).toBeNull();
});

it("changes nothing when the field is opened and closed, whatever the name holds", async () => {
  await after(() => change({ ...doc, elements: doc.elements.map((l) => (l.id === "other" ? { ...l, name: " Two\nlines  " } : l)) }));
  for (const close of [() => press("Enter"), () => after(() => field()!.blur()), () => press("Escape")]) {
    await rename("other");
    await close();
  }
  await rename("other");
  const shown = field()!.value;
  await type("Typed");
  await type(shown);
  await press("Enter");
  expect([steps, nameOf("other")]).toEqual([0, " Two\nlines  "]);
});

it("keeps the field while its row is far from the rows drawn, and its name on a press elsewhere", async () => {
  const many = Array.from({ length: 150 }, (_, i) => make("n" + i, "Rectangle"));
  await after(() => change({ ...doc, elements: [...doc.elements, ...many] }));
  expect(row("n140")).toBeNull();
  await after(() => api.current!.rename("n140"));
  expect(document.activeElement).toBe(field());
  // The spacers stand in for every row but the ones drawn, the far one included.
  const height = [...document.querySelectorAll<HTMLElement>(".cs-rows > [aria-hidden]")].reduce((sum, el) => sum + parseFloat(el.style.height), 0);
  expect(height / 26 + document.querySelectorAll(".cs-row").length).toBe(153);
  await type("Far away");
  await after(() => board().focus());
  expect([nameOf("n140"), field()]).toEqual(["Far away", null]);
});

it("keeps the name when the field goes with its page or with the whole list", async () => {
  await rename("other");
  await type("Before the page");
  await after(() => api.current!.setPage("q"));
  expect(nameOf("other")).toBe("Before the page");
  await after(() => api.current!.setPage("p"));
  await rename("other");
  await type("Before the theme");
  await after(() => list(false));
  expect([nameOf("other"), steps]).toEqual(["Before the theme", 2]);
});

it("ends a search that hides the layer to rename, and keeps one that shows it", async () => {
  await after(() => api.current!.search("note"));
  await after(() => api.current!.select(["title"]));
  await after(() => board().focus());
  await press("r", { ctrlKey: true, code: "KeyR" });
  expect([document.querySelector(".cs-tree-search"), field()?.value, document.activeElement]).toEqual([null, "title", field()]);
  await press("Escape");
  await after(() => api.current!.search("tit"));
  await after(() => api.current!.rename("title"));
  expect([!!document.querySelector(".cs-tree-search"), field()?.value]).toEqual([true, "title"]);
});

it("leaves the key that ends a composed word to the input method, in both fields", async () => {
  await rename("other");
  await type("二つ目");
  // Safari says the composing is over by then, and marks the key with 229 alone.
  await press("Enter", { keyCode: 229 } as KeyboardEventInit);
  await press("Escape", { keyCode: 229 } as KeyboardEventInit);
  expect([field()?.value, steps]).toEqual(["二つ目", 0]);
  await press("Enter");
  expect(nameOf("other")).toBe("二つ目");
  await after(() => api.current!.search("二"));
  await after(() => document.querySelector<HTMLElement>(".cs-tree-search")!.focus());
  await press("Escape", { keyCode: 229 } as KeyboardEventInit);
  expect(document.querySelector<HTMLInputElement>(".cs-tree-search")?.value).toBe("二");
});

it("names the layer on its lock", () => {
  const label = (id: string) => row(id).querySelector("[data-lock]")!.getAttribute("aria-label");
  expect([label("note"), label("other")]).toEqual(["Unlock note", "Lock other"]);
});

it("saves text being typed when its lock arrives, onto the document that brought it", async () => {
  await after(() => api.current!.select(["title"]));
  await after(() => api.current!.edit("title"));
  const text = document.activeElement as HTMLElement;
  expect(text.isContentEditable).toBe(true);
  text.textContent = "Typed so far";
  text.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await after(() => change({ ...doc, elements: doc.elements.map((l) => (l.id === "card" ? { ...l, locked: true, x: 7 } : l)) }));
  const at = (id: string) => doc.elements.find((l) => l.id === id)!;
  expect([at("title").text, at("card").locked, at("card").x, api.current!.view().editing]).toEqual(["Typed so far", true, 7, null]);
});
