import { useTranslate } from "@/lib/i18n";
import { isAbsolutePath } from "@/lib/paths";
import { useEffect, useMemo, useState } from "react";
import { FileText, Globe, Image, Video, PanelsTopLeft, PenTool } from "lucide-react";
import ImageLightbox, { type LightboxImage } from "@/components/chat/ImageLightbox";
import { PublishedArtifact } from "../chat/ChatArtifact";
import { openSurface } from "@/lib/surfaceOpen";
import { canvasKey } from "@/lib/canvasFile";
import { parsePageUrl, openPage } from "@/lib/pages";
import { openFile } from "@/lib/openWith";
import { openLink } from "@/lib/openLink";
import { fileSrc, invoke, qualify, splitPath } from "@/lib/transport";
import type { AgentEvent, SessionSnapshot } from "@/types/events";
import { useSession } from "@/lib/sessionStore";
import { conversationItems } from "./conversationItems";
import type { Atom } from "./types";

export type LibrarySession = Pick<SessionSnapshot, "events" | "olderBefore">;
const icons = { artifact: PanelsTopLeft, file: FileText, link: Globe, image: Image, video: Video };
const empty: AgentEvent[] = [];

export default function ConversationLibrary({ atom, session: handed, filter, alphabetical, kind }: {
  /// The Atom's transcript where the store holds none — a demo's.
  kind?: "All" | "Media" | "Files";
  atom: Atom; session?: LibrarySession; filter: string; alphabetical: boolean;
}) {
  const tr = useTranslate();
  const liveSession = useSession(atom.sessionId);
  const sessionCanvases = liveSession?.canvases;
  const session = liveSession ?? handed;
  const { server, path: folder } = splitPath(atom.folder);
  const there = (path: string) => qualify(path, server);
  const [history, setHistory] = useState<AgentEvent[] | null>(null);
  const [error, setError] = useState("");
  const [media, setMedia] = useState<LightboxImage | null>(null);
  const needsHistory = !session || session.olderBefore != null;
  useEffect(() => {
    if (!needsHistory) return;
    let live = true;
    setError("");
    void invoke<SessionSnapshot | null>("get_session_by_id", { sessionId: atom.sessionId }, server).then(
      result => { if (live) setHistory(result?.events ?? empty); },
      reason => { if (live) setError(String(reason)); },
    );
    return () => { live = false; };
  }, [atom.sessionId, needsHistory, server]);
  const tail = session?.events ?? empty;
  const items = useMemo(() => {
    if (!needsHistory || !history?.length) return conversationItems(tail, folder);
    const ids = new Set(tail.map(event => event.id));
    return conversationItems([...history.filter(event => !ids.has(event.id)), ...tail], folder);
  }, [history, tail, needsHistory, folder]);
  const [artifact, setArtifact] = useState("");
  const found = items.filter(item => (item.label + " " + (item.target.startsWith("data:") ? "" : item.target)).toLocaleLowerCase().includes(filter));
  const cards = kind && kind !== "Files" ? found.filter(item => item.kind !== "file" && item.kind !== "link") : [];
  const canvases = kind && kind !== "Files" ? sessionCanvases?.filter(c => !c.archived && c.name.toLocaleLowerCase().includes(filter)) ?? [] : [];
  const matches = !kind ? found : kind === "Media" ? [] : found.filter(item => item.kind === "link" || item.kind === "file");
  if (alphabetical) matches.sort((a, b) => a.label.localeCompare(b.label));
  return (
    <section className="grid grid-cols-1 gap-1">
      {!kind && <h3 className="atom-section-label" title={tr("Conversation")}>{tr("Conversation")}</h3>}
      {(!!cards.length || !!canvases.length) && <div className="grid grid-cols-[repeat(auto-fill,minmax(min(150px,100%),1fr))] gap-2 pb-2">
        {canvases.map(canvas => <button key={canvasKey(canvas)} className="atom-output-card"
          onClick={() => openSurface({ kind: "canvas", canvas, sessionId: atom.sessionId })}>
          <span><PenTool/></span><span className="truncate">{canvas.name}</span>
        </button>)}
        {cards.map(item => {
          const src = isAbsolutePath(item.target) ? fileSrc(there(item.target)) : item.target;
          return <button key={item.target} className="atom-output-card"
            onClick={() => item.kind === "artifact" ? setArtifact(artifact === item.target ? "" : item.target)
              : setMedia({ src, name: item.label, video: item.kind === "video" })}>
            <span>{item.kind === "artifact" ? <PanelsTopLeft/> : item.kind === "video" ? <Video/> :
              <img alt="" loading="lazy" src={src} className="size-full object-cover"/>}</span>
            <span className="truncate">{item.label}</span>
          </button>;
        })}
      </div>}
      {artifact && found.some(i => i.target === artifact) && kind !== "Files" && <PublishedArtifact key={artifact} sessionId={atom.sessionId} id={artifact}/>}
      {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
      {matches.length ? <ul className="atom-library-list">
        {matches.map(item => {
          const Icon = icons[item.kind];
          return <li key={item.target}>
            <button type="button" className="atom-library-row" onClick={event => {
              const page = item.kind === "link" && parsePageUrl(item.target);
              if (page) openPage(page.relative ? { ...page, server } : page);
              else if (item.kind === "artifact") setArtifact(artifact === item.target ? "" : item.target);
              else if (item.kind === "link") openLink(item.target, event);
              else if (item.kind === "file") void openFile(there(item.target), item.line);
              else setMedia({ src: isAbsolutePath(item.target) ? fileSrc(there(item.target)) : item.target, name: item.label, video: item.kind === "video" });
            }}>
              {item.kind === "image" && isAbsolutePath(item.target)
                ? <img alt="" loading="lazy" src={fileSrc(there(item.target))} className="size-5 shrink-0 rounded object-cover" />
                : <Icon className="size-4 shrink-0 text-muted-foreground" />}
              <span className="truncate" title={item.label}>{item.label}</span></button>
          </li>;
        })}
      </ul> : !cards.length && !canvases.length && !error && <p className="atom-panel-empty">{needsHistory && history === null ? tr("Loading conversation…") : filter ? tr("No matching conversation items.") : tr("No shared items yet.")}</p>}
      {media && <ImageLightbox images={[media]} index={0} onIndex={() => {}} onClose={() => setMedia(null)} />}
    </section>
  );
}
