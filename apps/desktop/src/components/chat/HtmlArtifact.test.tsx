// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { saveHtmlArtifact } from "@/lib/chatArtifact";
import { TooltipProvider } from "../ui/tooltip";
import HtmlArtifact from "./HtmlArtifact";
import { ARTIFACT_CSP, DEFAULT_ARTIFACT_HEIGHT, MAX_ARTIFACT_CHARS, MAX_ARTIFACT_HEIGHT } from "./htmlArtifactDocument";

vi.mock("@/lib/chatArtifact", () => ({ saveHtmlArtifact: vi.fn() }));

const CHART = '<div data-chart-marker="1">chart</div><script>window.chartRan = true</script>';
let root: ReturnType<typeof createRoot>;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

async function show(props: Partial<Parameters<typeof HtmlArtifact>[0]> = {}) {
  await act(async () => root.render(<TooltipProvider><HtmlArtifact html={CHART} title="Revenue" {...props}/></TooltipProvider>));
}
const frame = () => document.querySelector("iframe");
const button = (name: string) => [...document.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === name || b.textContent === name);
async function click(name: string) {
  expect(button(name), name).toBeDefined();
  await act(async () => button(name)!.click());
}
async function fromFrame(data: unknown, source: unknown = frame()!.contentWindow) {
  await act(async () => window.dispatchEvent(new MessageEvent("message", { data, source: source as Window })));
}

it("runs the visual in an opaque, scripts-only frame and never in the app's DOM", async () => {
  await show();
  const iframe = frame()!;
  expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
  expect(iframe.getAttribute("referrerpolicy")).toBe("no-referrer");
  expect(iframe.getAttribute("title")).toBe("Revenue");
  const shell = iframe.getAttribute("srcdoc")!;
  expect(shell).toContain(`content="${ARTIFACT_CSP}"`);
  expect(shell).toContain(JSON.stringify(JSON.stringify(CHART).replace(/</g, "\\u003c")).slice(1, -1));
  expect(shell).not.toContain(CHART);
  expect(document.querySelector("[data-chart-marker]")).toBeNull();
  expect(document.querySelector("script")).toBeNull();
  expect((window as { chartRan?: boolean }).chartRan).toBeUndefined();
  expect(document.querySelector("figure")?.getAttribute("aria-label")).toBe("Revenue");
});

it("sizes the frame from validated messages sent by its own window alone", async () => {
  await show();
  expect(frame()!.style.height).toBe(`${DEFAULT_ARTIFACT_HEIGHT}px`);
  await fromFrame({ carbonArtifact: true, type: "size", height: 180 });
  expect(frame()!.style.height).toBe("180px");
  await fromFrame({ carbonArtifact: true, type: "size", height: 1e7 });
  expect(frame()!.style.height).toBe(`${MAX_ARTIFACT_HEIGHT}px`);
  await fromFrame({ carbonArtifact: true, type: "size", height: 400 }, window);
  await fromFrame({ carbonArtifact: true, type: "size", height: "400" });
  await fromFrame({ type: "size", height: 400 });
  expect(frame()!.style.height).toBe(`${MAX_ARTIFACT_HEIGHT}px`);
});

it("sends the current theme when the frame is ready, and only colours", async () => {
  await show();
  const post = vi.spyOn(frame()!.contentWindow!, "postMessage");
  await fromFrame({ carbonArtifact: true, type: "ready" });
  expect(post).toHaveBeenCalledOnce();
  const [message, origin] = post.mock.calls[0] as unknown as [{ type: string; theme: { scheme: string; colors: object } }, string];
  expect(origin).toBe("*");
  expect(message.type).toBe("theme");
  expect(Object.keys(message.theme.colors)).toEqual(["background", "foreground", "muted-foreground", "border", "primary"]);
});

it("stops a frame that leaves its document, and can run it again", async () => {
  await show();
  await fromFrame({ carbonArtifact: true, type: "leaving" });
  expect(frame()).toBeNull();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("tried to open another page");
  await click("Run again");
  expect(frame()?.getAttribute("sandbox")).toBe("allow-scripts");
});

it("treats a second load as a navigation", async () => {
  await show();
  const iframe = frame()!;
  // happy-dom loads the srcdoc itself, which is the first load.
  await act(() => new Promise(resolve => setTimeout(resolve, 0)));
  expect(frame()).toBe(iframe);
  await act(async () => iframe.dispatchEvent(new Event("load")));
  expect(frame()).toBeNull();
});

it("says a muted script error happened without inventing a message", async () => {
  await show();
  await fromFrame({ carbonArtifact: true, type: "error", message: "" });
  expect(document.querySelector("figure")!.textContent).toContain("The visual hit a script error.");
});

it("shows script errors, blocked requests and links as text", async () => {
  await show();
  await fromFrame({ carbonArtifact: true, type: "error", message: "<b>boom</b>" });
  await fromFrame({ carbonArtifact: true, type: "blocked", directive: "connect-src" });
  await fromFrame({ carbonArtifact: true, type: "link" });
  const text = document.querySelector("figure")!.textContent!;
  expect(text).toContain("The visual hit an error: <b>boom</b>");
  expect(text).toContain("Carbon blocked an external request");
  expect(text).toContain("Links don't open");
  expect(document.querySelector("figure b")).toBeNull();
});

it("toggles the source as plain text and copies it", async () => {
  const write = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: write } });
  await show();
  const original = frame();
  await click("Show source");
  expect(frame()?.parentElement?.closest("[hidden]")).toBeTruthy();
  expect(document.querySelector("pre")?.textContent).toBe(CHART);
  expect(document.querySelector("[data-chart-marker]")).toBeNull();
  await click("Copy source");
  expect(write).toHaveBeenCalledWith(CHART);
  expect(button("Copied")).toBeDefined();
  await click("Show visual");
  expect(frame()).toBe(original);
  vi.unstubAllGlobals();
});

it("exports the visual's own offline document under its title", async () => {
  vi.mocked(saveHtmlArtifact).mockResolvedValue(undefined);
  await show();
  await click("Export HTML");
  const [title, exported] = vi.mocked(saveHtmlArtifact).mock.calls[0];
  expect(title).toBe("Revenue");
  expect(exported).toContain(`content="${ARTIFACT_CSP}"`);
  expect(exported).toContain("html{background:Canvas}");
  expect(exported).toContain(JSON.stringify(JSON.stringify(CHART).replace(/</g, "\\u003c")).slice(1, -1));
  expect(exported).not.toContain(CHART);
  expect(document.querySelector('[role="status"]')?.textContent).toBe("");
});

it("names a failed export, and clears it on the next try", async () => {
  vi.mocked(saveHtmlArtifact).mockRejectedValueOnce(new Error("disk full")).mockResolvedValueOnce(undefined);
  await show();
  await click("Export HTML");
  expect(document.querySelector('[role="status"]')?.textContent).toContain("Couldn't export: disk full");
  await click("Export HTML");
  expect(document.querySelector('[role="status"]')?.textContent).toBe("");
});

it("saves to Spaces once, showing busy and then saved", async () => {
  let finish!: () => void;
  const onSave = vi.fn(() => new Promise<void>(resolve => (finish = resolve)));
  await show({ onSave });
  await click("Save to Spaces");
  expect(button("Saving to Spaces…")?.getAttribute("aria-busy")).toBe("true");
  await click("Saving to Spaces…");
  expect(onSave).toHaveBeenCalledOnce();
  await act(async () => finish());
  expect(button("Saved to Spaces")?.getAttribute("aria-disabled")).toBe("true");
  await click("Saved to Spaces");
  expect(onSave).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="status"]')?.textContent).toContain("Saved to Spaces");
});

it("lets a failed save be tried again", async () => {
  const onSave = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(undefined);
  await show({ onSave });
  await click("Save to Spaces");
  expect(document.querySelector('[role="status"]')?.textContent).toContain("Couldn't save to Spaces: offline");
  await click("Couldn't save: offline");
  expect(onSave).toHaveBeenCalledTimes(2);
  expect(button("Saved to Spaces")).toBeDefined();
});

it("has no Save to Spaces without a callback", async () => {
  await show();
  expect(button("Save to Spaces")).toBeUndefined();
});

it("does not run an empty or oversized visual", async () => {
  await show({ html: "  " });
  expect(frame()).toBeNull();
  expect(document.body.textContent).toContain("empty");
  await show({ html: "x".repeat(MAX_ARTIFACT_CHARS + 1) });
  expect(frame()).toBeNull();
  expect(button("Expand")).toBeUndefined();
  expect(document.body.textContent).toContain("too large");
});

it("expands into a dialog whose frame closes it on Escape", async () => {
  await show();
  await click("Expand");
  const frames = [...document.querySelectorAll("iframe")];
  expect(frames).toHaveLength(2);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Revenue");
  await fromFrame({ carbonArtifact: true, type: "escape" }, frames[1].contentWindow);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
