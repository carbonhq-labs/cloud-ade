import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { CloudUpload, CornerUpLeft, Copy, Download, Trash2 } from "lucide-react";
import { translate as tr } from "@/lib/i18n";
import type { LocatedPage, Page, PageTarget } from "@/lib/pages";
import { workspaceOf } from "@/lib/spaceSession";
import { LOCAL, type ServerId } from "@/lib/transport";
import { downloadItem, moveToPersonal, moveToWorkspace, trashItem, type Movable } from "@/lib/workspaceItems";
import type { WorkspaceItem } from "@/types/events";
import type { ItemAction } from "./ItemMenu";

/// What a card in Personal offers while a workspace is open.
export function personalActions(workspace: ServerId | undefined, item: Movable, copies: boolean, done: () => void): ItemAction[] {
  if (!workspace) return [];
  return [{ label: copies ? tr("Copy to workspace") : tr("Move to workspace"), icon: <CloudUpload />,
    run: async () => { await moveToWorkspace(workspace, item); done(); } }];
}

/// What a card in the workspace offers. Anyone may copy it; taking it away is for its creator and admins.
export function sharedActions(workspace: ServerId, item: WorkspaceItem, done: () => void): ItemAction[] {
  const then = (action: Promise<unknown>) => action.then(done);
  return [
    { label: tr("Download"), icon: <Download />, run: async () => revealItemInDir(await downloadItem(workspace, item.id)) },
    { label: tr("Copy to Personal"), icon: <Copy />, run: () => then(moveToPersonal(workspace, item.id, { keep: true })) },
    ...(item.removable ? [
      { label: tr("Move to Personal"), icon: <CornerUpLeft />, run: () => then(moveToPersonal(workspace, item.id)) },
      { label: tr("Move to trash"), icon: <Trash2 />, destructive: true, run: () => then(trashItem(workspace, item.id, true)) },
    ] : []),
  ];
}

/// Where an open document may go: into the workspace, or back out of it. `settle` saves the last words first.
export function documentActions(page: LocatedPage<Page>, workspace: ServerId | undefined, settle: () => Promise<void>, onMoved: (to: PageTarget) => void): ItemAction[] {
  if (page.trashed) return [];
  // Personal may file it under another id, where this one is taken.
  const go = (action: () => Promise<{ id?: string }>, server: ServerId) => async () => { await settle(); onMoved({ id: (await action()).id ?? page.id, server }); };
  if (workspaceOf(page.server)) {
    return [
      ...(page.shared?.removable ? [{ label: tr("Move to Personal"), icon: <CornerUpLeft />, run: go(() => moveToPersonal(page.server, page.id), LOCAL) }] : []),
      { label: tr("Copy to Personal"), icon: <Copy />, run: async () => { await settle(); await moveToPersonal(page.server, page.id, { keep: true }); } },
    ];
  }
  if (!workspace || page.server !== LOCAL) return [];
  return [{ label: tr("Move to workspace"), icon: <CloudUpload />, run: go(() => moveToWorkspace(workspace, { kind: "page", id: page.id }), workspace) }];
}
