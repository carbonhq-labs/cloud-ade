import { pathKey } from "@/lib/paths";
import type { Project } from "@/types/events";

export function moveProjectPath(names: string[], name: string, delta: number): string[] {
  const from = names.indexOf(name);
  const to = from + delta;
  if (from === -1 || to < 0 || to >= names.length) return names;

  const next = [...names];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/// A sidebar drop names its neighbour because the sidebar can hide intervening projects.
export function projectMove(projects: Project[], path: string, target: string) {
  const from = projects.findIndex((p) => p.path === path);
  const to = projects.findIndex((p) => p.path === target);
  if (from < 0 || to < 0 || from === to) return null;
  const pinned = projects[to].pinned;
  // The sidebar draws pins first, independently of saved order.
  const crossing = projects[from].pinned !== pinned;
  const after = crossing ? !pinned : from < to;
  const slot = to - Number(from < to) + Number(after);
  return { delta: slot - from, pinned: crossing ? pinned : undefined };
}

/// Where the reader's project order is stored.
export const PROJECT_ORDER_KEY = "ade.projectOrder";

/// Projects in the order the reader dragged them into.
///
/// Each server's `projects.json` holds only its own share and the merge puts
/// local first, so no server can say where a remote project sits among local
/// ones — that order is this device's. A path it does not name keeps its merged
/// place after the ones it does, which is where a newly attached project lands.
export function orderProjects(projects: Project[], order: string[]): Project[] {
  const rank = new Map(order.map((path, i) => [pathKey(path), i]));
  const at = (p: Project) => rank.get(pathKey(p.path)) ?? order.length;
  return [...projects].sort((a, b) => at(a) - at(b));
}
