import { useEffect, useSyncExternalStore } from "react";

import { channel } from "@/lib/channel";
import { invoke } from "@/lib/transport";
import type { GithubReference } from "@/types/events";

/// What the `#123`s in replies point at. Asked of GitHub only for a number on
/// screen that nothing else in the app knows, and in one read per repository.

export type ReferenceTarget = {
  /// A checkout on the server that should ask.
  cwd: string;
  /// `owner/name`, or null for the repository `cwd` sits in.
  repo: string | null;
  number: number;
};

/// A reply being streamed says `#2` and `#25` on its way to `#259`. Waiting this
/// long lets most of those go before anything is asked.
const SETTLE_MS = 250;
const SETTLED_FRESH_MS = 10 * 60_000;
/// For what can still change: an open one, a number not there yet, a failed read.
const FRESH_MS = 10_000;
/// The backend's `REFERENCES_CAP`.
const BATCH = 50;

/// `found` is undefined where the read failed, null where GitHub knows no such number.
type Entry = { found?: GithubReference | null; at: number };

const entries = new Map<string, Entry>();
const wanted = new Map<string, { target: ReferenceTarget; count: number; since: number }>();
const asking = new Set<string>();
const changed = channel<void>();

const keyOf = ({ cwd, repo, number }: ReferenceTarget) =>
  JSON.stringify([cwd, repo?.toLowerCase() ?? null, number]);

const isSettled = (entry: Entry | undefined) => !!entry?.found && entry.found.state !== "OPEN";

/// How long the answer for `key` still counts, zero where it is due.
function freshFor(key: string) {
  const entry = entries.get(key);
  return entry ? Math.max(0, entry.at + (isSettled(entry) ? SETTLED_FRESH_MS : FRESH_MS) - Date.now()) : 0;
}

/// Counts one more reader of `target` until the returned function is called.
export function wantReference(target: ReferenceTarget): () => void {
  const key = keyOf(target);
  const want = wanted.get(key) ?? { target, count: 0, since: Date.now() };
  want.count += 1;
  wanted.set(key, want);
  // "Merging #259" and "#259 is merged" can come seconds apart, so a mention of
  // something still open waits out the last answer rather than settling for it.
  const wait = freshFor(key);
  const timer = wait && isSettled(entries.get(key)) ? undefined : setTimeout(ask, Math.max(wait, SETTLE_MS));
  return () => {
    clearTimeout(timer);
    want.count -= 1;
    if (!want.count) wanted.delete(key);
  };
}

function ask() {
  const groups = new Map<string, ReferenceTarget[]>();
  for (const [key, { target, since }] of wanted) {
    // Half, so mentions drawn together share a read while one still being typed waits.
    if (asking.has(key) || freshFor(key) || Date.now() - since < SETTLE_MS / 2) continue;
    asking.add(key);
    const group = JSON.stringify([target.cwd, target.repo?.toLowerCase() ?? null]);
    groups.set(group, [...(groups.get(group) ?? []), target]);
  }
  for (const targets of groups.values()) {
    for (let at = 0; at < targets.length; at += BATCH) void read(targets.slice(at, at + BATCH));
  }
}

async function read(targets: ReferenceTarget[]) {
  const { cwd, repo } = targets[0];
  const found = await invoke<GithubReference[]>("github_references", {
    cwd, repo, numbers: targets.map((t) => t.number),
  }).catch(() => null);
  for (const target of targets) {
    const key = keyOf(target);
    asking.delete(key);
    entries.set(key, {
      // A failed read keeps the last answer on screen.
      found: found ? found.find((r) => r.number === target.number) ?? null : entries.get(key)?.found,
      at: Date.now(),
    });
  }
  changed.emit();
}

export function readReference(target: ReferenceTarget) {
  return entries.get(keyOf(target))?.found;
}

/// What `target` is on GitHub, or undefined while that is unknown.
export function useGithubReference(target: ReferenceTarget | null): GithubReference | undefined {
  const key = target && keyOf(target);
  useEffect(() => (target ? wantReference(target) : undefined), [key]);
  return useSyncExternalStore(changed.subscribe, () => (target && readReference(target)) || undefined);
}
