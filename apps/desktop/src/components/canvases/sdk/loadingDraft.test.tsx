// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { invoke } from "@/lib/transport";
import { canvasContent, newLayer, type Document } from "../document";
import { openCanvasDocument, releaseParkedCanvases } from "../useCanvasDocument";
import { CanvasEditor } from "./CanvasEditor";
import type { CanvasSdkApi } from "./parts";

const parts = vi.hoisted(() => new Map<string, (request: unknown) => unknown>());
vi.mock("virtual:react-frame-runtime", () => ({ runtime: "", tailwind: "" }));
vi.mock("@/lib/servers", async (real) => ({ ...(await real<object>()), watchDocs: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/transport", async (real) => ({ ...(await real<object>()), invoke: vi.fn(), listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/canvasWindow", async (real) => ({
  ...(await real<object>()),
  useCanvasWindowPart: (part: string, handler: (request: unknown) => unknown) => void parts.set(part, handler),
}));

const canvas = (name: string) => canvasContent({
  version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [],
  elements: [{ ...newLayer("Rectangle", "p", null, 0, 0), id: "card", name, effects: [] }],
} as Document);
const file = { project: "/studio", folder: "", name: "loading" };
const api = { current: null as CanvasSdkApi | null };
let reads: { answer: () => void; fail: () => void }[], unmount: () => Promise<void>;
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 20))));
const view = async (args: object) => parts.get("editor")!({ command: { group: "view", args } });
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === label);
const loading = () => document.querySelector("[data-testid=canvas-draft-loading]");

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  reads = [];
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command !== "read_canvas_document") return command === "list_session_index_items" ? [] : null;
    if (args?.joinLater) return { content: canvas("saved"), owner: "agent", joining: true };
    await new Promise<void>((answer, fail) => reads.push({ answer, fail: () => fail(Error("The server went away.")) }));
    return { content: canvas("saved"), preview: canvas("drafted"), owner: "agent", merges: true };
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <TooltipProvider><CanvasEditor file={file} projects={[]} collapsed={false} apiRef={api} rememberView={false} /></TooltipProvider>,
  ));
  await settle();
  unmount = () => act(async () => root.unmount());
});
afterEach(async () => {
  for (const read of reads) read.answer();
  await settle();
  await unmount();
  releaseParkedCanvases();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("loads the draft again when asked to, after it failed", async () => {
  expect(loading()).not.toBeNull();
  await act(async () => reads[0].fail());
  await settle();
  expect(document.body.textContent).toContain("The server went away.");
  expect(button("Retry save")).toBeUndefined();
  await act(async () => button("Load the draft again")!.click());
  await settle();
  expect(reads).toHaveLength(2);
  expect(loading()).not.toBeNull();
  await act(async () => reads[1].answer());
  await settle();
  expect(loading()).toBeNull();
  expect(openCanvasDocument(file).get()).toMatchObject({ joining: false, error: "", preview: { elements: [{ name: "drafted" }] } });
});

it("tells an agent that the draft is still loading, where it would do nothing", async () => {
  for (const args of [{ op: "tool", tool: "Rectangle" }, { op: "undo" }, { op: "redo" }, { op: "keep-mine" }])
    await expect(view(args), args.op).rejects.toThrow("draft on this canvas is still loading");
  await act(async () => view({ op: "tool", tool: "Hand" }));
  expect(api.current!.view().tool).toBe("hand");
  await act(async () => reads[0].answer());
  await settle();
  await act(async () => view({ op: "tool", tool: "Rectangle" }));
  expect(api.current!.view().tool).toBe("Rectangle");
});
