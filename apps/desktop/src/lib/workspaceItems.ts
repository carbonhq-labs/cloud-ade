import { invoke, type ServerId } from "@/lib/transport";
import type { WorkspaceItem } from "@/types/events";

/// Something in Personal to move, as this Mac's server names it. An image a Page or a session
/// still uses is copied instead, and stays where it is.
export type Movable =
  | { kind: "page"; id: string }
  | { kind: "image"; path: string; name: string }
  | { kind: "video"; id: string }
  | { kind: "canvas"; projectPath: string; folder: string; name: string };

export const moveToWorkspace = (workspace: ServerId, item: Movable) => invoke<WorkspaceItem>("move_in", item, workspace);

/// Brings an item to Personal; `keep` leaves the workspace's in place. A canvas needs the project to go in.
export const moveToPersonal = (workspace: ServerId, id: string, { keep = false, projectPath }: { keep?: boolean; projectPath?: string } = {}) =>
  // The project is this Mac's own, whatever scheme the workspace is addressed by.
  invoke<{ id?: string; path?: string; folder?: string; name?: string }>("move_out", { id, keep, ...(projectPath && { projectPath }) }, workspace);

export const trashItem = (workspace: ServerId, id: string, trashed: boolean) => invoke<WorkspaceItem>("trash", { id, trashed }, workspace);
export const removeItem = (workspace: ServerId, item: Pick<WorkspaceItem, "id" | "revision">) =>
  invoke<void>("remove", { id: item.id, revision: item.revision }, workspace);
export const renameItem = (workspace: ServerId, item: Pick<WorkspaceItem, "id" | "revision">, title: string) =>
  invoke<WorkspaceItem>("update_item", { id: item.id, revision: item.revision, title }, workspace);

/// Saves an image or a video to this Mac's Downloads folder and answers its path.
export const downloadItem = (workspace: ServerId, id: string) => invoke<string>("download", { id }, workspace);
