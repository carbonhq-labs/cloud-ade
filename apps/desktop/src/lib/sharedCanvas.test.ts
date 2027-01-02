import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { invoke, hear } = vi.hoisted(() => ({ invoke: vi.fn(), hear: { say: (_: unknown) => {} } }));
vi.mock("@/lib/transport", () => ({
  invoke, LOCAL: "local",
  listen: async (_: string, handler: (event: unknown) => void) => { hear.say = handler; return () => { hear.say = () => {}; }; },
}));
vi.mock("@/lib/spaceSession", () => ({ workspaceOf: (server: string) => server.replace("workspace-", "") }));
import { sharedCanvas } from "./sharedCanvas";

beforeEach(() => { vi.useFakeTimers(); invoke.mockReset().mockResolvedValue(true); });
afterEach(() => vi.useRealTimers());
const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);

it("hears only of its own canvas", async () => {
  const changed = vi.fn();
  const board = sharedCanvas("workspace-w", "c", changed);
  await board.open();
  const payload = { workspace: "w", id: "c", online: true, error: null, you: null, people: [] };
  hear.say({ server: "local", payload: { ...payload, id: "other" } });
  hear.say({ server: "local", payload: { ...payload, workspace: "other" } });
  hear.say({ server: "remote", payload });
  expect(changed).not.toHaveBeenCalled();
  hear.say({ server: "local", payload });
  expect(changed).toHaveBeenCalledOnce();
  board.close();
});

it("sends the newest place alone while one is on its way", async () => {
  let answer = (_: boolean) => {};
  invoke.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  const board = sharedCanvas("workspace-w", "c", () => {});
  for (const at of [1, 2, 3]) board.show({ at });
  answer(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls("show_canvas")).toEqual([{ id: "c", state: { at: 1 } }, { id: "c", state: { at: 3 } }]);
  answer(true);
  await vi.advanceTimersByTimeAsync(0);
  board.close();
});

it("says it is still open, and takes its seat again where the server lost it", async () => {
  const board = sharedCanvas("workspace-w", "c", () => {});
  invoke.mockResolvedValueOnce(false);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(invoke.mock.calls.map(([name]) => name)).toEqual(["show_canvas", "open_canvas", "show_canvas"]);
  board.close();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(invoke).toHaveBeenCalledTimes(3);
});
