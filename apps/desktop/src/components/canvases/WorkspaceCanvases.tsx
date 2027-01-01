import { useEffect, useRef, useState } from "react";
import { Copy, CornerUpLeft, Ellipsis, Pencil, RotateCcw, Trash2 } from "lucide-react";

import { PenNib2Outline18 } from "@/components/icons/nucleo";
import { TitleInput } from "@/components/layout/ViewTabs";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useWorkspaceItems } from "@/hooks/useWorkspaceItems";
import { relativeTime } from "@/lib/format";
import { translate, useTranslate } from "@/lib/i18n";
import { projectLabel } from "@/lib/servers";
import { settleCanvas } from "@/lib/sharedCanvas";
import { invoke, type ServerId } from "@/lib/transport";
import { cn } from "@/lib/utils";
import { moveToPersonal, removeItem, renameItem, trashItem } from "@/lib/workspaceItems";
import type { Project, WorkspaceItem } from "@/types/events";
import CanvasPicker from "./CanvasPicker";

export function editedAt(time: number) {
  const age = relativeTime(new Date(time).toISOString());
  if (age === translate("now")) return translate("Edited just now");
  return /^\d+[mhd]$/.test(age) ? translate("Edited {{0}} ago", age) : translate("Edited {{0}}", age);
}

/** A shared canvas's picture, asked for once its card nears the screen and again when it changes. */
function SharedPreview({ item, server }: { item: WorkspaceItem; server: ServerId }) {
  const slot = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(false);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!slot.current) return;
    const watch = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) setSeen(true); }, { rootMargin: "200px" });
    watch.observe(slot.current);
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    if (!seen) return;
    let current = true;
    invoke<string | null>("canvas_picture", { id: item.id }, server).then((next) => { if (current) setSrc(next); }, () => {});
    return () => { current = false; };
  }, [seen, item.id, item.revision, server]);
  return <span ref={slot} className="relative flex aspect-[1.75] w-full items-center justify-center overflow-hidden rounded-md border border-hairline bg-background">
    {src ? <img src={src} alt="" draggable={false} className="absolute inset-0 size-full object-contain" />
      : <PenNib2Outline18 className="size-6 text-muted-foreground/35" />}
  </span>;
}

/** The canvases a workspace shares, on the library's own cards. */
export function WorkspaceCanvases({ workspace, active, query, trash, layout, collection, projects, failure, onFailure, onOpen, onMoved, onAttach }: {
  workspace: { server: ServerId; name: string };
  active: boolean;
  query: string;
  trash: boolean;
  layout: "grid" | "list";
  collection: string;
  /** This Mac's own, where a canvas can be moved to. */
  projects: Project[];
  failure: string;
  onFailure: (message: string) => void;
  onOpen: (item: WorkspaceItem) => void;
  onMoved: () => void;
  onAttach: () => void;
}) {
  const tr = useTranslate();
  const { server } = workspace;
  const { items, error, loading, refresh } = useWorkspaceItems(server, active);
  const [renaming, setRenaming] = useState<string | null>(null);
  const pendingRename = useRef<string | null>(null);
  const [leaving, setLeaving] = useState<{ item: WorkspaceItem; keep: boolean; project: string } | null>(null);
  const [deleting, setDeleting] = useState<WorkspaceItem | null>(null);
  const [busy, setBusy] = useState(false);
  const listed = items.filter((item) => item.kind === "canvas" && item.trashed === trash &&
    `${item.title} ${item.creatorName ?? ""}`.toLowerCase().includes(query));
  const run = async (action: () => Promise<unknown>) => {
    onFailure("");
    setBusy(true);
    try { await action(); return true; } catch (reason) { onFailure(String(reason)); return false; }
    finally { setBusy(false); void refresh(); }
  };
  const leave = (item: WorkspaceItem, keep: boolean) => {
    if (projects.length) setLeaving({ item, keep, project: projects[0].path });
    else onAttach();
  };

  return <>
    {(failure || error) && <p role="alert" className="mb-3 text-ui text-destructive">{failure || error}</p>}
    <div className={collection}>
      {listed.map((item) => {
        const editing = renaming === item.id;
        const body = <>
          {layout === "list" && <PenNib2Outline18 className="size-4 shrink-0 text-muted-foreground" />}
          <span className="block min-w-0 flex-1 py-2.5 pr-9 pl-3">
            {editing ? <span className="-mx-1 block w-fit max-w-full truncate rounded-sm px-1 text-ui font-medium ring-1 ring-ring/60">
              <TitleInput title={item.title} label={tr("Canvas name")} onDone={() => setRenaming(null)} onSave={(to) => void run(() => renameItem(server, item, to))} />
            </span> : <span className="block truncate text-ui font-medium">{item.title}</span>}
            <span className="block truncate text-xs text-muted-foreground">{[item.editorName ?? item.creatorName, editedAt(Date.parse(item.modified))].filter(Boolean).join(" · ")}</span>
          </span>
          {layout === "grid" && <span aria-hidden className="w-full px-2 pb-2"><SharedPreview item={item} server={server} /></span>}
        </>;
        const shape = cn("flex w-full text-left", layout === "grid" ? "flex-col" : "items-center gap-3 px-3");
        return <article key={item.id} className="group relative min-w-0 overflow-hidden rounded-lg border border-hairline bg-surface-frame/30 hover:border-foreground/20">
          {editing ? <div className={shape}>{body}</div>
            : <button disabled={trash} onClick={() => onOpen(item)} className={cn(shape, "cursor-pointer disabled:cursor-default")}>{body}</button>}
          {(!trash || item.removable) && <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button aria-label={tr("Actions for {{0}}", item.title)} variant="ghost" size="icon-xs" disabled={busy} className="absolute top-2 right-2 text-muted-foreground"><Ellipsis /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44" onCloseAutoFocus={(event) => {
              if (!pendingRename.current) return;
              event.preventDefault();
              setRenaming(pendingRename.current);
              pendingRename.current = null;
            }}>
              {trash ? <>
                <DropdownMenuItem className="text-ui" onSelect={() => void run(() => trashItem(server, item.id, false))}><RotateCcw />{tr("Restore")}</DropdownMenuItem>
                <DropdownMenuItem className="text-ui" variant="destructive" onSelect={() => setDeleting(item)}><Trash2 />{tr("Delete forever")}</DropdownMenuItem>
              </> : <>
                <DropdownMenuItem className="text-ui" onSelect={() => { pendingRename.current = item.id; }}><Pencil />{tr("Rename")}</DropdownMenuItem>
                <DropdownMenuItem className="text-ui" onSelect={() => leave(item, true)}><Copy />{tr("Copy to Personal")}</DropdownMenuItem>
                {item.removable && <>
                  <DropdownMenuItem className="text-ui" onSelect={() => leave(item, false)}><CornerUpLeft />{tr("Move to Personal")}</DropdownMenuItem>
                  <DropdownMenuItem className="text-ui" variant="destructive" onSelect={() => void run(() => trashItem(server, item.id, true))}><Trash2 />{tr("Move to trash")}</DropdownMenuItem>
                </>}
              </>}
            </DropdownMenuContent>
          </DropdownMenu>}
        </article>;
      })}
    </div>
    {!listed.length && !error && <div className="flex min-h-52 flex-col items-center justify-center gap-2 text-center text-ui text-muted-foreground">
      {trash ? <Trash2 className="size-6" /> : <PenNib2Outline18 className="size-6" />}
      {loading ? tr("Loading canvases…") : query ? tr("No matching canvases") : trash ? tr("Trash is empty")
        : tr("No shared canvases yet. Create one here, or move one from Personal.")}
    </div>}
    <Dialog open={!!leaving} onOpenChange={(open) => { if (!open && !busy) { setLeaving(null); onFailure(""); } }}>
      <DialogContent>
        <DialogTitle>{leaving?.keep ? tr("Copy to Personal") : tr("Move to Personal")}</DialogTitle>
        <DialogDescription>{leaving?.keep ? tr("The workspace keeps its own.") : tr("Nobody else in {{0}} will see it any more.", workspace.name)}</DialogDescription>
        {leaving && <CanvasPicker label={tr("Destination project")} value={leaving.project}
          options={projects.map((project) => ({ value: project.path, label: projectLabel(project) }))} onChange={(project) => setLeaving({ ...leaving, project })} />}
        {failure && <p role="alert" className="text-ui text-destructive">{failure}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={() => { setLeaving(null); onFailure(""); }}>{tr("Cancel")}</Button>
          <Button disabled={busy} onClick={() => {
            if (!leaving) return;
            void run(async () => {
              await settleCanvas(server, leaving.item.id);
              return moveToPersonal(server, leaving.item.id, { keep: leaving.keep, projectPath: leaving.project });
            }).then((done) => {
              if (done) { setLeaving(null); onMoved(); }
            });
          }}>{leaving?.keep ? tr("Copy") : tr("Move")}</Button>
        </div>
      </DialogContent>
    </Dialog>
    <AlertDialog open={!!deleting} onOpenChange={(open) => { if (!open) setDeleting(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tr("Delete “{{0}}” forever?", deleting?.title ?? "")}</AlertDialogTitle>
          <AlertDialogDescription>{tr("It goes for everyone in the workspace, with its files and history. This can’t be undone.")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{tr("Cancel")}</AlertDialogCancel>
          <AlertDialogAction destructive onClick={() => { if (deleting) void run(() => removeItem(server, deleting)); }}>{tr("Delete forever")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>;
}
