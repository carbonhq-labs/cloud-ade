import { useEffect, useRef, useState } from "react";
import { Clapperboard, Loader2, Pencil } from "lucide-react";
import VideoPlayer from "@/components/chat/VideoPlayer";
import { Button } from "@/components/ui/button";
import { useWorkspaceItems } from "@/hooks/useWorkspaceItems";
import { useTranslate } from "@/lib/i18n";
import type { TabVideo } from "@/lib/spaceTabs";
import { fileSrc, LOCAL, qualify } from "@/lib/transport";
import { formatDuration, type VideoTarget } from "@/lib/videos";
import { moveToPersonal } from "@/lib/workspaceItems";
import ItemMenu from "./ItemMenu";
import { sharedActions } from "./workspaceActions";

/// A workspace's video, to watch. Editing starts from a copy of one's own, since a timeline has one editor.
export default function WorkspaceVideo({ video: target, shown, onTitle, onClosed, onOpen }: {
  video: TabVideo;
  shown: boolean;
  onTitle: (title: string) => void;
  onClosed: () => void;
  onOpen: (target: VideoTarget, title: string) => void;
}) {
  const tr = useTranslate();
  const { items, error, loading } = useWorkspaceItems(target.server, shown);
  const [failure, setFailure] = useState("");
  const [copying, setCopying] = useState(false);
  const callbacks = useRef({ onTitle });
  callbacks.current = { onTitle };
  const item = items.find((found) => found.id === target.id && !found.trashed);
  const title = item?.title;
  useEffect(() => { if (title) callbacks.current.onTitle(title); }, [title]);

  const edit = async () => {
    setCopying(true);
    setFailure("");
    try {
      const copy = await moveToPersonal(target.server, target.id, { keep: true });
      onOpen({ id: copy.id!, server: LOCAL }, title ?? target.title);
    } catch (reason) { setFailure(String(reason)); }
    finally { setCopying(false); }
  };

  if (loading) return <div role="status" className="spaces-empty"><Loader2 className="size-5 animate-spin" /></div>;
  if (!item) return <div className="spaces-empty"><Clapperboard className="size-8 text-muted-foreground/60" /><h3>{tr("This video is not available")}</h3>
    <p>{error ?? tr("It was moved or deleted.")}</p><Button variant="outline" size="sm" onClick={onClosed}>{tr("Back to Videos")}</Button></div>;
  return <div className="spaces-document">
    <div className="spaces-document-tools">
      <div className="spaces-document-crumb"><Clapperboard /><span>{item.title}</span></div>
      <span className="ml-2 text-xs tabular-nums text-muted-foreground">{[formatDuration(Number(item.meta.durationMs ?? 0)), item.creatorName].filter(Boolean).join(" · ")}</span>
      <div className="spaces-document-meta">
        <Button variant="ghost" size="sm" disabled={copying} onClick={() => void edit()}>{copying ? <Loader2 className="animate-spin" /> : <Pencil />}{tr("Edit a copy")}</Button>
        <ItemMenu name={item.title} className="" onError={setFailure} actions={sharedActions(target.server, item, () => {})} />
      </div>
    </div>
    {failure && <div role="alert" className="spaces-error mt-3">{failure}<button onClick={() => setFailure("")}>{tr("Dismiss")}</button></div>}
    <div className="grid min-h-0 flex-1 place-items-center overflow-auto p-6">
      <VideoPlayer src={fileSrc(qualify(item.files[0].path, target.server), true)} className="max-h-[calc(100dvh-11rem)]" />
    </div>
  </div>;
}
