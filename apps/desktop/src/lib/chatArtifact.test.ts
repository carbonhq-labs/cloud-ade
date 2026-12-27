import { afterEach, expect, it, vi } from "vitest";
import { saveArtifactPage, saveHtmlArtifact } from "./chatArtifact";
import { artifactPageSource } from "./pageMarkdown";
import { setPageOpener } from "./pages";
import { forgetSessionServer, noteSession } from "./transport";

const native = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: native, convertFileSrc: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ trackFeature: vi.fn() }));

afterEach(() => {
  forgetSessionServer("chat");
  setPageOpener(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  native.mockReset();
});

const artifact = { title: "Build times", html: "<h1>Builds · Δ</h1>" };

it("creates and opens a self-contained Page on the chat's own server", async () => {
  noteSession("chat", "work");
  const open = vi.fn();
  setPageOpener(open);
  native.mockResolvedValueOnce({ id: "page", projectPaths: [] });
  await saveArtifactPage("chat", artifact);
  const [cmd, request] = native.mock.calls[0];
  expect(cmd).toBe("server_invoke");
  expect(request).toMatchObject({ server: "work", cmd: "create_page", args: { title: artifact.title } });
  expect(artifactPageSource(request.args.markdown)).toBe(artifact.html);
  expect(open).toHaveBeenCalledExactlyOnceWith({ id: "page", server: "work" });
});

it("leaves the conversation in place when save fails", async () => {
  const open = vi.fn();
  setPageOpener(open);
  native.mockRejectedValueOnce(new Error("offline"));
  await expect(saveArtifactPage("chat", artifact)).rejects.toThrow("offline");
  expect(open).not.toHaveBeenCalled();
});

it("uses the local save sheet with an unambiguous name", async () => {
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  await saveHtmlArtifact("Cost\u202e/total.html", artifact.html);
  expect(native).toHaveBeenCalledExactlyOnceWith("save_html_artifact", { title: "Cost--total", html: artifact.html });
});

it("exports the original HTML as a browser download", async () => {
  vi.useFakeTimers();
  const url = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:chart");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const link = { href: "", download: "", click: vi.fn() };
  vi.stubGlobal("window", { document: { createElement: () => link } });
  await saveHtmlArtifact(artifact.title, artifact.html);
  expect(link.click).toHaveBeenCalledOnce();
  expect(link.download).toBe("Build times.html");
  expect(await (url.mock.calls[0][0] as Blob).text()).toBe(artifact.html);
  vi.runAllTimers();
  expect(revoke).toHaveBeenCalledWith("blob:chart");
});
