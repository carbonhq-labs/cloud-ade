// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { useUpdater } from "./useUpdater";

const handlers = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());
const held = vi.hoisted(() => ({ version: null as string | null, offline: false }));

vi.mock("@/lib/transport", () => ({
  listen: async (event: string, handler: (event: { payload: unknown }) => void) => {
    // Registration crosses to the app and back, so nothing is heard before it.
    await new Promise((done) => setTimeout(done));
    handlers.set(event, handler);
    return () => handlers.delete(event);
  },
  // `check_update` for a bundle already downloaded and nothing newer out.
  invoke: async (_: string, { channel }: { channel: string }) => {
    if (held.version) {
      const status = { state: "ready", version: held.version, notes: null };
      handlers.get("update_status")?.({ payload: { channel, status } });
    }
    if (held.offline) throw new Error("offline");
  },
}));

async function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  onTestFinished(async () => {
    await act(() => root.unmount());
    handlers.clear();
    vi.unstubAllGlobals();
  });
  const seen = {} as { current: ReturnType<typeof useUpdater> };
  function Probe() {
    seen.current = useUpdater();
    return null;
  }
  await act(async () => root.render(<Probe />));
  await act(() => new Promise<void>((done) => setTimeout(done, 20)));
  return seen;
}

it.each([false, true])("offers a bundle downloaded before the page reloaded (offline: %s)", async (offline) => {
  Object.assign(held, { version: "0.1.8", offline });
  const seen = await mount();
  expect(seen.current.status).toMatchObject({ state: "ready", version: "0.1.8" });
});

it("says up to date only with nothing downloaded", async () => {
  Object.assign(held, { version: null, offline: false });
  const seen = await mount();
  await act(async () => seen.current.checkNow());
  expect(seen.current.manual).toBe("up_to_date");
  held.version = "0.1.8";
  await act(async () => seen.current.checkNow());
  expect(seen.current.status).toMatchObject({ state: "ready" });
  expect(seen.current.manual).toBe("idle");
});
