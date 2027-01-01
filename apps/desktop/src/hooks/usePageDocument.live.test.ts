// @vitest-environment happy-dom
import { createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { LocatedPage, Page } from "@/lib/pages";

const calls = vi.hoisted(() => ({ read: vi.fn(), heard: [] as string[], left: [] as string[] }));
vi.mock("@/lib/pages", async (original) => ({ ...(await original<typeof import("@/lib/pages")>()), readPage: calls.read, catchUpPage: vi.fn(async () => { throw new Error("Out of reach"); }) }));
vi.mock("@/lib/transport", () => ({
  listen: vi.fn(async (kind: string) => { calls.heard.push(kind); return () => { calls.left.push(kind); }; }),
  invoke: vi.fn(async () => ({ connection: null })), LOCAL: "local", qualify: (path: string) => path,
}));

const store = new Map<string, string>();
const kept = () => [...store.values()].join();
let id = 0;
const page = (): LocatedPage<Page> => ({ id: `live-${++id}`, server: "workspace-w1", title: "Plan", markdown: "One", projectPaths: [], revision: 1, favorite: false, trashed: false, created: "2026-11-08", modified: "2026-11-08" });

/// A window of its own: the module holds one window's pages.
async function windowOn(shown: LocatedPage<Page>, strict = false) {
  vi.resetModules();
  const module = await import("./usePageDocument");
  const View = () => { module.usePageDocument(shown, true); return null; };
  const root = createRoot(document.createElement("div"));
  root.render(strict ? createElement(StrictMode, null, createElement(View)) : createElement(View));
  onTestFinished(() => { root.unmount(); });
  await vi.waitFor(() => expect(module.livePageOf(shown)).toBeTruthy(), { timeout: 5000 });
  return { ...module, root };
}

beforeEach(() => {
  store.clear();
  calls.heard = [];
  calls.left = [];
  calls.read.mockReset().mockRejectedValue(new Error("Out of reach"));
  vi.stubGlobal("localStorage", { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value), removeItem: (key: string) => store.delete(key) });
});

it("keeps the words typed just before the window closes", async () => {
  const shown = page();
  const window = await windowOn(shown);
  window.editPageDraft(shown, { markdown: "One, last words" });
  window.persistPageDraft(shown);
  expect(kept()).toContain("last words");
});

it("leaves the draft another window keeps", async () => {
  const shown = page();
  const [a, b] = [await windowOn(shown), await windowOn(shown)];
  a.editPageDraft(shown, { markdown: "One, offline in A" });
  a.persistPageDraft(shown);
  calls.read.mockResolvedValue({ ...shown, markdown: "One\n\nFrom Mia", revision: 2 });
  await b.refreshPageDraft(shown);
  await vi.waitFor(() => expect(b.pageDraft(shown)?.markdown).toContain("From Mia"), { timeout: 3000 });
  b.persistPageDraft(shown);
  expect(kept()).toContain("offline in A");
});

it("lets go of every page listener it took", async () => {
  const window = await windowOn(page(), true);
  window.root.unmount();
  const count = (kinds: string[]) => kinds.filter((kind) => kind === "pages_changed").length;
  await vi.waitFor(() => expect(count(calls.left)).toBe(count(calls.heard)));
});
