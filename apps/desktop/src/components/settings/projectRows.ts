import { useEffect, useState } from "react";
import type { Setup } from "@/components/cloud/ProjectSetupTypes";
import { uniqueProject } from "@/components/cloud/SetupReview";
import { machinesOf, remoteOf, type MachineProject } from "@/lib/projectMachines";
import { invoke } from "@/lib/transport";
import { request, type Project as CloudProject } from "@/lib/workspaceCloud";

export type ProjectRow = {
  key: string;
  name: string;
  local?: MachineProject;
  cloud?: CloudProject;
  repositories: string[];
  updated: number;
  snapshot: string;
};

function githubSlug(project: MachineProject) {
  const remote = remoteOf(project);
  return remote?.startsWith("github.com/") ? remote.slice(11) : undefined;
}

function snapshot(setup?: Setup) {
  if (!setup?.snapshots) return "Off";
  const builds = setup.builds.filter(build => build.version === setup.version);
  if (builds.some(build => build.state === "active")) return "Ready";
  if (builds.some(build => build.state === "building")) return "Building";
  return builds[0]?.state === "failed" ? "Failed" : "Inactive";
}

export function projectRows(projects: MachineProject[], cloud: CloudProject[], folders: Map<string, string>, setups: Map<string, Setup>) {
  const linked = new Set<string>();
  const rows: ProjectRow[] = [];
  function add(local?: MachineProject, hosted?: CloudProject) {
    const setup = hosted && setups.get(hosted.id);
    const checkouts = local ? machinesOf(local) : [];
    const primary = local && (githubSlug(local) || remoteOf(local));
    const repos = [hosted?.repo || primary, ...checkouts.flatMap(p => p.folders.map(f => folders.get(f))),
      ...setup?.repositories.map(r => r.repo) ?? []];
    const repositories = [...new Set(repos.filter((repo): repo is string => !!repo))];
    const name = local?.name || (hosted?.name !== hosted?.repo && hosted?.name) || hosted?.repo.split("/").pop() || "Untitled project";
    rows.push({
      key: local ? "path:" + local.path : "cloud:" + hosted!.id,
      name, local, cloud: hosted, repositories,
      updated: Math.max((hosted?.updated ?? 0) * 1000, ...checkouts.map(p => Date.parse(p.lastSelected) || 0)),
      snapshot: snapshot(setup),
    });
  }
  for (const project of projects) {
    const match = uniqueProject(cloud, githubSlug(project));
    if (match) linked.add(match.id);
    add(project, match);
  }
  for (const project of cloud) if (!linked.has(project.id) && !project.archived) add(undefined, project);
  return rows;
}

// Only secondary folders need a lookup. The server already includes the primary remote.
export function useFolderRepos(projects: MachineProject[]) {
  const [repos, setRepos] = useState(new Map<string, string>());
  useEffect(() => {
    let current = true;
    const paths = new Set(projects.flatMap(p => machinesOf(p).flatMap(m => m.folders)));
    const found = new Map<string, string>();
    if (!paths.size) return;
    void Promise.all(Array.from(paths, async cwd => {
      const repo = await invoke<string | null>("github_repo", { cwd }).catch(() => null);
      if (repo) found.set(cwd, repo);
    })).then(() => { if (current) setRepos(found); });
    return () => { current = false; };
  }, [projects]);
  return repos;
}

export function useProjectSetups(workspace: string | undefined, projects: CloudProject[]) {
  const [setups, setSetups] = useState(new Map<string, Setup>());
  useEffect(() => {
    if (!workspace) return;
    let current = true;
    const found = new Map<string, Setup>();
    void Promise.all(projects.filter(p => !p.archived && p.setupVersion).map(async p => {
      const setup = await request<Setup>("projectSetup", { workspace, project: p.id }).catch(() => null);
      if (setup) found.set(p.id, setup);
    })).then(() => { if (current) setSetups(found); });
    return () => { current = false; };
  }, [workspace, projects]);
  return setups;
}
