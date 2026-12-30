// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { invoke } from "@/lib/transport";
import StorageSettings from "./StorageSettings";

vi.mock("@/lib/transport", () => ({ LOCAL: "local", invoke: vi.fn() }));

const usage = {
  sessionLogs: 100, attachments: 200, recordings: 300, diagnostics: 400, temporary: 500,
  largest: [{ id: "session", title: "Test session", bytes: 130 }],
  incomplete: false,
  cleanup: { token: "snapshot", logBytes: 120, uploads: 2, uploadBytes: 50 },
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

const click = (label: string) => act(async () => {
  Array.from(host.querySelectorAll("button")).find(button => button.textContent === label)!.click();
});

it("previews local files and only submits the confirmed snapshot", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(usage).mockResolvedValueOnce({
    ...usage, cleanup: { token: "", logBytes: 0, uploads: 0, uploadBytes: 0 },
  });
  await act(async () => root.render(<StorageSettings />));
  expect(host.querySelector('[data-setting="Storage usage"]')?.textContent).toContain("1.5 KB");
  expect(host.querySelector('[data-setting="Cleanup"]')?.textContent).toContain("170 B");
  expect(host.textContent).toContain("Test session");
  await click("Clean up…");
  await click("Cancel");
  await click("Clean up…");
  expect(vi.mocked(invoke).mock.calls).toEqual([["storage_usage", {}, "local"]]);
  await click("Delete files");
  expect(invoke).toHaveBeenLastCalledWith("cleanup_storage", { preview: "snapshot", confirmed: true }, "local");
  expect(host.textContent).toContain("Removed 170 B");
  expect(host.textContent).not.toContain("Clean up…");
});

it("disarms a stale preview and requires a fresh scan after a failed cleanup", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(usage).mockRejectedValueOnce("changed").mockResolvedValueOnce(usage);
  await act(async () => root.render(<StorageSettings />));
  await click("Clean up…");
  await click("Delete files");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Refresh");
  expect(host.textContent).not.toContain("Clean up…");
  await click("Refresh");
  expect(host.textContent).toContain("Clean up…");
  expect(host.textContent).not.toContain("Delete files");
});
