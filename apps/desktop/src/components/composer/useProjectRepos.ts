import { useEffect, useRef, useState } from "react";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { invoke, type ServerId } from "@/lib/transport";
import type { GithubRepo, PrUnavailable } from "@/types/events";

/// The last list each server answered, drawn at once while a fresh one is read
/// behind it — a long account pages through `gh` for a second or two. Kept in
/// local storage so the first open after a launch is instant too; a stale
/// Attached or Cloned mark lasts only until that read lands.
const REPOS_KEY = "ade.githubRepos";
const lastRead = {
  get: (server: ServerId) => readLocalStorage<Record<string, GithubRepo[]>>(REPOS_KEY, {})[server],
  set: (server: ServerId, list: GithubRepo[]) =>
    writeLocalStorage(REPOS_KEY, { ...readLocalStorage(REPOS_KEY, {}), [server]: list }),
};

export function useProjectRepos(server: ServerId, enabled: boolean) {
  const [repos, setRepos] = useState<GithubRepo[] | null>(() => lastRead.get(server) ?? null);
  const [unavailable, setUnavailable] = useState<PrUnavailable | null>(null);
  const [loading, setLoading] = useState(false);
  // Only the newest read may land. A server switch and a recheck both start
  // one, and an older read finishing late — a failure after the recheck that
  // succeeded — would otherwise put back what the newer one replaced.
  const reads = useRef(0);

  const read = () => {
    const asked = server;
    const n = ++reads.current;
    setRepos(lastRead.get(asked) ?? null);
    setUnavailable(null);
    setLoading(true);
    invoke<GithubRepo[]>("github_repos", {}, asked)
      .then((list) => {
        if (n !== reads.current) return;
        lastRead.set(asked, list);
        setRepos(list);
      })
      .catch((e: unknown) => {
        if (n !== reads.current) return;
        // A typed reason from `gh`, or the transport's own sentence.
        setUnavailable(e && typeof e === "object" && "kind" in e ? (e as PrUnavailable) : { kind: "other", detail: String(e) });
      })
      .finally(() => n === reads.current && setLoading(false));
  };

  useEffect(() => {
    if (enabled) read();
    return () => { reads.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, server]);

  return { repos, unavailable, loading, read };
}
