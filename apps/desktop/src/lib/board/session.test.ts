import { expect, it, vi } from "vitest";
import { boardSession, selectBoard } from "./session";

it("orders login changes and retries a failed connection without falling back to local", async () => {
  const order: string[] = [];
  let resume!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  selectBoard("team:one", async () => { await wait; order.push("one"); });
  selectBoard("other:two", async () => { order.push("two"); throw new Error("Offline"); });
  expect(boardSession().scope).toBe("other:two");
  resume();
  await expect(boardSession().ready).rejects.toThrow("Offline");
  expect(order).toEqual(["one", "two"]);
  const connect = vi.fn(async () => {});
  selectBoard("other:two", connect);
  await boardSession().ready;
  selectBoard("other:two", connect);
  expect(connect).toHaveBeenCalledTimes(1);
  selectBoard("", connect);
  await boardSession().ready;
  expect(boardSession().scope).toBe("");
});
