import { basename } from "@/lib/format";
import type { MachineProject } from "@/lib/projectMachines";
import type { Project } from "@/types/events";
import { relativePath, splitMachinePath } from "@/lib/paths";
import { serverOfPath } from "@/lib/transport";

/// The primary folder first, then the extra ones. `folders` is absent on a
/// project from a server older than multi-folder projects.
export function projectFolders(project: Project): string[] {
  return [project.path, ...(project.folders ?? [])];
}

/// Whether `path` is `folder` or inside it, on whole path segments, so
/// `/x/app` never claims `/x/app2`. Mirrors `extra_folders_in` in Rust.
export function within(path: string, folder: string): boolean {
  return relativePath(path, folder) !== null;
}

/// A folder as the hover card draws it: the home directory as `~`. Read off the
/// path's shape rather than asked of the OS, since a remote project's home is
/// the server's.
export function shortFolder(path: string): string {
  return path.replace(/^(\/Users|\/home)\/[^/]+(?=\/|$)/, "~")
    .replace(/^[a-z]:[\\/]Users[\\/][^\\/]+(?=[\\/]|$)/i, "~");
}

/// The project whose folders hold a session's path: the one with the deepest
/// folder that contains it. Matching any folder, not only the primary, is what
/// keeps a session listed under its project after the primary changes. A
/// folder two projects share belongs to the one whose primary it is, so
/// borrowing another project's folder never takes its sessions; past that, to
/// the smaller project path, which is how `extra_folders_in` breaks it too.
export function projectHolding(projects: MachineProject[], path: string): MachineProject | undefined {
  let best: MachineProject | undefined;
  let depth = -1;
  let primary = false;
  for (const project of projects) {
    const primaries = new Set((project.machines ?? [project]).map((m) => m.path));
    for (const folder of project.lookupFolders ?? projectFolders(project)) {
      const own = primaries.has(folder);
      const better = folder.length !== depth ? folder.length > depth
        : own !== primary ? own
        : best !== undefined && project.path < best.path;
      if (better && within(path, folder)) {
        best = project;
        depth = folder.length;
        primary = own;
      }
    }
  }
  return best;
}

/// The project to draw and group a session under: the one holding its folder,
/// else `namesakeOf`. Where work will run asks `projectHolding`, since a name
/// alone must never send it to another machine.
export function projectOf(projects: MachineProject[], path: string): MachineProject | undefined {
  return projectHolding(projects, path) ?? namesakeOf(projects, path);
}

/// `projectOf` for a view holding both lists. A Cloud task whose project was
/// removed is in no merged record, only its own.
export function projectFor(
  { machineProjects, projects }: { machineProjects: MachineProject[]; projects: Project[] }, path: string,
): MachineProject | undefined {
  return projectOf(machineProjects, path) ?? projectHolding(projects, path);
}

/// The project a folder never attached on its own machine still belongs to, as
/// where an agent started a thread there by path. Matched by name, as `cluster`
/// joins a checkout with no remote, and never where the name is shared, that
/// machine already holds a checkout, or the folder is known to be another repo.
function namesakeOf(projects: MachineProject[], path: string): MachineProject | undefined {
  const name = folderNameOf(path);
  const named = name ? projects.filter((p) => p.name === name) : [];
  if (named.length !== 1) return undefined;
  const [project] = named;
  const server = serverOfPath(path);
  if ((project.machines ?? [project]).some((m) => serverOfPath(m.path) === server)) return undefined;
  return project.strangers?.some((folder) => within(path, folder)) ? undefined : project;
}

/// Whether a path is a folder Carbon made and named after an id: `tasks/<id>` for
/// a thread without a project, `atoms/<id>` for an Atom. No reader should see it.
export function isOwnFolder(path: string): boolean {
  return /[\\/](?:tasks|atoms)[\\/][\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}[\\/]*$/i.test(splitMachinePath(path).path);
}

/// What to call a folder no attached project holds: its own name, or null for a
/// folder Carbon made for a thread or an Atom.
export function folderNameOf(path: string): string | null {
  return isOwnFolder(path) ? null : basename(path);
}

/// What to call the project a path sits in: its name, renamed or not, or
/// `folderNameOf` where no attached project holds it.
export function projectNameOf(projects: MachineProject[], path: string): string | null {
  return projectOf(projects, path)?.name || folderNameOf(path);
}
