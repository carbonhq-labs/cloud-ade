import { useSyncExternalStore } from "react";
import { channel } from "./channel";
import { parseTranscript } from "./importTranscript";
import { currentTransferScope, transferThread } from "./workspaceCloud";
import { invoke, LOCAL } from "./transport";
import type { Project } from "@/types/events";

export type Source = { id: string; date: number; repo: string | null; cwd: string; deleted: boolean; version: string | null };
export type SourceAgent = "claude_code" | "codex";
export type Batch = { key: string; repo: string | null; name: string; path: string; suggested: string; rows: Source[] };
export function groupSessions(rows: Source[], projects: Project[]) {
  const groups = new Map<string, Batch>();
  for (const row of rows) {
    const key = row.repo ? "repo:" + row.repo : row.cwd;
    let group = groups.get(key);
    if (!group) {
      const match = projects.filter(p => row.repo && p.remote?.toLowerCase() === "github.com/" + row.repo.toLowerCase());
      group = { key, repo: row.repo, name: row.repo ?? (row.cwd.split("/").pop() || row.cwd), path: row.cwd,
        suggested: projects.find(p => p.path === row.cwd)?.path ?? (match.length === 1 ? match[0].path : ""), rows: [] };
      groups.set(key, group);
    }
    group.rows.push(row);
  }
  return [...groups.values()].sort((a,b) => b.rows.length - a.rows.length);
}

type Progress = { scope: string; total: number; imported: number; failed: number; error: string; done: boolean };
let progress: Progress | undefined;
const changed = channel<void>();
export function useImportProgress() {
  return useSyncExternalStore(changed.subscribe, () => progress);
}

export async function startImport(scope: string, agent: SourceAgent, groups: Batch[], mapping: Record<string,string>, pin: string, model: string) {
  if (progress && !progress.done) return;
  const total = groups.reduce((count, g) => count + g.rows.length, 0);
  const state = { scope, total, imported: 0, failed: 0, error: "", done: false };
  function update() { progress = { ...state }; changed.emit(); }
  update();
  const grant = await invoke<string | null>("session_import_access", { scope }, LOCAL).catch(() => null);
  outer: for (const group of groups) {
    const project = mapping[group.key];
    for (const { id } of group.rows) {
      try {
        if (scope !== currentTransferScope()) throw new Error("Workspace changed.");
        if (!grant || grant !== await invoke("session_import_access", { scope }, LOCAL)) {
          state.error = "Session access changed.";
          break outer;
        }
        const source = await invoke<string>("read_source_session", { scope, agent, id }, LOCAL);
        const { messages } = parseTranscript(source);
        const { summary } = await transferThread<{ summary: string }>(scope, {
          method: "import", id, messages, agent, project: project.split("/").pop(), pin, model,
        }, grant);
        await invoke("import_thread", { project, title: summary, messages, harness: agent, source: scope + id }, LOCAL);
        state.imported++;
      } catch (e) {
        state.error = e instanceof Error ? e.message : String(e);
        state.failed++;
        if (scope !== currentTransferScope() || (e as {status?: number})?.status ||
            !await invoke("session_import_access", { scope }, LOCAL).catch(() => null)) break outer;
      }
      update();
    }
  }
  state.done = true;
  update();
}
