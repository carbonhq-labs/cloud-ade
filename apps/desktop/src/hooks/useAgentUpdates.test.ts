import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentUpdate, Harness } from "@/types/events";

const invoke = vi.fn();
vi.mock("@/lib/transport", () => ({ invoke }));

const at = (harness: Harness, latest = "2"): AgentUpdate => ({ harness, label: harness, current: "1", latest });
const ALL: Harness[] = ["claude_code", "codex", "pi", "fx", "vibe", "grok"];

let behind: AgentUpdate[];
let installs: Record<string, { ok: (still?: AgentUpdate) => void; fail: (message: string) => void }>;
let order: Harness[];
let stored: Map<string, string>;

/// A fresh store, as a launch leaves it, once its first check has answered.
async function launch() {
  vi.resetModules();
  const store = await import("@/hooks/useAgentUpdates");
  store.startAgentUpdateChecks();
  await vi.advanceTimersByTimeAsync(30_000);
  const rows = () => store.agentRows(store.agentUpdates(), ALL);
  return {
    ...store,
    rows,
    statuses: () => Object.fromEntries(rows().map((r) => [r.update.harness, r.status])),
    shown: () => store.cardShown(rows(), store.agentUpdates().closed),
  };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  behind = [at("pi"), at("codex"), at("claude_code")];
  installs = {};
  order = [];
  stored = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => void stored.set(k, v),
  });
  vi.stubGlobal("window", new EventTarget());
  invoke.mockReset().mockImplementation((cmd: string, args?: { harness: Harness }) => {
    if (cmd === "check_agent_updates")
      return Promise.resolve(ALL.map((harness) => ({ harness, update: behind.find((u) => u.harness === harness) ?? null })));
    if (cmd === "update_agent_in_terminal") return Promise.resolve();
    const { harness } = args!;
    order.push(harness);
    return new Promise((resolve, reject) => {
      installs[harness] = {
        ok: (still) => {
          if (!still) behind = behind.filter((u) => u.harness !== harness);
          resolve(still ?? null);
        },
        fail: reject,
      };
    });
  });
});

describe("the update queue", () => {
  it("installs one at a time and drops each row once it has said so", async () => {
    const s = await launch();
    expect(s.statuses()).toEqual({ claude_code: "behind", codex: "behind", pi: "behind" });
    s.updateAgents(["claude_code", "codex"]);
    expect(order).toEqual(["claude_code"]);
    expect(s.statuses()).toEqual({ claude_code: "running", codex: "queued", pi: "behind" });

    installs.claude_code.ok();
    await settle();
    expect(order).toEqual(["claude_code", "codex"]);
    expect(s.statuses()).toMatchObject({ claude_code: "done", codex: "running" });

    installs.codex.ok();
    await vi.advanceTimersByTimeAsync(4000);
    expect(s.statuses()).toEqual({ pi: "behind" });
    expect(s.agentUpdates().landed).toBe(2);
  });

  it("holds pi for its running thread without holding the others", async () => {
    const s = await launch();
    s.setBusyAgents(["pi", "claude_code"]);
    s.updateAgents(["pi", "claude_code"]);
    expect(order).toEqual(["claude_code"]);
    expect(s.statuses()).toMatchObject({ pi: "waiting", claude_code: "running" });

    installs.claude_code.ok();
    await settle();
    expect(order).toEqual(["claude_code"]);

    s.setBusyAgents([]);
    expect(order).toEqual(["claude_code", "pi"]);
  });

  it("goes on after a failure, and takes a version that did not move as one", async () => {
    const s = await launch();
    s.updateAgents(["claude_code", "codex"]);
    installs.claude_code.fail("no network");
    await settle();
    installs.codex.ok(at("codex"));
    await settle();
    expect(s.statuses()).toEqual({ claude_code: "failed", codex: "failed", pi: "behind" });
    expect(s.agentUpdates().failed.claude_code).toBe("no network");
  });

  it("asks once for an agent asked for twice", async () => {
    const s = await launch();
    s.updateAgents(["claude_code"]);
    s.updateAgents(["claude_code", "codex"]);
    s.updateAgents(["codex"]);
    expect(s.agentUpdates().queued).toEqual(["codex"]);
  });

  it("checks again on coming back from Terminal", async () => {
    const s = await launch();
    s.updateAgents(["codex"]);
    installs.codex.fail("no");
    await settle();
    s.updateAgentInTerminal("codex");
    behind = [at("pi")];
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(s.statuses()).toEqual({ pi: "behind" });
    expect(s.agentUpdates().failed).toEqual({});
  });
});

describe("closing the card", () => {
  it("lasts a restart and ends at a newer version", async () => {
    let s = await launch();
    s.closeAgentUpdates(s.rows());
    expect(s.shown()).toBe(false);

    s = await launch();
    expect(s.shown()).toBe(false);

    behind = [at("pi"), at("codex", "3")];
    s = await launch();
    expect(s.shown()).toBe(true);
    expect(s.rows()).toHaveLength(2);
  });

  it("leaves a running update alone and comes back only if it fails", async () => {
    const s = await launch();
    s.updateAgents(["claude_code", "codex"]);
    s.closeAgentUpdates(s.rows());
    installs.claude_code.ok();
    await settle();
    expect(s.shown()).toBe(false);
    installs.codex.fail("no network");
    await settle();
    expect(s.shown()).toBe(true);
  });

  it("leaves out an agent turned off", async () => {
    const s = await launch();
    expect(s.agentRows(s.agentUpdates(), ["pi"]).map((r) => r.update.harness)).toEqual(["pi"]);
  });
});
