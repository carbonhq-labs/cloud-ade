import { translate, useTranslate } from "@/lib/i18n";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import PageDocument from "./PageDocument";
import PageSnapshot from "./PageSnapshot";
import { openPageDraft } from "@/hooks/usePageDocument";
import { useWorkspaceState } from "@/hooks/useWorkspaceItems";
import { readPage, type LocatedPage, type Page, type PageTarget } from "@/lib/pages";
import type { TabPage } from "@/lib/spaceTabs";
import { workspaceOf } from "@/lib/spaceSession";
import { LOCAL } from "@/lib/transport";
import { useSpacesWorkspace } from "@/lib/workspaceCloud";
import type { Project } from "@/types/events";

const DeckDocument = lazy(() => import("./DeckDocument"));

/// One Page tab: reads its document on first mount and keeps the editor
/// mounted while hidden, so switching tabs keeps each one's place. Keyed by the
/// Page it shows, so pointing the tab elsewhere starts it over.
export default function PageTabBody({ page: target, shown, active, projects, visibleProjects, onTitle, onFlushReady, onTrashed, onMoved, onHidden, onOpenCurrent }: {
  page: TabPage;
  shown: boolean;
  active: boolean;
  projects: Project[];
  visibleProjects: string[] | null;
  onTitle: (title: string, format?: Page["format"]) => void;
  onFlushReady: (flush: () => void) => void;
  onTrashed: () => void;
  /// The document went to the other side of Personal and Workspace. Left out, this body follows it.
  onMoved?: (to: PageTarget) => void;
  /// The document belongs only to projects outside this view.
  onHidden: () => void;
  onOpenCurrent: (target: PageTarget, title: string) => void;
}) {
  const tr = useTranslate();
  const [document, setDocument] = useState<LocatedPage<Page> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [{ id, server }, setPlace] = useState<PageTarget>(target);
  const workspace = useSpacesWorkspace();
  const moved = onMoved ?? ((to: PageTarget) => { setDocument(null); setPlace(to); });
  // A workspace's document leaves the screen with the login, or once its person is no longer let in.
  const home = document?.server ?? server;
  const refused = useWorkspaceState(workspaceOf(home) ? workspace?.server : undefined, true)?.refused;
  const open = !workspaceOf(home) || (workspace?.server === home && !refused);
  const callbacks = useRef({ onTitle, onHidden });
  callbacks.current = { onTitle, onHidden };

  useEffect(() => {
    let stopped = false;
    setError(null);
    if (!open) setDocument(null);
    // A link names where a document was when it was written, so the other side is asked before giving up.
    const other = workspaceOf(server) ? LOCAL : server === LOCAL ? workspace?.server : undefined;
    const first = open ? readPage({ id, server }, target.revision) : Promise.reject(new Error(translate("Sign in to Carbon Cloud to open this.")));
    first.catch((reason) => {
      if (!other) throw reason;
      return readPage({ id, server: other }, target.revision).catch(() => { throw reason; });
    }).then((read) => {
      if (stopped) return;
      if (target.revision === undefined) openPageDraft(read);
      setDocument(read);
      callbacks.current.onTitle(read.title, read.format);
    }, (reason) => { if (!stopped) setError(String(reason)); });
    return () => { stopped = true; };
  // The body is keyed by the Page, so only a retry reads again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, id, server, open]);

  useLayoutEffect(() => {
    if (!document || visibleProjects === null || document.projectPaths.length === 0) return;
    if (!document.projectPaths.some((path) => visibleProjects.includes(path))) callbacks.current.onHidden();
  // Drafts live outside navigation, so a project filter can hide content without losing edits.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleProjects?.join("\n"), document?.projectPaths.join("\n")]);

  if (error) return <div role="alert" className="spaces-error mt-6">{error}<button onClick={() => setAttempt((n) => n + 1)}>{tr("Retry")}</button></div>;
  if (!document) return <div className="spaces-empty"><Loader2 className="size-5 animate-spin" /><p>{tr("Opening Page…")}</p></div>;
  if (document.format === "opf") {
    return <Suspense fallback={<div className="spaces-empty">{tr("Opening slide deck…")}</div>}>
      <DeckDocument page={document} active={active && shown} snapshot={target.revision !== undefined}
        onTitle={onTitle} onFlushReady={onFlushReady} onMoved={moved} onTrashed={onTrashed}
        onOpenCurrent={() => onOpenCurrent({ id: document.id, server: document.server }, document.title)} />
    </Suspense>;
  }
  if (target.revision !== undefined) {
    return <PageSnapshot page={document} onOpenCurrent={() => onOpenCurrent({ id: document.id, server: document.server }, document.title)} />;
  }
  return <PageDocument page={document} active={active && shown} projects={projects} visibleProjects={visibleProjects}
    onFlushReady={onFlushReady}
    onSaved={(saved) => { setDocument(saved); onTitle(saved.title); }}
    onMoved={moved} onTrashed={onTrashed} />;
}
