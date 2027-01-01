import { useState } from "react";
import { Clapperboard, FileText, Image as ImageIcon, Loader2, Presentation, RotateCcw, Shapes, Trash2, type LucideIcon } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useWorkspaceItems } from "@/hooks/useWorkspaceItems";
import { relativeTime } from "@/lib/format";
import { useTranslate } from "@/lib/i18n";
import type { ServerId } from "@/lib/transport";
import { removeItem, trashItem } from "@/lib/workspaceItems";
import type { WorkspaceItem } from "@/types/events";

const ICONS: Record<string, LucideIcon> = { page: FileText, slides: Presentation, image: ImageIcon, video: Clapperboard, canvas: Shapes };

/// What the workspace threw away, of every kind. Files there still count against its storage.
export default function WorkspaceTrash({ server, active, query }: { server: ServerId; active: boolean; query: string }) {
  const tr = useTranslate();
  const { items, error, loading, refresh } = useWorkspaceItems(server, active);
  const [failure, setFailure] = useState("");
  const [deleting, setDeleting] = useState<WorkspaceItem | null>(null);
  const listed = items.filter((item) => item.trashed && item.title.toLowerCase().includes(query.trim().toLowerCase()));
  const run = async (action: () => Promise<unknown>) => {
    setFailure("");
    try { await action(); } catch (reason) { setFailure(String(reason)); }
    void refresh();
  };
  return <>
    <header className="spaces-header"><h2 className="text-xl font-semibold tracking-tight">{tr("Trash")}</h2></header>
    {(failure || error) && <div role="alert" className="spaces-error">{failure || error}<button onClick={() => void run(async () => {})}>{tr("Retry")}</button></div>}
    {loading ? <div role="status" className="spaces-empty"><Loader2 className="size-5 animate-spin" /></div>
      : listed.length === 0 ? !error && <div className="spaces-empty"><Trash2 className="size-8 text-muted-foreground/60" /><h3>{query ? tr("Nothing found") : tr("Trash is empty")}</h3></div>
      : <div className="spaces-table spaces-trash">
        {listed.map((item) => {
          const Icon = ICONS[item.kind] ?? FileText;
          return <div key={item.id} className="spaces-trash-row">
            <span className="spaces-page-icon"><Icon /></span>
            <span className="min-w-0 flex-1 truncate">{item.title}</span>
            <span className="truncate text-xs text-muted-foreground">{[item.creatorName, relativeTime(item.modified)].filter(Boolean).join(" · ")}</span>
            {item.removable && <>
              <Button size="sm" variant="ghost" onClick={() => void run(() => trashItem(server, item.id, false))}><RotateCcw />{tr("Restore")}</Button>
              <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setDeleting(item)}><Trash2 />{tr("Delete forever")}</Button>
            </>}
          </div>;
        })}
      </div>}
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
