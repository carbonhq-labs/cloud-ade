import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { request } from "@/lib/workspaceCloud";
import { CanvasSession } from "./useCanvasDocument";
import type { Document } from "./document";

vi.mock("@/lib/workspaceCloud", () => ({ request: vi.fn(), requireCanvasAccess: vi.fn() }));

const file = { project: "carbon-cloud://me/team/canvas", folder: "", name: "Plan" };
const empty = JSON.stringify({ version: 1, elements: [] });
let service: { body: string; revision: number; checks: boolean };
let downloads: number;
let stop: () => void;

const paint = (background: string) => (d: Document): Document => ({ ...d, pages: [{ ...d.pages[0], background }] });
const rename = (name: string) => (d: Document): Document => ({ ...d, pages: [{ ...d.pages[0], name }] });
const put = (body: string) => { service = { ...service, body, revision: service.revision + 1 }; };
const color = (session: CanvasSession) => session.get().doc?.pages[0].background;
const checks = () => vi.mocked(request).mock.calls.filter(([path]) => path === "sharedRead").length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { visibilityState: "visible" });
  service = { body: empty, revision: 1, checks: true };
  downloads = 0;
  vi.mocked(request).mockReset().mockImplementation(async (path, data) => {
    const { known, previous, content } = data as { known?: number; previous: string; content: string };
    if (path === "canvasSave") {
      const page = JSON.parse(content).pages[0];
      // Another editor's rename survives this save, as the service's merge would have it.
      put(previous === service.body ? content : JSON.stringify(rename(JSON.parse(service.body).pages[0].name)({ ...JSON.parse(content), pages: [page] })));
      return { revision: service.revision };
    }
    if (service.checks && known === service.revision) return { unchanged: true, revision: known };
    downloads++;
    return { id: "canvas", kind: "canvas", body: service.body, revision: service.revision };
  });
});
afterEach(() => {
  stop?.();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function openShared() {
  const session = new CanvasSession(file);
  await session.load();
  stop = session.watchFile().stop;
  return session;
}

it("downloads an unchanged shared canvas once, however long it stays open", async () => {
  const session = await openShared();
  const { doc } = session.get();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(checks()).toBe(41);
  expect(downloads).toBe(1);
  expect(session.get().doc).toBe(doc);
});

it("shows a teammate's change within two seconds, for one download", async () => {
  const session = await openShared();
  await vi.advanceTimersByTimeAsync(3000);
  put(JSON.stringify(paint("blue")(session.get().doc!)));
  await vi.advanceTimersByTimeAsync(1999);
  expect(color(session)).toBe("blue");
  await vi.advanceTimersByTimeAsync(15_000);
  expect(downloads).toBe(2);
});

it("does not read back the reader's own save", async () => {
  const session = await openShared();
  for (const value of ["red", "green"]) {
    session.change(paint(value));
    await session.flush();
    await vi.advanceTimersByTimeAsync(3000);
  }
  expect(downloads).toBe(1);
  put(JSON.stringify(paint("blue")(session.get().doc!)));
  await vi.advanceTimersByTimeAsync(1500);
  expect(color(session)).toBe("blue");
});

it("reads the canvas after a save the service merged with a teammate's", async () => {
  const session = await openShared();
  put(JSON.stringify(rename("Cover")(session.get().doc!)));
  session.change(paint("red"));
  await session.flush();
  expect(session.get().doc!.pages[0].name).not.toBe("Cover");
  await vi.advanceTimersByTimeAsync(1500);
  expect(session.get().doc!.pages[0]).toMatchObject({ name: "Cover", background: "red" });
  await vi.advanceTimersByTimeAsync(15_000);
  expect(downloads).toBe(2);
});

it("takes one download, not one per check, when only the revision moved", async () => {
  const session = await openShared();
  const { doc } = session.get();
  put(service.body);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(downloads).toBe(2);
  expect(session.get().doc).toBe(doc);
});

it("settles back to small checks after keeping the reader's version over a conflict", async () => {
  const session = await openShared();
  vi.mocked(request).mockRejectedValueOnce(Error("Canvas changed on disk."));
  session.change(paint("red"));
  await session.flush();
  expect(session.get().conflict).toBe(true);
  await session.keepMine();
  expect(JSON.parse(service.body).pages[0].background).toBe("red");
  await vi.advanceTimersByTimeAsync(1500);
  const settled = downloads;
  await vi.advanceTimersByTimeAsync(15_000);
  expect(downloads).toBe(settled);
  expect(color(session)).toBe("red");
});

it("still follows a service from before the check, which sends the canvas every time", async () => {
  service.checks = false;
  const session = await openShared();
  await vi.advanceTimersByTimeAsync(3000);
  expect(downloads).toBe(3);
  put(JSON.stringify(paint("blue")(session.get().doc!)));
  await vi.advanceTimersByTimeAsync(1500);
  expect(color(session)).toBe("blue");
});
