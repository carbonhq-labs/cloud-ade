import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { cloudAgents, savedSignIns, takesAgentLogin } from "./cloudAccounts";
import type { Harness } from "@/types/events";
import type { Overview } from "./workspaceCloud";

const every = ["chatgpt", "claude_subscription", "grok_subscription", "pi_keys", "antigravity", "devin"];
const account = (over: Partial<Overview>) => ({ macLogins: true, claudeSubscriptions: true, agentLogins: every,
  versions: Object.fromEntries(every.map(name => [name, "v"])), ...over }) as Overview;

it("names every sign-in the way the Cloud service does", () => {
  const service = readFileSync(new URL("../../../cloud/hostedLogins.mjs", import.meta.url), "utf8");
  const listed = savedSignIns(account({}));
  expect(listed).toHaveLength(7);
  for (const { agent, harness, connection } of listed) expect(service).toContain(`  ${agent}: ["${harness}", "${connection}"],\n`);
});

it("leaves out what the service has not switched on", () => {
  expect(savedSignIns(account({ agentLogins: undefined, claudeSubscriptions: false })).map(s => s.agent)).toEqual(["codex"]);
  expect(savedSignIns(account({ macLogins: false }))).toEqual([]);
});

it("keeps a saved sign-in in reach once the service stops offering it", () => {
  const off = account({ agentLogins: [], versions: { devin: "v" } });
  expect(takesAgentLogin(off, "acp:devin")).toBe(true);
  expect(takesAgentLogin(off, "grok")).toBe(false);
  expect(takesAgentLogin(off, "toString")).toBe(false);
});

it("offers a Cloud thread every agent Cloud can run for the reader", () => {
  const local: Harness[] = ["claude_code", "codex", "pi", "fx", "grok"];
  // Offered but not connected yet still shows, and says to connect it, as Codex does.
  expect(cloudAgents(account({ versions: {} }), local)).toEqual(["claude_code", "codex", "pi", "grok"]);
  // Saved in Cloud is enough: this Mac need not have the agent turned on.
  expect(cloudAgents(account({}), ["codex"])).toEqual(["codex", "grok", "pi", "acp:antigravity-acp", "acp:devin"]);
  // A service from before these sign-ins runs the two it always did.
  expect(cloudAgents(account({ agentLogins: undefined }), local)).toEqual(["claude_code", "codex"]);
});
