// @vitest-environment happy-dom
import { afterEach, expect, expectTypeOf, it, vi } from "vitest";
import { createPreviewQueue } from "./previewQueue";
import { newLayer } from "../document";
import { drawFramePreview } from "./drawFramePreview";
import { renderPreview } from "./previewRender";

const size = { width: 120, height: 80 };
const png = new Blob(["source"], { type: "image/png" });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, "fonts");
  vi.useRealTimers();
});

function decoder() {
  const postMessage = vi.fn(), terminate = vi.fn();
  const worker = { postMessage, terminate, onmessage: (_event: { data: ImageBitmap }) => {}, onerror: () => {} };
  vi.stubGlobal("Worker", class { constructor() { return worker; } });
  return worker;
}

it("reads the adapter only when invoked and discards a capture that outlives its request", async () => {
  const worker = decoder();
  const controller = new AbortController();
  const capture = vi.fn(async () => png);
  const render = renderPreview(size, capture);
  expect(capture).not.toHaveBeenCalled();
  const result = render(controller.signal);
  controller.abort();
  expect(await result).toBeNull();
  expect(await render(controller.signal)).toBeNull();
  expect(capture).toHaveBeenCalledOnce();
  expect(worker.postMessage).not.toHaveBeenCalled();
});

it("passes raster captures to the worker at the requested size and releases it on completion", async () => {
  const worker = decoder();
  const result = renderPreview(size, () => png)(new AbortController().signal);
  await Promise.resolve();
  expect(worker.postMessage).toHaveBeenCalledWith({ source: png, ...size });
  const image = { ...size, close: vi.fn() };
  worker.onmessage({ data: image });
  expect(await result).toBe(image);
  expect(image.close).not.toHaveBeenCalled();
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it.each(["abort", "error", "timeout"])("stops a decoder on %s and leaves the frame live", async reason => {
  vi.useFakeTimers();
  const worker = decoder();
  const controller = new AbortController();
  const result = renderPreview(size, () => png)(controller.signal);
  await Promise.resolve();
  if (reason === "abort") controller.abort();
  if (reason === "error") worker.onerror();
  if (reason === "timeout") await vi.advanceTimersByTimeAsync(10_000);
  expect(await result).toBeNull();
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

function frame() {
  const element = document.createElement("div");
  element.className = "cs-layer";
  element.dataset.kind = "Frame";
  element.style.overflow = "hidden";
  return { element, width: 480, height: 320 };
}

function browser() {
  Object.defineProperty(document, "fonts", { configurable: true, value: Object.assign(new Set(), { status: "loaded" }) });
  vi.stubGlobal("SVGForeignObjectElement", class {});
  vi.stubGlobal("OffscreenCanvas", class {});
  const decode = vi.fn(async () => {});
  vi.stubGlobal("Image", class {
    decode = decode;
    removeAttribute() {}
  });
  return decode;
}

it("never serializes interactive layers, external paint or oversized trees", async () => {
  const decode = browser();
  const serialize = vi.spyOn(XMLSerializer.prototype, "serializeToString");
  for (const html of ['<iframe></iframe>', '<div data-kind="React"></div>', '<video></video>', '<span contenteditable></span>',
    '<div style="background: url(test.png)"></div>', '<div data-building></div>', '<div></div>'.repeat(1024)]) {
    const source = frame();
    source.element.innerHTML = html;
    const render = renderPreview(size, () => source);
    expect(await render(new AbortController().signal)).toBeNull();
  }
  expect(serialize).not.toHaveBeenCalled();
  expect(decode).not.toHaveBeenCalled();
});

it("keeps the original frame untouched and abandons a cancelled SVG decode before drawing", async () => {
  const decode = browser();
  const controller = new AbortController();
  decode.mockImplementationOnce(async () => controller.abort());
  const source = frame();
  source.element.textContent = "First < Last & Next";
  const before = source.element.outerHTML;
  const render = renderPreview(size, () => source);
  expect(await render(controller.signal)).toBeNull();
  expect(decode).toHaveBeenCalledOnce();
  expect(source.element.outerHTML).toBe(before);
});

it("queues HTML images at their natural size and releases them without changing the element", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestIdleCallback", undefined);
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 16));
  const spec = { key: "frame", revision: "a", priority: 0, ...size };
  const bytes = size.width * size.height * 4;
  const queue = createPreviewQueue<HTMLImageElement>({ maxBytes: bytes });
  const image = new Image(60, 40);
  Object.defineProperties(image, {
    naturalWidth: { value: size.width },
    naturalHeight: { value: size.height },
  });
  const before = image.outerHTML;
  const capture = vi.fn(async () => image);
  const pending = queue.request(spec, capture);
  expectTypeOf(pending).toEqualTypeOf<Promise<{ bitmap: HTMLImageElement; signal: AbortSignal } | null>>();
  expect(queue.request(spec, capture)).toBe(pending);
  await vi.runAllTimersAsync();
  const result = await pending;
  expect(result?.bitmap).toBe(image);
  expect(capture).toHaveBeenCalledOnce();
  expect(queue.stats().decodedBytes).toBe(bytes);

  const mismatch = queue.request({ ...spec, key: "other", width: 60, height: 40 }, capture);
  await vi.runAllTimersAsync();
  expect(await mismatch).toBeNull();
  expect(result?.signal.aborted).toBe(true);
  expect(image.outerHTML).toBe(before);
  expect(queue.stats()).toMatchObject({ decodedBytes: 0, reservedBytes: 0, peakBytes: bytes });
  queue.dispose();
});

it("keeps oversized frames live before cloning or decoding an editor preview", async () => {
  const { element, width, height } = frame();
  const source = { layer: newLayer("Frame", "p", null, 0, 0), width, height, revision: "a" };
  const render = () => drawFramePreview(element, source, { ...size, edge: size.width }, new AbortController().signal);
  const clone = vi.spyOn(element, "cloneNode");
  const decode = browser();
  document.body.append(element);
  try {
    element.innerHTML = "<div></div>".repeat(3300);
    await expect(render()).rejects.toThrow("Frame too large");
    expect(clone).not.toHaveBeenCalled();
    element.textContent = "x".repeat(1024 * 1024);
    await expect(render()).rejects.toThrow("Frame too large");
    expect(decode).not.toHaveBeenCalled();
  } finally {
    element.remove();
  }
});
