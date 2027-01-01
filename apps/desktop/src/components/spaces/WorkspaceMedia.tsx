import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Clapperboard, Image as ImageIcon, Loader2, Upload } from "lucide-react";
import ImageLightbox, { Thumb } from "@/components/chat/ImageLightbox";
import { Button } from "@/components/ui/button";
import { useHotkey } from "@/hooks/useHotkey";
import { uploadSpaceAsset } from "@/hooks/usePageAssets";
import { useWorkspaceItems } from "@/hooks/useWorkspaceItems";
import { basename, relativeTime } from "@/lib/format";
import { useTranslate } from "@/lib/i18n";
import { workspaceOf } from "@/lib/spaceSession";
import { fileSrc, invoke, listen, qualify, type ServerId } from "@/lib/transport";
import { formatDuration, type VideoTarget } from "@/lib/videos";
import type { WorkspaceItem } from "@/types/events";
import ItemMenu from "./ItemMenu";
import { sharedActions } from "./workspaceActions";

const inApp = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const source = (item: WorkspaceItem, server: ServerId) => fileSrc(qualify(item.files[0].path, server), true);

/// The images or the videos a workspace shares.
export default function WorkspaceMedia({ kind, server, active, query, onOpenVideo }: {
  kind: "image" | "video";
  server: ServerId;
  active: boolean;
  query: string;
  onOpenVideo: (target: VideoTarget, title: string) => void;
}) {
  const tr = useTranslate();
  const images = kind === "image";
  const { items, error, loading, refresh } = useWorkspaceItems(server, active);
  const [failure, setFailure] = useState("");
  const [sending, setSending] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  useHotkey("panel.refresh", () => void refresh(), { enabled: active, page: true });

  const uploading = sending !== null;
  useEffect(() => {
    if (!uploading) return;
    const off = listen<{ workspace: string; sent: number; size: number }>("workspace_upload", ({ payload }) => {
      if (payload.workspace === workspaceOf(server)) setSending(`${Math.floor((payload.sent / payload.size) * 100)}%`);
    });
    return () => { void off.then((fn) => fn()); };
  }, [uploading, server]);

  const words = query.trim().toLowerCase().split(/\s+/);
  const listed = items.filter((item) => item.kind === kind && !item.trashed && item.files.length > 0 &&
    words.every((word) => `${item.title} ${item.creatorName ?? ""} ${item.meta.sourceTitle ?? ""}`.toLowerCase().includes(word)));
  const previews = images ? listed.map((item) => ({ src: source(item, server), name: item.title })) : [];
  const index = listed.findIndex((item) => item.id === selected);

  const add = async <T,>(files: T[], name: (file: T) => string, send: (file: T) => Promise<unknown>) => {
    if (!files.length) return;
    setFailure("");
    const failures = [];
    for (const file of files) {
      setSending("0%");
      try { await send(file); } catch (reason) { failures.push(`${name(file)}: ${String(reason)}`); }
    }
    setSending(null);
    setFailure(failures.join(" · "));
    void refresh();
  };
  const addVideos = async () => {
    try {
      const picked = await open({ multiple: true, title: tr("Add videos"), filters: [{ name: "MP4 video", extensions: ["mp4"] }] });
      await add(Array.isArray(picked) ? picked : picked ? [picked] : [], basename, (path) => invoke("save_space_video", { path }, server));
    } catch (reason) { setFailure(String(reason)); }
  };

  const EmptyIcon = images ? ImageIcon : Clapperboard;
  return <>
    <header className="spaces-header">
      <h2 className="text-xl font-semibold tracking-tight">{images ? tr("Images") : tr("Videos")}</h2>
      {images && <input ref={picker} hidden type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp" onChange={(event) => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = "";
        void add(files, (file) => file.name, (file) => uploadSpaceAsset(null, file, undefined, server));
      }} />}
      {(images || inApp) && <Button size="sm" className="ml-auto" disabled={uploading} onClick={() => images ? picker.current?.click() : void addVideos()}>
        {uploading ? <Loader2 className="animate-spin" /> : <Upload />}{uploading ? tr("Uploading… {{0}}", sending) : images ? tr("Upload images") : tr("Add videos")}
      </Button>}
    </header>
    {error && <div role="alert" className="spaces-error">{error}<button onClick={() => void refresh()}>{tr("Retry")}</button></div>}
    {failure && <div role="alert" className="spaces-error">{failure}<button onClick={() => setFailure("")}>{tr("Dismiss")}</button></div>}
    {loading ? <div role="status" className="spaces-empty"><Loader2 className="size-5 animate-spin" /></div>
      : listed.length === 0 ? !error && <div className="spaces-empty"><EmptyIcon className="size-8 text-muted-foreground/60" />
          <h3>{query ? images ? tr("No matching images") : tr("No matching videos") : images ? tr("No shared images yet") : tr("No shared videos yet")}</h3>
          {!query && <p>{images ? tr("Upload one here, or move one from Personal. Everyone in the workspace sees it.") : tr("Add one here, or move one from Personal. Everyone in the workspace can watch it.")}</p>}</div>
      : <div className="spaces-images-grid">
        {listed.map((item, i) => <article key={item.id} className="relative min-w-0">
          <button type="button" className={images ? "block w-full cursor-zoom-in text-left" : "group block w-full text-left"}
            onClick={() => images ? setSelected(item.id) : onOpenVideo({ id: item.id, server }, item.title)}
            aria-label={images ? tr("Preview {{0}}", item.title) : tr("Watch {{0}}", item.title)}>
            {images ? <Thumb item={previews[i]} className="aspect-[4/3] w-full rounded-lg border border-border bg-muted" />
              : <span className="relative block aspect-video w-full overflow-hidden rounded-lg border border-border bg-muted">
                  <video src={`${source(item, server)}#t=0.001`} preload="metadata" muted playsInline className="size-full object-cover transition-opacity group-hover:opacity-90" />
                  <span className="absolute right-1.5 bottom-1.5 rounded-md bg-black/60 px-1.5 py-0.5 text-[11px] tabular-nums text-white">{formatDuration(Number(item.meta.durationMs ?? 0))}</span>
                </span>}
            <span className="mt-2 block truncate text-ui font-medium" title={item.title}>{item.title}</span>
          </button>
          <span className="mt-1 block truncate text-xs text-muted-foreground">{[item.creatorName, relativeTime(item.created)].filter(Boolean).join(" · ")}</span>
          <ItemMenu name={item.title} actions={sharedActions(server, item, () => void refresh())} onError={setFailure} />
        </article>)}
      </div>}
    {images && <ImageLightbox images={previews} index={active && index >= 0 ? index : null}
      onIndex={(i) => setSelected(listed[i].id)} onClose={() => setSelected(null)} />}
  </>;
}
