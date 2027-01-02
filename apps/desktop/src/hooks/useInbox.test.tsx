// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isWindowFocused } from "@/lib/focus";
import type { TeammateRow } from "@/lib/inbox";
import { notifyOS } from "@/lib/notify";
import { defaults, setTaskPreferences } from "@/lib/taskPreferences";
import { loadOverview, request, selectWorkspace, signOut } from "@/lib/workspaceCloud";
import { useInbox } from "./useInbox";

vi.hoisted(() => vi.stubEnv("VITE_CARBON_CLOUD_URL", "http://127.0.0.1:4719"));
vi.mock("@/lib/notify", () => ({ notifyOS: vi.fn() }));
vi.mock("@/lib/focus", () => ({ isWindowFocused: vi.fn() }));

const row = (id: string, more: Partial<TeammateRow> = {}): TeammateRow => ({
  id, kind: "mention", target: "page", title: "Plan", excerpt: "Can you check this?", source: "mention:" + id, created: 1, unread: true,
  actor: { id: "ada", name: "Ada" }, ...more,
});
let rows: Record<string, TeammateRow[]>;
let broken: string | undefined;
let held: Promise<void> | undefined;
let calls: { command: string; ids?: string[]; known?: string; workspace: string; expectedMember: string }[];
let root: ReturnType<typeof createRoot>;
let inbox: ReturnType<typeof useInbox>;
const banner = vi.fn();

function App({ board }: { board: boolean }) {
  inbox = useInbox(board, banner);
  return null;
}
const sync = () => act(async () => { inbox.refresh(); });

beforeEach(async () => {
  rows = { team: [row("1")], other: [row("9")] };
  broken = held = undefined;
  calls = [];
  vi.mocked(isWindowFocused).mockReturnValue(false);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const data = JSON.parse(String(init.body));
    if (url.endsWith("/overview")) return Response.json({
      inbox: true, user: { id: "me", name: "Me" }, plans: [], workspaces: ["team", "other"].map(id => ({ id, name: id, plan: "plus" })),
    });
    if (!url.endsWith("/inbox")) return Response.json({}, { headers: { "set-auth-token": "fixture" } });
    calls.push(data);
    if (broken === data.command) return Response.json({ message: "No" }, { status: 503 });
    const list = rows[data.workspace];
    if (data.command === "read") {
      rows[data.workspace] = list.map(item => data.ids.includes(item.id) ? { ...item, unread: false } : item);
      return Response.json({});
    }
    const version = JSON.stringify(list);
    const answer = version === data.known ? { unchanged: true, version } : { version, rows: list };
    await held;
    return Response.json(answer);
  });
  await request("api/auth/sign-in/email", {});
  await loadOverview();
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<App board />));
});

afterEach(async () => {
  await act(() => root.unmount());
  await signOut();
  setTaskPreferences(defaults);
  localStorage.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("learns what is there silently, then raises one banner for what arrives, once", async () => {
  expect(inbox.rows.map(r => r.id)).toEqual(["1"]);
  expect(calls[0]).toMatchObject({ workspace: "team", expectedMember: "me", command: "list" });
  expect(notifyOS).not.toHaveBeenCalled();
  rows.team = [row("3"), row("2"), row("1")];
  await sync();
  await sync();
  expect(vi.mocked(notifyOS).mock.calls).toEqual([
    [expect.stringMatching(/^inbox:/), "completed", "Ada and 1 more", "Mentioned you in Plan\nCan you check this?"],
  ]);
  // Trashed and restored: the row leaves and comes back.
  rows.team = [row("1")];
  await sync();
  rows.team = [row("3"), row("2"), row("1")];
  await sync();
  expect(notifyOS).toHaveBeenCalledOnce();
});

it("stays quiet in the foreground, when muted, and about what was read elsewhere", async () => {
  vi.mocked(isWindowFocused).mockReturnValue(true);
  rows.team = [row("2"), row("1")];
  await sync();
  vi.mocked(isWindowFocused).mockReturnValue(false);
  setTaskPreferences({ teammates: false });
  rows.team = [row("3"), ...rows.team];
  await sync();
  setTaskPreferences({ teammates: true, desktop: false });
  rows.team = [row("4"), ...rows.team];
  await sync();
  setTaskPreferences({ desktop: true });
  rows.team = [row("5", { unread: false }), ...rows.team];
  await sync();
  expect(notifyOS).not.toHaveBeenCalled();
  expect(inbox.rows).toHaveLength(5);
  setTaskPreferences({ preview: false });
  rows.team = [row("6"), ...rows.team];
  await sync();
  expect(vi.mocked(notifyOS).mock.calls).toEqual([[expect.any(String), "completed", "New in your Inbox", ""]]);
});

it("hands a clicked banner its rows once, and nothing after another workspace is picked", async () => {
  rows.team = [row("2"), row("1")];
  await sync();
  const id = vi.mocked(notifyOS).mock.calls[0][0];
  expect(inbox.take("some-session")).toBe(false);
  expect(inbox.take(id)).toBe(true);
  expect(inbox.take(id)).toBe(true);
  expect(banner.mock.calls).toEqual([[[row("2")]]]);
  rows.team = [row("3"), ...rows.team];
  await sync();
  await act(async () => { selectWorkspace("other"); });
  expect(inbox.rows.map(r => r.id)).toEqual(["9"]);
  expect(inbox.take(vi.mocked(notifyOS).mock.calls[1][0])).toBe(true);
  expect(banner).toHaveBeenCalledOnce();
  expect(notifyOS).toHaveBeenCalledTimes(2);
});

it("marks rows read at once, over a read already out, and takes it back when the service refuses", async () => {
  rows.team = [row("2"), row("1")];
  await sync();
  let release = () => {};
  held = new Promise(resolve => { release = resolve; });
  await act(async () => { inbox.refresh(); });
  held = undefined;
  await act(async () => { await inbox.read(["2"]); release(); });
  expect(inbox.rows.map(r => r.unread)).toEqual([false, true]);
  expect(calls.find(call => call.command === "read")).toMatchObject({ workspace: "team", expectedMember: "me", ids: ["2"] });
  broken = "read";
  await act(async () => { await inbox.read(["1"]); });
  expect(inbox.rows.map(r => r.unread)).toEqual([false, true]);
});

it("drops rows with the access behind them and keeps the last ones through an outage", async () => {
  broken = "list";
  await sync();
  expect(inbox.failed).toBe(true);
  expect(inbox.rows).toHaveLength(1);
  broken = undefined;
  await sync();
  expect(inbox.failed).toBe(false);
  await act(async () => { await signOut(); });
  expect(inbox.rows).toEqual([]);
  expect(inbox.workspace).toBeUndefined();
});

it("leaves Board mentions out while the Board is off", async () => {
  rows.team = [row("board:4", { channel: "general" }), row("1")];
  await sync();
  expect(inbox.rows).toHaveLength(2);
  await act(async () => root.render(<App board={false} />));
  expect(inbox.rows.map(r => r.id)).toEqual(["1"]);
});
