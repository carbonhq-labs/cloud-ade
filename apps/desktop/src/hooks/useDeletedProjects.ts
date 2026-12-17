import { useEffect } from "react";
import { displayPath, invoke, serverOfPath, type ServerId } from "@/lib/transport";
import type { Project } from "@/types/events";
import { useLocalStorage } from "./useLocalStorage";

export type DeletedProject = { project: Project; deleted: number };

export function useDeletedProjects(projects: Project[], merge: (server: ServerId, list: Project[]) => void) {
  const [deleted, setDeleted] = useLocalStorage<DeletedProject[]>("ade.deletedProjects", []);
  useEffect(() => {
    if (!deleted.length) return;
    const active = new Set(projects.map(p => p.path));
    if (deleted.some(d => active.has(d.project.path))) {
      setDeleted(previous => previous.filter(d => !active.has(d.project.path)));
    }
  }, [projects, deleted, setDeleted]);

  function remember(project: Project) {
    const deleted = Date.now();
    setDeleted(previous => [{ project, deleted }, ...previous.filter(d => d.project.path !== project.path)]);
  }

  async function restore(project: Project) {
    const { path, name, icon, color, pinned, space } = project;
    const server = serverOfPath(path);
    const folders = [path, ...project.folders].map(displayPath);
    let list = await invoke<Project[]>("attach_project_folders", { folders, name, icon, color }, server);
    try {
      if (space) list = await invoke<Project[]>("set_project_space", { path, space }, server);
      if (pinned) list = await invoke<Project[]>("set_project_pinned", { path, pinned }, server);
    } finally {
      // The attachment succeeded even if the machine went offline during the metadata updates.
      merge(server, list);
    }
  }

  return { deleted, remember, restore };
}
