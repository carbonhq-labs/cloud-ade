import { describe, expect, it } from "vitest";

import { reconcileServers } from "@/lib/servers";
import type { ServerInfo } from "@/types/events";

const row = (id: string, extra: Partial<ServerInfo> = {}): ServerInfo => ({
  id, name: id, named: false, url: `wss://${id}.example`, ssh: null, on: true, status: "disconnected",
  stage: null, error: "connection lost", fix: null, release: null, beta: false, latest: null,
  restarting: false, wake: null, ...extra,
});

describe("reconcileServers", () => {
  // Rust announces the whole list on every status step; an equal list must
  // not hand React a new snapshot, or every reader re-renders per attempt.
  it("keeps the old list when an announce changes nothing", () => {
    const prev = [row("a"), row("b")];
    expect(reconcileServers(prev, [row("a"), row("b")])).toBe(prev);
  });

  it("keeps unchanged rows and replaces the one that moved", () => {
    const prev = [row("a"), row("b")];
    const next = reconcileServers(prev, [row("a"), row("b", { status: "connecting", error: null })]);
    expect(next).not.toBe(prev);
    expect(next[0]).toBe(prev[0]);
    expect(next[1]).not.toBe(prev[1]);
    expect(next[1].status).toBe("connecting");
  });

  // Comparing status alone would keep these rows and show a stale fingerprint
  // or release.
  it("replaces a row whose status held but whose detail moved", () => {
    const fix = (fingerprint: string) =>
      ({ kind: "trust_host", host: "a.example", keyType: "ssh-ed25519", fingerprint }) as const;
    const prev = [row("a", { fix: fix("SHA256:old") }), row("b")];
    const next = reconcileServers(prev, [row("a", { fix: fix("SHA256:new") }), row("b", { latest: "0.4.0" })]);
    expect(next).not.toBe(prev);
    expect(next[0].fix).toEqual(fix("SHA256:new"));
    expect(next[1].latest).toBe("0.4.0");
  });

  it("sees a row added, removed or reordered", () => {
    const prev = [row("a"), row("b")];
    expect(reconcileServers(prev, [row("a")])).toEqual([row("a")]);
    expect(reconcileServers(prev, [row("a"), row("b"), row("c")])).toHaveLength(3);
    const swapped = reconcileServers(prev, [row("b"), row("a")]);
    expect(swapped).not.toBe(prev);
    expect(swapped[0]).toBe(prev[1]);
  });
});
