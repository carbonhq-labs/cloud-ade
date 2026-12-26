import { beforeEach, expect, test, vi } from "vitest";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/lib/transport", () => ({ invoke, listen: async () => () => {}, LOCAL: "local" }));
vi.mock("@/lib/servers", () => ({ useServers: () => [] }));

const box = { id: "box", connected: true };

beforeEach(() => {
  vi.resetModules();
  invoke.mockReset().mockResolvedValue(null);
});

test("Board is off until it is turned on, and the answer survives a restart", async () => {
  store.clear();
  let board = await import("./enabled");
  expect(board.boardEnabled()).toBe(false);
  expect(await board.setBoardEnabled(true, [box])).toEqual([]);
  expect(invoke.mock.calls).toEqual([
    ["board_set_enabled", { on: true }, "local"],
    ["board_set_enabled", { on: true }, "box"],
  ]);
  vi.resetModules();
  board = await import("./enabled");
  expect(board.boardEnabled()).toBe(true);
});

test("a refusal here changes nothing, one elsewhere is named", async () => {
  store.clear();
  const board = await import("./enabled");
  invoke.mockRejectedValueOnce(new Error("disk full"));
  await expect(board.setBoardEnabled(true, [box])).rejects.toThrow("disk full");
  expect(board.boardEnabled()).toBe(false);
  expect(invoke).toHaveBeenCalledTimes(1);
  invoke.mockImplementation(async (_cmd, _args, server) => { if (server === "old") throw new Error("unknown command"); });
  expect(await board.setBoardEnabled(true, [box, { id: "old", connected: true }])).toEqual(["old"]);
  expect(board.boardEnabled()).toBe(true);
});

test("a server out of reach is told once when it connects, and never again", async () => {
  store.clear();
  const board = await import("./enabled");
  await board.setBoardEnabled(true, [box]);
  expect(await board.setBoardEnabled(false, [{ ...box, connected: false }])).toEqual(["box"]);
  invoke.mockClear();
  await board.catchUpServers(["box"]);
  await board.catchUpServers(["box"]);
  expect(invoke.mock.calls).toEqual([["board_set_enabled", { on: false }, "box"]]);
});

test("a server never met is turned on where Board is on, left alone where it is off", async () => {
  store.clear();
  const board = await import("./enabled");
  await board.catchUpServers(["new"]);
  expect(invoke).not.toHaveBeenCalled();
  await board.setBoardEnabled(true, []);
  invoke.mockClear();
  await board.catchUpServers(["new"]);
  // Turned off on another Mac since: reconnecting does not turn it back on.
  await board.catchUpServers(["new"]);
  expect(invoke.mock.calls).toEqual([["board_set_enabled", { on: true }, "new"]]);
});
