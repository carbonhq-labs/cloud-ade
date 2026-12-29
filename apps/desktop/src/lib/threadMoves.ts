import { useEffect, useState, useSyncExternalStore } from "react";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { channel } from "./channel";
import { shorten } from "./shorten";
import { invoke, LOCAL } from "./transport";
import { currentTransferScope, transferScope, transferThread, type Workspace } from "./workspaceCloud";
import type { Project, SessionIndexItem } from "@/types/events";

type Reference = { id: string; version: string; harness: string; date: number; repo: string; from: "cloud" | "device" };
const changed = channel<void>();
const key = (scope: string) => "carbon.threadMoves." + scope;
const options = (scope: string) => readLocalStorage(key(scope), { checkpoints: 0, automatic: false });
const restored = new Set<string>();
const saved = new Map<string,string>();
let revision = 0;
let message = "";

function refresh() { revision++; changed.emit(); }
export function useMoveOptions(scope: string) {
  useSyncExternalStore(changed.subscribe, () => revision);
  const prefs = options(scope);
  return { ...prefs, message, update(patch: Partial<typeof prefs>) {
    writeLocalStorage(key(scope), { ...prefs, ...patch });
    message = "";
    refresh();
  } };
}

/// Whether a new Cloud thread comes back to this device by itself.
export const automaticMove = (scope: string) => options(scope).automatic ? { returnToDevice: true } : undefined;

export function useCloudMoves(scope: string, repo?: string, harness?: string) {
  const { automatic } = useMoveOptions(scope);
  const [list, set] = useState<Reference[]>([]);
  const [selected, select] = useState("");
  useEffect(() => {
    let live = true;
    select("");
    set([]);
    if (repo && scope && scope === currentTransferScope()) {
      void transferThread<Reference[]>(scope, { method:"list" }).then(rows => {
        if (live) set(rows.filter(r => r.from === "device" && r.repo === repo && r.harness === harness));
      }).catch(() => {});
    }
    return () => { live = false; };
  },[scope,repo,harness]);
  const source = scope === currentTransferScope() ? list.find(r => r.id === selected && r.repo === repo && r.harness === harness) : undefined;
  return { list, selected, select, move: repo && (automatic || source) ? {
    returnToDevice: automatic, source: source && { id:source.id, version:source.version },
  } : undefined };
}

export async function syncThreads(scope: string, repos: string[], live: () => boolean) {
  const { checkpoints, automatic } = options(scope);
  if (!repos.length || (!checkpoints && !automatic)) return;
  const projects = await invoke<Project[]>("list_projects", {}, LOCAL);
  const local = (repo: string) => projects.filter(p => p.remote?.toLowerCase() === "github.com/" + repo.toLowerCase());
  if (automatic && live()) {
    const list = await transferThread<Reference[]>(scope, { method:"list" });
    for (const ref of list) {
      if (ref.from !== "cloud" || !repos.includes(ref.repo) || !live()) continue;
      const matches = local(ref.repo);
      if (matches.length !== 1) continue;
      const marker = key(scope) + "." + ref.version;
      if (!restored.has(marker) && !readLocalStorage(marker,false)) {
        const { checkpoint, repo } = await transferThread<{checkpoint:{ title:string }; repo:string}>(scope,{ method:"get", ...ref });
        if (!live() || repo !== ref.repo) return;
        checkpoint.title = "From Cloud · " + shorten(checkpoint.title, 800);
        await invoke("managed_restore", { cwd:matches[0].path, checkpoint, inPlace:false }, LOCAL);
        restored.add(marker);
        writeLocalStorage(marker,true);
        message = "Moved a thread from Cloud to a new worktree in " + repo + ".";
        refresh();
      }
      await transferThread(scope,{ method:"delete", ...ref });
    }
  }
  if (!checkpoints || !live()) return;
  const items = await invoke<SessionIndexItem[]>("list_session_index_items", { archived:false }, LOCAL);
  const candidates = items.filter(s => !s.hidden && !s.archived && !s.worktreeRemoved && !s.parentSessionId &&
    s.status !== "in_progress" && Date.parse(s.modified) >= Math.max(checkpoints, Date.now()-86400000));
  let attempts = 0;
  for (const s of candidates.sort((a,b) => b.modified.localeCompare(a.modified))) {
    const id = s.sessionId;
    if (!live() || attempts >= 4) return;
    if (saved.get(scope+id) === s.modified) continue;
    const repo = repos.find(r => local(r).some(p => p.path === s.projectPath));
    if (!repo) continue;
    attempts++;
    const checkpoint = await invoke("managed_capture", { sessionId:id }, LOCAL).catch(() => null);
    if (!live()) return;
    if (!checkpoint) {
      saved.set(scope+id,s.modified);
      message = "Some threads couldn’t be checkpointed. Carbon will retry when they change.";
      refresh();
      continue;
    }
    await transferThread(scope,{ method:"save", id, repo, checkpoint });
    saved.set(scope+id,s.modified);
  }
}

export function useThreadMoves(workspace?: Workspace, user?: string) {
  const scope = workspace?.modelSettings && user && transferScope(user, workspace.id);
  const { checkpoints, automatic } = useMoveOptions(scope ?? "");
  const repos = workspace?.projects.filter(p => p.creator === user && !p.archived && p.audience === "private").map(p => p.repo).join(",");
  useEffect(() => {
    if (!scope || !repos || (!automatic && !checkpoints)) return;
    let active = true;
    let busy = false;
    const live = () => active && scope === currentTransferScope();
    async function run() {
      if (busy || !live() || !scope || !repos) return;
      busy = true;
      try { await syncThreads(scope, repos.split(","), live); }
      catch { if (live()) { message = "Couldn’t sync a thread. Check the connection and matching Git commit."; refresh(); } }
      finally { busy = false; }
    }
    void run();
    const timer = setInterval(run,30000);
    return () => { active = false; clearInterval(timer); };
  }, [scope, repos, automatic, checkpoints]);
}
