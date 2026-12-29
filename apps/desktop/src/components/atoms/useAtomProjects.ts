import { useEffect, useMemo, useRef } from "react";
import { useCloudAtoms } from "@/lib/cloudThreads";
import { remoteOf, type MachineProject } from "@/lib/projectMachines";
import { useServers } from "@/lib/servers";
import { invoke } from "@/lib/transport";
import { useCloudAccount } from "@/lib/workspaceCloud";

type GithubProject = { name: string; repo: string };

/// Every project with a GitHub repository, from the app and from Cloud, once each.
export function githubProjects(projects: readonly MachineProject[], cloud: readonly { repo: string; archived?: boolean | number | null }[] = []): GithubProject[] {
  const found = new Map<string, GithubProject>();
  for (const p of projects) {
    const remote = remoteOf(p);
    if (!remote?.toLowerCase().startsWith("github.com/")) continue;
    const repo = remote.slice("github.com/".length);
    if (!found.has(repo.toLowerCase())) found.set(repo.toLowerCase(), { name: p.name, repo });
  }
  for (const { repo, archived } of cloud) if (repo && !archived && !found.has(repo.toLowerCase()))
    found.set(repo.toLowerCase(), { name: repo.split("/").pop() ?? repo, repo });
  return [...found.values()].sort((a, b) => a.repo.localeCompare(b.repo));
}

/// Tells each Cloud Atom which projects it may work on. Its machine starts
/// empty, so it clones the one a request needs.
export function useAtomProjects(projects: readonly MachineProject[]) {
  const { w } = useCloudAccount(true);
  const atoms = useCloudAtoms();
  const servers = useServers();
  const list = useMemo(() => JSON.stringify(githubProjects(projects, w?.projects)), [projects, w?.projects]);
  const awake = atoms.filter(a => servers.some(s => s.id === a.server && s.status === "connected")).map(a => a.server).join("\n");
  const told = useRef(new Map<string, string>());
  useEffect(() => {
    const ids = awake.split("\n").filter(Boolean);
    // One that slept may have come back on a new disk, so it is told again.
    for (const id of told.current.keys()) if (!ids.includes(id)) told.current.delete(id);
    for (const id of ids) {
      if (told.current.get(id) === list) continue;
      told.current.set(id, list);
      invoke("atom_projects", { projects: JSON.parse(list) }, id).catch(e => { told.current.delete(id); console.error(e); });
    }
  }, [awake, list]);
}
