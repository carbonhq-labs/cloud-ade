// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { BoardOverview } from "@/lib/board/types";
import { invoke } from "@/lib/transport";
import { signOut, signedIn } from "@/lib/workspaceCloud";

import NewAtomDialog from "./NewAtomDialog";

vi.hoisted(() => vi.stubEnv("VITE_CARBON_CLOUD_URL", "http://127.0.0.1:4719"));
vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(),
  listen: vi.fn(async () => () => {}),
}));
const cloud = vi.hoisted(() => ({
  machines: [{ id: "local", name: "This Mac" }] as object[], offered: false, terms: {} as object | string,
  create: vi.fn(async () => {}), awake: vi.fn(async () => {}),
}));
vi.mock("./useAtomMove", () => ({
  useAtomMachines: () => ({ machines: cloud.machines, cloud: cloud.offered, workspace: "w1" }),
  cloudPlace: async () => ({ terms: cloud.terms }),
}));
vi.mock("@/lib/atomMoves", () => ({ createCloudAtom: cloud.create, awake: cloud.awake }));
vi.mock("@/lib/cloudThreads", async (original) => ({ ...await original<object>(), atomTerms: () => cloud.terms }));
vi.mock("@/lib/workspaceCloud", async (original) => ({ ...await original<object>(),
  useCloudAccount: () => ({ overview: { agents: { claude_code: ["anthropic"] } }, w: { id: "w1" } }) }));
vi.mock("./AtomAvatar", () => ({ default: () => null }));

/** What `board_overview` answers: an overview, or an error to throw. */
let board: BoardOverview | Error;
let root: ReturnType<typeof createRoot>;
const actions = vi.fn(async (command: string, _args: Record<string, unknown>): Promise<unknown> => {
  if (command === "atom_own_channel") return "atoms/scout";
  if (command === "atom_create") return "new-id";
  return null;
});
const created = vi.fn();

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  actions.mockClear();
  created.mockClear();
  cloud.create.mockClear();
  cloud.awake.mockClear();
  Object.assign(cloud, { machines: [{ id: "local", name: "This Mac" }], offered: false, terms: {} });
  vi.mocked(invoke).mockImplementation(async (command: string) => {
    if (command === "board_overview") {
      if (board instanceof Error) throw board;
      return board;
    }
    if (command === "agent_availability") return [{ harness: "claude_code", available: true }];
    return null;
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  if (signedIn()) await signOut();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function open(source?: { sessionId: string; title: string; projectPath: string }) {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () => root.render(
    <TooltipProvider>
      <NewAtomDialog source={source} act={actions as never} harness="claude_code" agents={["claude_code"]} onClose={() => {}} onCreated={created} />
    </TooltipProvider>,
  ));
  // useBoardQuery reads on the next frame.
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
}

async function type(label: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
const click = async (el: Element | undefined) => {
  await act(async () => { (el as HTMLElement).click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

it("shows a failed first Board read on step one and still creates the Atom", async () => {
  board = new Error("Board isn't running.");
  await open();
  expect(document.querySelector('[role="note"]')?.textContent).toBe(
    "Couldn't read Board's channels: Board isn't running. You can add channels from the Atom's panel later.",
  );
  expect(document.body.textContent).not.toContain("Step 1 of 2");
  await type("Atom name", "Offie");
  await click(button("Create"));
  expect(actions).toHaveBeenCalledWith("atom_create", expect.objectContaining({ name: "Offie", follows: [] }), "local");
  expect(actions).not.toHaveBeenCalledWith("atom_own_channel", expect.anything());
  expect(created).toHaveBeenCalledWith("new-id");
});

it("retries the thread reference without creating a second Atom", async () => {
  board = { state: "off", channels: [], counts: { inbox: 0, threads: 0, mentions: 0, tasks: 0 } };
  await open({ title: "Review", sessionId: "source-id", projectPath: "/demo/ade" });
  expect(document.body.textContent).toContain("Transform into Atom");
  actions.mockResolvedValueOnce("new-id").mockRejectedValueOnce(new Error("Write failed"));
  await click(button("Create"));
  expect(created).not.toHaveBeenCalled();
  expect(actions).toHaveBeenCalledWith("atom_create", expect.objectContaining({ name: "Review", harness: "claude_code" }), "local");
  await click(button("Retry"));
  expect(actions.mock.calls.map(([command]) => command)).toEqual(["atom_create", "atom_write_memory", "atom_write_memory"]);
  expect(actions).toHaveBeenLastCalledWith("atom_write_memory", expect.objectContaining({
    id: "new-id", text: expect.stringContaining("carbon session read source-id"),
  }), "local");
  expect(created).toHaveBeenCalledWith("new-id");
});

it("says nothing on step one when Board is switched off", async () => {
  board = { state: "off", channels: [], counts: { inbox: 0, threads: 0, mentions: 0, tasks: 0 } };
  await open();
  expect(document.querySelector('[role="note"]')).toBeNull();
  expect(button("Create")).toBeDefined();
});

it("leaves the new Atom's own channel out of the Board step", async () => {
  const counts = { inbox: 0, threads: 0, mentions: 0, tasks: 0 };
  const channel = (path: string) => ({ path, shared: false, readers: [], unread: 0, followers: [] });
  board = { state: "on", channels: [channel("atoms/scout"), channel("atoms/rover"), channel("dev")], counts };
  await open();
  expect(document.querySelector('[role="note"]')).toBeNull();
  await type("Atom name", "Scout");
  await click(button("Next"));
  expect(actions).toHaveBeenCalledWith("atom_own_channel", { name: "Scout" });
  await click(document.querySelector('[role="combobox"][aria-label="Channels to follow"]')!);
  const options = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
  expect(options).toEqual(["Private channel, atoms/rover", "Private channel, dev"]);
});

const off: BoardOverview = { state: "off", channels: [], counts: { inbox: 0, threads: 0, mentions: 0, tasks: 0 } };
/** Radix opens a menu on the pointer or a key, never on a bare click. */
async function pickMachine(name: string) {
  const trigger = document.querySelector<HTMLElement>('[aria-label^="Machine: "]')!;
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await click([...document.querySelectorAll('[role="menuitemradio"]')].find((o) => o.textContent?.startsWith(name)));
}

it("asks for a machine only where there is a choice", async () => {
  board = off;
  await open();
  expect(document.querySelector('[aria-label^="Machine: "]')).toBeNull();
});

it("creates the Atom on another connected machine, with no Board step", async () => {
  board = { ...off, state: "on" };
  cloud.machines = [{ id: "local", name: "This Mac" }, { id: "vps", name: "Studio" }];
  await open();
  await type("Atom name", "Scout");
  expect(button("Next")).toBeDefined();
  await pickMachine("Studio");
  await click(button("Create"));
  expect(cloud.awake).toHaveBeenCalledWith("vps");
  expect(actions).toHaveBeenCalledWith("atom_create", expect.objectContaining({ name: "Scout" }), "vps");
  expect(created).toHaveBeenCalledWith("new-id");
});

it("opens a Cloud Atom at once, while its machine starts", async () => {
  board = off;
  cloud.offered = true;
  await open();
  await type("Atom name", "Scout");
  await pickMachine("Cloud");
  await click(button("Create"));
  const [session, sketch] = cloud.create.mock.calls[0] as unknown as [string, object];
  expect(sketch).toEqual({ name: "Scout", look: "carbon-blue", harness: "claude_code" });
  expect(created).toHaveBeenCalledWith(session);
  expect(actions).not.toHaveBeenCalled();
});

it("says why Cloud can't run the agent, and creates nothing", async () => {
  board = off;
  cloud.offered = true;
  cloud.terms = "Connect GitHub in Settings → Models to use Cloud.";
  await open();
  await type("Atom name", "Scout");
  await pickMachine("Cloud");
  expect(document.querySelector('[role="note"]')?.textContent).toBe(cloud.terms);
  expect(button("Create")!.disabled).toBe(true);
});

it("keeps Cloud out when a thread becomes an Atom, since it can't read that thread", async () => {
  board = off;
  cloud.offered = true;
  await open({ title: "Review", sessionId: "source-id", projectPath: "/demo/ade" });
  expect(document.querySelector('[aria-label^="Machine: "]')).toBeNull();
});
