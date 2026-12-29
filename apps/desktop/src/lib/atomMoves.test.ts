import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  return {
    store, invoke: vi.fn(), made: new Set<string>(), connected: new Set<string>(),
    reserve: vi.fn(async () => {}), start: vi.fn(async (_session: string) => {}), wake: vi.fn(async () => {}),
    remove: vi.fn(async (_server: string) => {}), release: vi.fn(), hide: vi.fn(), handoff: vi.fn(),
  };
});
vi.mock("@/hooks/useLocalStorage", () => ({
  readLocalStorage: (key: string, fallback: unknown) => h.store.get(key) ?? fallback,
  writeLocalStorage: (key: string, value: unknown) => h.store.set(key, structuredClone(value)),
}));
vi.mock("./cloudHandoff", () => ({ setCloudHandoff: h.handoff }));
vi.mock("./servers", () => ({ serverConnected: (id: string) => h.connected.has(id), serverName: (id: string) => id === "local" ? "This Mac" : id }));
vi.mock("./transport", () => ({ LOCAL: "local", invoke: h.invoke, serverOfPath: (path: string) => path.startsWith("carbon://") ? path.slice(9).split("/")[0] : "local" }));
vi.mock("./cloudThreads", () => ({
  ATOM_MOVES: "moves", cloudAtomMade: (s: string) => h.made.has(s), isCloudAtom: (s: string) => h.made.has(s), cloudServer: (id: string) => "cloud-" + id,
  deleteCloudThread: h.remove, hideCloudAtom: h.hide, releaseCloudThread: h.release, reserveCloudThread: h.reserve, startCloudThread: h.start, wakeCloudThread: h.wake,
}));
import { atomMoveKnown, createCloudAtom, deleteCloudAtom, moveAtom, settleAtomMoves } from "./atomMoves";
import type { CloudTerms } from "./cloudThreads";

const scout = { id: "a1", name: "Scout", sessionId: "chat", folder: "/Users/me/.carbon/atoms/a1" };
const terms = { model: "m1" } as CloudTerms;
/** What each command answers, or throws, by machine. */
let answers: Record<string, unknown>;
const sent = () => h.invoke.mock.calls.map(([command, , server]) => `${command}@${server}`);
const last = () => h.handoff.mock.calls.at(-1)!;
const settled = () => vi.waitFor(() => expect(h.store.get("moves")).toEqual({}));

beforeEach(() => {
  h.store.clear(); h.made.clear(); h.connected.clear();
  h.connected.add("vps");
  vi.clearAllMocks();
  h.start.mockImplementation(async (session) => { h.made.add("cloud-" + session); });
  answers = { atom_export: { left: [], model: "old" }, atom_import: { id: "a1", sessionId: "new" }, atom_list: { atoms: [] } };
  h.invoke.mockImplementation(async (command: string, _args: unknown, server: string) => {
    const answer = answers[`${command}@${server}`] ?? answers[command];
    if (answer instanceof Error) throw answer;
    return answer;
  });
});
afterEach(() => vi.restoreAllMocks());

it("removes the Atom from its old machine only once the list shows it on the new one", async () => {
  const landed = vi.fn(async () => { expect(sent()).toEqual(["atom_export@local", "atom_import@vps"]); });
  await expect(moveAtom(scout, { server: "vps" }, landed)).resolves.toEqual({ server: "vps", id: "a1", sessionId: "new" });
  expect(landed).toHaveBeenCalledWith("a1", "vps");
  expect(sent().at(-1)).toBe("atom_finish@local");
  expect(last()).toEqual(["chat", null]);
  expect(atomMoveKnown("a1")).toBe(false);
});

it("makes a Cloud machine before holding the Atom still, and names its chat after it", async () => {
  const order: string[] = [];
  h.start.mockImplementation(async (session) => { order.push("machine"); h.made.add("cloud-" + session); });
  h.invoke.mockImplementation(async (command: string) => { order.push(command); return answers[command]; });
  const moved = await moveAtom(scout, { terms });
  expect(order).toEqual(["machine", "atom_export", "atom_import", "atom_finish"]);
  const [, args, server] = h.invoke.mock.calls[1];
  expect(server).toBe(moved!.server);
  expect(args).toMatchObject({ session: server.slice(6), bundle: { model: "m1" } });
});

it("wakes a sleeping Cloud Atom to bring it here, then deletes its machine", async () => {
  h.made.add("cloud-x");
  await moveAtom({ ...scout, folder: "carbon://cloud-x/home/user/.carbon/atoms/a1" }, { server: "local" });
  expect(h.wake).toHaveBeenCalledWith("cloud-x");
  expect(sent()).toEqual(["atom_export@cloud-x", "atom_import@local", "atom_finish@cloud-x"]);
  expect(h.remove).toHaveBeenCalledWith("cloud-x");
});

it("keeps a Cloud Atom whose files would be lost with its machine", async () => {
  h.made.add("cloud-x");
  answers.atom_export = { left: ["work/big.bin"], model: "old" };
  await expect(moveAtom({ ...scout, folder: "carbon://cloud-x/home/user/.carbon/atoms/a1" }, { server: "local" })).rejects.toThrow("work/big.bin");
  expect(sent()).toEqual(["atom_export@cloud-x", "atom_release@cloud-x"]);
  expect(h.remove).not.toHaveBeenCalled();
});

it("puts the Atom back to work and drops the new Cloud machine when the move fails", async () => {
  answers.atom_import = new Error("Disk full");
  await expect(moveAtom(scout, { terms })).rejects.toThrow("Disk full");
  expect(sent().slice(-2)).toEqual([expect.stringMatching(/^atom_list@cloud-/), "atom_release@local"]);
  expect(h.remove).toHaveBeenCalledTimes(1);
  expect(last()).toEqual(["chat", expect.objectContaining({ stage: "failed", text: "Disk full" })]);
  expect(atomMoveKnown("a1")).toBe(false);
});

it("counts a lost reply as moved when the new machine has the Atom", async () => {
  answers.atom_import = new Error("lost the connection to vps");
  answers["atom_list@vps"] = { atoms: [{ id: "a1" }] };
  await expect(moveAtom(scout, { server: "vps" })).resolves.toBeUndefined();
  expect(sent()).not.toContain("atom_release@local");
  expect(sent().at(-1)).toBe("atom_finish@local");
  expect(last()).toEqual(["chat", null]);
});

it("runs the Atom on neither machine while the new one can't be asked, then finishes", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  answers.atom_import = answers.atom_list = new Error("vps is not connected");
  await expect(moveAtom(scout, { server: "vps" })).rejects.toThrow();
  expect(sent()).not.toContain("atom_release@local");
  expect(sent()).not.toContain("atom_finish@local");
  expect(atomMoveKnown("a1")).toBe(true);
  h.connected.delete("vps");
  settleAtomMoves();
  expect(sent().filter(c => c === "atom_list@vps")).toHaveLength(1);
  h.connected.add("vps");
  answers.atom_list = { atoms: [{ id: "a1" }] };
  settleAtomMoves();
  await settled();
  expect(sent().at(-1)).toBe("atom_finish@local");
});

it("moves an Atom once, however often it is asked", async () => {
  const first = moveAtom(scout, { server: "vps" });
  await expect(moveAtom(scout, { terms })).resolves.toBeUndefined();
  await first;
  expect(h.start).not.toHaveBeenCalled();
});

it("tries a Cloud Atom again on another machine when the first never came", async () => {
  h.start.mockRejectedValueOnce(new Error("Cloud is full"));
  const renamed = vi.fn();
  await createCloudAtom("s1", { name: "Scout", look: "carbon-blue", harness: "codex" }, terms, renamed);
  expect(h.store.get("moves")).toEqual({});
  const [, failed] = last();
  expect(failed).toMatchObject({ stage: "failed", text: "Cloud is full" });
  failed.act();
  const next = renamed.mock.calls[0][0];
  expect(next).not.toBe("s1");
  expect(h.release).toHaveBeenCalledWith("s1");
  await vi.waitFor(() => expect(h.invoke).toHaveBeenCalledWith("atom_create", expect.objectContaining({ id: next, name: "Scout", model: "m1" }), "cloud-" + next));
});

it("deletes a Cloud Atom with its machine, and one that has none from the list", async () => {
  h.made.add("cloud-x");
  await deleteCloudAtom("cloud-x");
  expect(h.remove).toHaveBeenCalledWith("cloud-x");
  await deleteCloudAtom("cloud-y");
  expect(h.release).toHaveBeenCalledWith("y");
  expect(h.remove).toHaveBeenCalledTimes(1);
});
