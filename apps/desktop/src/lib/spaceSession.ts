import { scopedSession } from "@/lib/scopedSession";

const session = scopedSession();
export const spaceSession = session.get;
export const selectSpaces = session.select;

const PREFIX = "workspace-";
/// A Cloud workspace's Spaces, named the way a connected server is, so a document there opens, saves
/// and reports changes through the same code. This Mac's server speaks to the workspace for it.
export const workspaceServer = (workspace: string) => PREFIX + workspace;
export const workspaceOf = (server: string) => (server.startsWith(PREFIX) ? server.slice(PREFIX.length) : null);
