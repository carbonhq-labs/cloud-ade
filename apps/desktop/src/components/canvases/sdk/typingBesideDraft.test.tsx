// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { invoke } from "@/lib/transport";
import { canvasContent, newLayer, readDocument, type Document, type Layer } from "../document";
import { mergeDraft } from "../draftMerge";
import { openCanvasDocument, releaseParkedCanvases } from "../useCanvasDocument";
import { CanvasEditor } from "./CanvasEditor";
import type { CanvasSdkApi } from "./parts";

vi.mock("virtual:react-frame-runtime", () => ({ runtime: "", tailwind: "" }));
vi.mock("@/lib/platform", async (real) => ({ ...(await real<object>()), IS_MAC: true }));
vi.mock("@/lib/servers", async (real) => ({ ...(await real<object>()), watchDocs: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/transport", async (real) => ({ ...(await real<object>()), invoke: vi.fn(), listen: vi.fn(async () => () => {}) }));

const make = (id: string, kind: Layer["kind"], more: Partial<Layer> = {}): Layer => ({ ...newLayer(kind, "p", null, 0, 0), id, name: id, ...more });
const start: Document = {
  version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [],
  elements: [make("title", "Text", { text: "Hello" }), make("note", "Text", { text: "Note" }), make("card", "Rectangle")],
};
let file: { project: string; folder: string; name: string };
let disk: string, draft: { base: string; content: string; waiting?: string } | null, unmount: () => Promise<void>;
const api = { current: null as CanvasSdkApi | null };
let canvases = 0;

/** What the server does with a draft whose file moved on. */
const rebase = () => {
  if (draft && draft.base !== disk)
    draft = { ...draft, base: disk, content: canvasContent(mergeDraft(readDocument(draft.base), readDocument(draft.content), readDocument(disk))) };
};
const text = (raw: string, id: string) => readDocument(raw).elements.find((l) => l.id === id)?.text;
const session = () => openCanvasDocument(file);
const settle = (ms = 20) => act(async () => void (await new Promise((done) => setTimeout(done, ms))));
/** An agent's `preview layer text`, and the board hearing of it. */
const drafts = async (id: string, said: string) => {
  rebase();
  const from = readDocument(draft?.content ?? disk);
  draft = { base: disk, content: canvasContent({ ...from, elements: from.elements.map((l) => (l.id === id ? { ...l, text: said } : l)) }) };
  await act(async () => void (await session().load(true)));
};
const typeIn = async (id: string, said: string) => {
  await act(async () => api.current!.select([id]));
  await act(async () => api.current!.edit(id));
  await settle();
  const el = document.activeElement as HTMLElement;
  expect(el.isContentEditable && !!el.closest(`[data-layer="${id}"]`)).toBe(true);
  el.textContent = said;
  await act(async () => void el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: said })));
};
/** Backspace as a person goes on pressing it: to whatever has focus once the typing is cut short. */
const backspace = async () => {
  for (let i = 0; i < 3; i++) {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
    await settle();
  }
};
const press = async (label: string) => {
  const button = [...document.querySelectorAll("button")].find((b) => b.textContent === label)!;
  await act(async () => {
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    (document.activeElement as HTMLElement).blur();
    button.focus();
    button.click();
  });
  await settle(350);
};
const layers = () => (session().get().preview ?? session().get().doc)!.elements.map((l) => l.id);

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  file = { project: "/studio", folder: "", name: "typing " + ++canvases };
  disk = canvasContent(start);
  draft = null;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "read_canvas_document") {
      rebase();
      return draft && args?.includePreview ? { content: disk, preview: draft.content, owner: "agent", waiting: draft.waiting, merges: true } : disk;
    }
    if (command === "save_canvas_document") {
      if (args?.previous !== disk) throw Error("Canvas changed on disk");
      return void (disk = String(args.content));
    }
    if (command === "stop_canvas_draft") return void (draft = { ...draft!, waiting: "stopped" });
    if (command === "settle_canvas_draft") {
      rebase();
      if (args?.keep) disk = draft!.content;
      return void (draft = null);
    }
    return command === "list_session_index_items" ? [] : null;
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <TooltipProvider><CanvasEditor file={file} projects={[]} collapsed={false} apiRef={api} rememberView={false} /></TooltipProvider>,
  ));
  await settle(50);
  unmount = () => act(async () => root.unmount());
});
afterEach(async () => {
  await unmount();
  releaseParkedCanvases();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("saves what was typed in a text before a draft takes it, and the next Backspace deletes nothing", async () => {
  await typeIn("title", "Typed by me");
  await drafts("title", "Drafted");
  await backspace();
  await settle(350);
  expect(text(disk, "title")).toBe("Typed by me");
  expect(session().get().doc!.elements.find((l) => l.id === "title")!.text).toBe("Typed by me");
  // The board shows the draft, whose value it is where both changed one, and holds the text.
  expect(session().get().preview!.elements.find((l) => l.id === "title")!.text).toBe("Drafted");
  expect(api.current!.view().editing).toBeNull();
  expect(api.current!.holds(["title"])).toBe(true);
  expect(layers()).toEqual(["title", "note", "card"]);
  expect(session().get().conflict).toBe(false);
});

it("saves it onto a file that changed in the same moment", async () => {
  await typeIn("title", "Typed by me");
  const now = readDocument(disk);
  disk = canvasContent({ ...now, elements: now.elements.map((l) => (l.id === "card" ? { ...l, x: 44 } : l)) });
  await drafts("title", "Drafted");
  await settle(350);
  expect(session().get().conflict).toBe(false);
  expect(text(disk, "title")).toBe("Typed by me");
  expect(readDocument(disk).elements.find((l) => l.id === "card")!.x).toBe(44);
  expect(session().get().preview!.elements.find((l) => l.id === "title")!.text).toBe("Drafted");
});

it("leaves typing alone in a text the draft does not hold", async () => {
  await typeIn("note", "Still typing");
  await drafts("title", "Drafted");
  await settle(300);
  expect(api.current!.view().editing).toBe("note");
  expect(document.activeElement?.textContent).toBe("Still typing");
});

for (const answer of ["Stop", "Keep", "Discard"])
  it(`saves what was typed when ${answer} is pressed, and the next Backspace deletes nothing`, async () => {
    await drafts("title", "Drafted");
    if (answer !== "Stop") await press("Stop");
    await typeIn("note", "Typed by me");
    await press(answer);
    await backspace();
    await settle(350);
    expect(text(disk, "note")).toBe("Typed by me");
    expect(text(disk, "title")).toBe(answer === "Keep" ? "Drafted" : "Hello");
    expect(layers()).toEqual(["title", "note", "card"]);
    expect(session().get().conflict).toBe(false);
  });
