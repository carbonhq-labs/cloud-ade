// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { newLayer, type Document } from "../document";
import { EditorRoot, EditorStage, type CanvasSdkApi } from "./parts";
import { captureBoard } from "./captureBoard";
import { framePreviewAdapters } from "./useFramePreviews";
import { drawFramePreview } from "./drawFramePreview";

vi.mock("virtual:react-frame-runtime", () => ({ runtime: "", tailwind: "" }));
vi.mock("./drawFramePreview", () => ({ drawFramePreview: vi.fn() }));
const snapshot = vi.hoisted(() => vi.fn());
vi.mock("html2canvas-pro", () => ({ default: snapshot }));

const frame = newLayer("Frame", "p", null, 0, 0);
const text = newLayer("Text", "p", frame.id, 0, 0);
const initial: Document = { version: 1, pages: [{ id: "p", name: "One", background: "#fff" }], elements: [frame, text], tokens: [] };
const ref = { current: null as CanvasSdkApi | null };
const image = (width = 64, height = 51) => Object.defineProperties(Object.assign(new Image(), { src: "/preview.png" }), {
  naturalWidth: { value: width }, naturalHeight: { value: height },
});
const current = () => document.querySelector<HTMLElement>(".cs-layers > [data-layer]")!;
const api = () => ref.current!;
let root: ReturnType<typeof createRoot>;
const show = (doc: Document) => act(async () => root.render(
  <TooltipProvider>
    <EditorRoot document={doc} apiRef={ref} onDocumentChange={() => true}>
      <EditorStage file={{ project: "/p", folder: "", name: "Frames" }} history={{ undo: false, redo: false }} />
    </EditorRoot>
  </TooltipProvider>,
));
const zoom = (zoom: number) => act(async () => { api().viewport.setViewport({ x: 0, y: 0, zoom }); });
const advance = (n = 300) => act(async () => { await vi.advanceTimersByTimeAsync(n); });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestIdleCallback", (run: () => void) => setTimeout(run, 1));
  vi.stubGlobal("cancelIdleCallback", clearTimeout);
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 16));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 800, 600));
  vi.mocked(drawFramePreview).mockResolvedValue(image());
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await show(initial);
  await zoom(0.1);
  await advance(220);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("restores a deep first press without hover, then keeps selection, text and focus across zoom", async () => {
  expect(current().textContent).toBe(text.text);
  await advance();
  const shell = current();
  expect(shell.hasAttribute("data-preview")).toBe(true);
  vi.spyOn(document, "elementFromPoint").mockImplementation(() => shell.querySelector(".cs-text"));
  await act(async () => {
    shell.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, bubbles: true, cancelable: true, metaKey: true }));
    shell.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, button: 0, bubbles: true }));
  });
  expect(api().view().selected).toEqual([text.id]);
  expect(current()).toBe(shell);
  await act(async () => { api().edit(text.id); });
  const field = document.activeElement!;
  expect(field.classList.contains("cs-text")).toBe(true);
  field.textContent = "First input";
  field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  await zoom(1);
  await advance();
  await zoom(0.1);
  await advance(220);
  expect(document.activeElement).toBe(field);
  expect(field.textContent).toBe("First input");
  expect(api().view().selected).toEqual([text.id]);
});

it("rejects late renders, refreshes after edits and undo, and honors agent activity", async () => {
  let complete!: (result: HTMLImageElement) => void;
  vi.mocked(drawFramePreview).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  await advance();
  const changed = { ...initial, elements: [frame, { ...text, text: "Replaced" }] };
  await show(changed);
  await act(async () => complete(image()));
  expect(current().textContent).toBe("Replaced");
  await advance();
  expect(current().hasAttribute("data-preview")).toBe(true);
  await show(initial);
  expect(current().textContent).toBe(text.text);
  await advance();
  expect(current().hasAttribute("data-preview")).toBe(true);
  await act(async () => api().agent.arrive([text.id]));
  expect(current().textContent).toBe(text.text);
  await act(async () => api().agent.done([text.id]));
  expect(current().hasAttribute("data-preview")).toBe(true);
  await act(async () => api().agent.target(text.id));
  expect(current().textContent).toBe(text.text);
  await act(async () => api().agent.stop());
  await act(async () => api().select([text.id]));
  expect(current().textContent).toBe(text.text);
  await act(async () => api().select([]));
  expect(current().hasAttribute("data-preview")).toBe(true);
  await zoom(1);
  await advance();
  expect(current().textContent).toBe(text.text);
});

it("leaves live content on failure and sends pixel dimensions to the queue", async () => {
  vi.mocked(drawFramePreview).mockRejectedValue(new Error("No canvas"));
  await show({ ...initial, elements: [frame, { ...text, text: "Changed" }] });
  await advance();
  expect(drawFramePreview).toHaveBeenCalledWith(current(), expect.anything(), expect.objectContaining({ key: frame.id, width: 64, height: 51 }), expect.any(AbortSignal), undefined);
  expect(current().textContent).toBe("Changed");
});

it("rebuilds the whole frame for capture and leaves the saved document alone", async () => {
  const before = JSON.stringify(initial);
  await advance();
  expect(current().hasAttribute("data-preview")).toBe(true);
  const draw = vi.fn(() => <div data-layer={frame.id}><span>{text.text}</span></div>);
  snapshot.mockImplementationOnce((surface: HTMLElement) => {
    expect(surface.querySelector("[data-preview]")).toBeNull();
    expect(surface.textContent).toBe(text.text);
    throw Error("stop after inspecting the capture surface");
  });
  await act(async () => {
    await expect(captureBoard([frame], draw, document.querySelector(".cs-board")!,
      { x: 0, y: 0, zoom: 1 }, initial.pages[0], { x: 0, y: 0, width: 375, height: 300 }))
      .rejects.toThrow("stop after inspecting");
  });
  expect(draw).toHaveBeenCalledWith([frame]);
  expect(JSON.stringify(initial)).toBe(before);
});

it("keeps the previous preview until the new pixel size is ready, then returns to live layers", async () => {
  const first = Object.assign(image(), { src: "/small.png" });
  vi.mocked(drawFramePreview).mockResolvedValueOnce(first);
  await advance();
  const src = () => current().querySelector("img")?.getAttribute("src");
  expect(src()).toBe(first.src);
  let complete!: (result: HTMLImageElement) => void;
  vi.mocked(drawFramePreview).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  await zoom(0.25);
  await advance(220);
  await advance();
  expect(src()).toBe(first.src);
  expect(drawFramePreview).toHaveBeenLastCalledWith(current(), expect.anything(),
    expect.objectContaining({ width: 96, height: 77 }), expect.any(AbortSignal), first);
  const sharp = Object.assign(image(96, 77), { src: "/sharp.png" });
  await act(async () => complete(sharp));
  await advance();
  expect(src()).toBe(sharp.src);
  await zoom(1);
  await advance();
  expect(current().textContent).toBe(text.text);
});

it("cancels the previous page's in-flight capture even if it finishes after the switch", async () => {
  const other = newLayer("Frame", "second", null, 0, 0);
  const child = newLayer("Text", "second", other.id, 0, 0);
  const pages = [...initial.pages, { id: "second", name: "Two", background: "#fff" }];
  await show({ ...initial, pages, elements: [...initial.elements, other, { ...child, text: "Other page" }] });
  let complete!: (result: HTMLImageElement) => void;
  vi.mocked(drawFramePreview).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  await advance();
  const signal = vi.mocked(drawFramePreview).mock.calls[0][3];
  expect(signal.aborted).toBe(false);
  await act(async () => api().setPage("second"));
  expect(signal.aborted).toBe(true);
  await act(async () => complete(image()));
  expect(current().textContent).toBe("Other page");
  expect(current().hasAttribute("data-preview")).toBe(false);
});

it("refreshes the short side even when the longest edge stays the same", async () => {
  const first = Object.assign(image(), { src: "/first.png" });
  vi.mocked(drawFramePreview).mockResolvedValueOnce(first);
  await advance();
  const next = Object.assign(image(64, 50), { src: "/next.png" });
  vi.spyOn(framePreviewAdapters, "resolution").mockReturnValue({ edge: 64, width: 64, height: 50 });
  vi.mocked(drawFramePreview).mockResolvedValueOnce(next);
  await zoom(0.15);
  await advance(220);
  expect(current().querySelector("img")?.src).toBe(first.src);
  await advance();
  expect(current().querySelector("img")?.src).toBe(next.src);
});

it("evicts an inactive cached image before any of the current preview targets at the byte limit", async () => {
  const frames = Array.from({ length: 5 }, (_, i) => newLayer("Frame", "p", null, i * 500, 0));
  const layers = frames.flatMap((f, i) => [f, { ...newLayer("Text", "p", f.id, 0, 0), text: String(i) }]);
  vi.spyOn(framePreviewAdapters, "resolution").mockReturnValue({ edge: 2048, width: 2048, height: 2048 });
  vi.mocked(drawFramePreview).mockResolvedValue(image(2048, 2048));
  await show({ ...initial, elements: layers });
  await advance();
  const shown = () => frames.map(f => !!api().element(f.id)?.hasAttribute("data-preview"));
  expect(shown()).toEqual([true, true, true, true, false]);
  await act(async () => api().select([frames[0].id]));
  await advance();
  expect(shown()).toEqual([false, true, true, true, true]);
});

it("finds a nested drop target without a preceding pointer move or press", async () => {
  const inner = newLayer("Frame", "p", frame.id, 12, 20);
  await show({ ...initial, elements: [frame, inner] });
  await advance();
  const shell = current();
  expect(shell.hasAttribute("data-preview")).toBe(true);
  const original = document.elementsFromPoint;
  document.elementsFromPoint = () => {
    const child = shell.querySelector("[data-layer]");
    return child ? [child, shell] : [shell];
  };
  const board = document.querySelector(".cs-board")!;
  try {
    await act(async () => {
      expect(api().hostsAt(board, 4, 5)).toEqual([inner.id, frame.id]);
    });
  } finally {
    document.elementsFromPoint = original;
  }
});
