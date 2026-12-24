import { expect, it } from "vitest";
import { handoffAccess, handoffMode, handoffOptions } from "./agentHandoff";
import type { ConfigOption } from "@/types/events";

it("keeps the more restrictive saved or unsent mode", () => {
  expect(handoffMode("plan", "bypassPermissions")).toBe("plan");
  expect(handoffMode("auto", "plan")).toBe("plan");
  expect(handoffMode("manual", "auto")).toBe("manual");
});

it("retains read-only tooling for agents that support inherited Plan mode", () => {
  for (const agent of ["claude_code", "pi", "codex"] as const) {
    expect(handoffAccess(agent, "plan")).toEqual({ blocked: false, mode: "plan", confirmation: null });
  }
  for (const agent of ["fx", "grok", "vibe", "acp:example"] as const) {
    expect(handoffAccess(agent, "plan").blocked).toBe(true);
  }
  expect(handoffAccess("codex", "dontAsk").mode).toBe("dontAsk");
  expect(handoffAccess("grok", "dontAsk").mode).toBe("manual");
});

it("requires consent before pi gains full access or an ACP agent takes control", () => {
  for (const mode of ["manual", "auto", "dontAsk"] as const) {
    expect(handoffAccess("pi", mode).confirmation).toBeTruthy();
  }
  expect(handoffAccess("pi", "bypassPermissions").confirmation).toBeNull();
  expect(handoffAccess("acp:example", "manual").confirmation).toBeTruthy();
});

it("validates the chosen ACP model without overwriting saved options", () => {
  const saved = { engine: "old", other: "keep" };
  const options: ConfigOption[] = [{ id: "engine", name: "Model", category: "model", description: null,
    currentValue: "old", pendingValue: null, rejection: null, options: [{ value: "new", name: "New", description: null }] }];
  expect(handoffOptions(saved, options, "new")).toEqual({ engine: "new", other: "keep" });
  expect(handoffOptions(saved, options)).toEqual({ engine: "old", other: "keep" });
  expect(() => handoffOptions(saved, options, "gone")).toThrow("no longer available");
});
