import { translate as tr, useLanguage } from "@/lib/i18n";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Download, Loader2, PanelRight, Play, Presentation, Trash2 } from "lucide-react";
import { gallery } from "@openpresentation/gallery";
import { createOpfEditor, type OpfEditor } from "@openpresentation/opf-editor/workspace";
import { createThumbnailStrip, type ThumbnailStrip } from "@openpresentation/opf-editor/thumbnail-strip";
import { listSwitchOptions } from "@openpresentation/opf-editor/switches";
import { loadPreviewFonts } from "@openpresentation/opf-render/preview-fonts";
import "@openpresentation/opf-editor/styles.layered.css";
import "./deck.css";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { editPageDraft, isSharedPage, livePageOf, markPageDraftPending, pageDraft, persistPageDraft, refreshPageDraft, resolvePageDraft, savePageDraft, usePageDocument, type PageDraft } from "@/hooks/usePageDocument";
import { uploadSpaceAsset, usePageAssets } from "@/hooks/usePageAssets";
import { isOffline, readPage, type LocatedPage, type Page, type PageTarget } from "@/lib/pages";
import { deckSlides, renderSlide, loadDeckImage, imagePreview } from "@/lib/deckPreview";

import { SharedDeck } from "@/lib/liveDeck";
import { trashItem } from "@/lib/workspaceItems";
import { useSpacesWorkspace } from "@/lib/workspaceCloud";
import ItemMenu, { type ItemAction } from "./ItemMenu";
import { documentActions } from "./workspaceActions";
import DeckCover from "./DeckCover";
import { drawDeckPeople, shownOf, slideOfSeat } from "./deckPeople";
import { FollowFrame, PeopleHere, peopleOf, useFollowed, useLead, useLive } from "./LivePeople";

function commitEditor(editor: OpfEditor | null) {
  if (!editor?.commit()) return false;
  const field = editor.deckTitle;
  if (field?.editing) field.saveButton.click();
  return !field?.editing;
}

type Props = {
  page: LocatedPage<Page>;
  active: boolean;
  snapshot: boolean;
  onOpenCurrent: () => void;
  onTitle: (title: string) => void;
  onFlushReady: (flush: () => void) => void;
  onMoved: (to: PageTarget) => void;
  onTrashed: () => void;
};

export default function DeckDocument(props: Props) {
  return props.snapshot ? <DeckView {...props} /> : <LiveDeck {...props} />;
}

function LiveDeck(props: Props) {
  const draft = usePageDocument(props.page, props.active);
  return <DeckView {...props} draft={draft} />;
}

function DeckView({ page, active, snapshot, draft, onOpenCurrent, onTitle, onFlushReady, onMoved, onTrashed }: Props & { draft?: PageDraft }) {
  useLanguage();
  // The page itself is another object after each save, and the editor outlives those.
  const target = useMemo(() => ({ id: page.id, server: page.server }), [page.id, page.server]);
  const source = draft?.markdown ?? page.markdown;
  const title = draft?.title ?? page.title;
  const readOnly = snapshot || Boolean(draft?.base.trashed);
  const live = readOnly ? undefined : livePageOf(page);
  useLive(live);
  // A workspace's deck is edited in its room's document, which takes a moment to load.
  const joining = !readOnly && !live && isSharedPage(page);
  const mount = useRef<HTMLDivElement>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const toolbar = useRef<HTMLDivElement>(null);
  const handle = useRef<OpfEditor | null>(null);
  const desk = useRef<SharedDeck | null>(null);
  const lead = useRef(() => {});
  const redraw = useRef<{ people(): void; images(): void } | null>(null);
  const suspended = useRef<Pick<OpfEditor, "session" | "slideIndex" | "view"> & { source: string } | null>(null);
  const currentSource = useRef(source);
  const taking = useRef(false);
  const initial = useRef(source);
  initial.current = source;
  const [ready, setReady] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [reviewed, setReviewed] = useState<LocatedPage<Page> | null>(null);
  const [comparing, setComparing] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [reviewAttempt, setReviewAttempt] = useState(0);
  const { assets, error: assetError, refresh: refreshAssets } = usePageAssets(page, active);
  const images = useRef(assets);
  images.current = assets;

  const people = live ? peopleOf(live) : [];
  const { leader, followed, follow } = useFollowed(people, !!live?.online);
  const shownPeople = useRef(people);
  shownPeople.current = people;

  const previews = useRef(new Map<string, string>());
  // A picture somebody else just added is not in the list read before it.
  const unlisted = live ? [...new Set(source.match(/carbon-asset:\/\/[^"\\]+/g))].filter((url) => !assets.some((asset) => asset.url === url)).join("\n") : "";
  useEffect(() => { if (active && unlisted) void refreshAssets(); }, [active, unlisted, refreshAssets]);
  const referenced = assets.filter((asset) => asset.mimeType.startsWith("image/") && source.includes(asset.url)).map((asset) => asset.url).join("\n");
  useEffect(() => {
    let stopped = false;
    const load = async () => {
      const needed = new Set(referenced.split("\n"));
      let added = false;
      for (const asset of images.current) {
        if (!needed.has(asset.url) || previews.current.has(asset.url)) continue;
        const data = await loadDeckImage(asset, target.server);
        if (stopped) return;
        previews.current.set(asset.url, data);
        added = true;
      }
      if (!stopped && added) {
        if (redraw.current && livePageOf(target)) redraw.current.images();
        else if (pageDraft(target)?.dirty) handle.current?.canvas?.render();
        else setGeneration((n) => n + 1);
      }
    };
    if (active && referenced) void load().catch((reason) => { if (!stopped) setError(String(reason)); });
    return () => { stopped = true; };
  }, [active, referenced, target, generation]);

  useLayoutEffect(() => {
    if (!active || joining || !mount.current || !toolbar.current) return;
    let stopped = false;
    setReady(false);
    setError("");
    currentSource.current = initial.current;
    let editor: OpfEditor;
    const rail = document.createElement("div");
    rail.className = "spaces-deck-rail opf-ui";
    let strip: ThumbnailStrip | undefined;
    let titleObserver: MutationObserver | undefined;
    let canvasPending = false;
    const shared = live && new SharedDeck(live, () => lead.current());
    desk.current = shared ?? null;
    const layer = document.createElement("div");
    layer.className = "spaces-deck-others";
    let selected: string | null = null;
    let sized: ResizeObserver | undefined;
    let fault = "";
    const undrawn = (reason: string) => { if (!stopped) { fault = reason; setError(reason); } };
    // Somebody else may mend the deck, so its fault goes without a Retry here.
    const mended = shared?.session.subscribe(() => {
      if (!fault || !shared.session.validation.valid) return;
      const gone = fault;
      fault = "";
      setError((error) => (error === gone ? "" : error));
    });
    const drawPeople = () => { if (shared && !stopped && layer.isConnected) drawDeckPeople(shared, rail, layer, shownPeople.current); };
    const tell = () => { if (live && shared && !stopped) live.show(shownOf(shared, selected)); };
    const finishPending = () => {
      if (readOnly || stopped || canvasPending || editor?.deckTitle?.editing || !pageDraft(target)?.pending) return;
      editPageDraft(target, { markdown: currentSource.current });
      const draft = pageDraft(target);
      if (!draft?.dirty && draft?.conflict) void refreshPageDraft(target);
    };
    try {
      // Full-layout OPF binds document-wide keys. Keep its session and location
      // across tab switches while detaching those listeners from hidden editors.
      const resume = suspended.current;
      const fonts = loadPreviewFonts("/opf-fonts");
      const imageResolver = (src?: string) => src ? previews.current.get(src) : undefined;
      editor = createOpfEditor(mount.current, {
        ...(shared ? { session: shared.session } : resume?.source === initial.current ? { session: resume.session } : { document: JSON.parse(initial.current) }),
        view: resume?.view, slideIndex: resume?.slideIndex, catalogs: [gallery], fonts,
        layout: "full", readOnly, persistence: false,
        panels: { thumbnails: false, source: false, design: true, present: true, export: false },
        toolbar: ["title", "history", "views", "more"], slots: { toolbar: toolbar.current },
        imageResolver,
        onAddAsset: async ({ file }) => {
          if (!(file instanceof File)) throw new Error(tr("Choose an image file."));
          const upload = async () => {
            const asset = await uploadSpaceAsset(target, file, () => {});
            previews.current.set(asset.url, await imagePreview(file, asset));
            images.current = [...images.current, asset];
            return asset.url;
          };
          return shared ? shared.uploading(upload) : upload();
        },
        onChange: ({ document }) => {
          if (stopped || readOnly || shared || taking.current) return;
          const markdown = JSON.stringify(document);
          currentSource.current = markdown;
          const name = (document as { name?: unknown }).name;
          const title = typeof name === "string" && name.trim() ? name.trim() : tr("Untitled deck");
          editPageDraft(target, { markdown, title });
        },
        on: {
          sync: ({ slideIndex }) => {
            if (strip && strip.getSlide() !== slideIndex) strip.setSlide(slideIndex);
            tell();
            queueMicrotask(drawPeople);
          },
          selection: ({ path }) => { selected = path ?? null; tell(); },
          render: () => drawPeople(),
          draft: ({ presentation }) => { if (shared) return shared.drafted(presentation); canvasPending = true; if (!readOnly) markPageDraftPending(target); },
          commit: () => { if (shared) return shared.committed(); canvasPending = false; finishPending(); },
          cancel: () => { if (shared) return shared.cancelled(); canvasPending = false; finishPending(); },
          save: () => { if (!readOnly && commitEditor(editor)) { shared?.flush(); finishPending(); void savePageDraft(target); } },
        },
        onError: (reason) => undrawn(reason.message),
      });
      handle.current = editor;
      shared?.attach(editor);
      // OpenPresentation scopes Undo, Redo and Save to descendants of its mount.
      editor.root.before(rail);
      void Promise.all([editor.ready, fonts]).then(([, loadedFonts]) => {
        if (stopped) return;
        strip = createThumbnailStrip(rail, {
          editor: editor.session, fonts: loadedFonts, orientation: "vertical",
          renderOptions: { catalogs: [gallery], imageResolver },
          slideIndex: editor.slideIndex, actions: true, readOnly,
          layoutOptions: (deck) => listSwitchOptions(deck, "layouts", { catalogs: [gallery] })
            .map(({ id, label, record, group, origin }) => ({ id, label, record, group, origin })),
          onSelect: (index) => {
            if (index !== editor.slideIndex && !editor.setSlide(index)) strip?.setSlide(editor.slideIndex);
          },
          onError: (reason) => undrawn(String(reason)),
        });
        const field = editor.deckTitle;
        if (field && !readOnly) {
          titleObserver = new MutationObserver(finishPending);
          titleObserver.observe(field.element, { attributes: true, attributeFilter: ["data-editing"] });
        }
        if (shared) {
          const stage = editor.root.querySelector<HTMLElement>(".opf-canvas");
          stage?.append(layer);
          sized = new ResizeObserver(drawPeople);
          if (stage) sized.observe(stage);
          redraw.current = {
            people: drawPeople,
            images: () => {
              // Drawn again with what is being typed, where a field is open.
              const field = editor.root.querySelector(".opf-inline-input, .opf-rich-input");
              if (field) field.dispatchEvent(new Event("input", { bubbles: true }));
              else editor.canvas?.render();
              strip?.refresh({ clear: true });
            },
          };
          tell();
          drawPeople();
        }
        setReady(true);
      }).catch((reason) => { if (!stopped) setError(String(reason)); });
    } catch (reason) { setError(String(reason)); }
    return () => {
      if (shared) { commitEditor(editor); shared.stop(); live.show({ slide: null, place: null }); }
      else if (!readOnly && pageDraft(target)?.pending && commitEditor(editor)) finishPending();
      if (editor) suspended.current = { session: editor.session, source: currentSource.current, view: editor.view, slideIndex: editor.slideIndex };
      titleObserver?.disconnect();
      if (!readOnly) persistPageDraft(target);
      stopped = true;
      handle.current = null;
      desk.current = null;
      redraw.current = null;
      sized?.disconnect();
      mended?.();
      strip?.destroy();
      rail.remove();
      editor?.destroy();
    };
  }, [active, generation, readOnly, target, joining, live]);

  useEffect(() => {
    if (!active || live || joining || source === currentSource.current || (!snapshot && draft?.pending)) return;
    const editor = handle.current;
    try {
      if (snapshot || !editor?.view) throw new Error("not mounted");
      // Undo starts over from here, so it can never take back what somebody else wrote.
      taking.current = true;
      editor.session.restoreState({ presentation: JSON.parse(source) });
      currentSource.current = source;
    } catch { setGeneration((n) => n + 1); }
    finally { taking.current = false; }
  }, [active, source, snapshot, draft?.pending, live, joining]);

  useEffect(() => { redraw.current?.people(); }, [live?.version, ready]);
  const seat = useLead(live, leader);
  const at = seat?.state?.slide;
  // The slide may only arrive after the news that they went to it.
  lead.current = () => {
    const editor = handle.current;
    if (!ready || !editor || !desk.current) return;
    const index = slideOfSeat(desk.current, seat);
    if (index >= 0 && index !== editor.slideIndex) editor.setSlide(index);
  };
  useEffect(() => lead.current(), [seat?.seat, at, ready]);
  useEffect(() => {
    const studio = mount.current;
    if (!followed || !studio) return;
    const end = () => follow(null);
    for (const kind of ["pointerdown", "keydown"] as const) studio.addEventListener(kind, end, true);
    return () => { for (const kind of ["pointerdown", "keydown"] as const) studio.removeEventListener(kind, end, true); };
  }, [followed, follow]);
  useEffect(() => { if (!snapshot) onTitle(title); }, [title, snapshot, onTitle]);
  useEffect(() => {
    if (snapshot) return;
    const flush = () => { commitEditor(handle.current); persistPageDraft(page); void savePageDraft(page); };
    onFlushReady(flush);
    window.addEventListener("beforeunload", flush);
    return () => window.removeEventListener("beforeunload", flush);
  }, [onFlushReady, page, snapshot]);

  const download = async () => {
    const editor = handle.current;
    if (!editor || !commitEditor(editor)) return;
    setExporting(true);
    setError("");
    const document = editor.getDocument();
    const filename = snapshot ? title : pageDraft(page)?.title ?? title;
    try {
      const { exportDeck } = await import("@/lib/deckExport");
      await exportDeck(document, filename, await loadPreviewFonts("/opf-fonts"), images.current, page.server);
    } catch (reason) { setError(String(reason)); }
    finally { setExporting(false); }
  };
  useEffect(() => {
    if (!comparing) return;
    let stopped = false;
    setReviewed(null);
    setReviewError("");
    readPage(page).then(
      (saved) => { if (!stopped) setReviewed(saved); },
      (reason) => { if (!stopped) setReviewError(String(reason)); },
    );
    return () => { stopped = true; };
  }, [comparing, reviewAttempt, page.id, page.server]);
  const resolve = async (choice: "saved" | "draft") => {
    if (!reviewed || resolving) return;
    setResolving(true);
    const resolved = await resolvePageDraft(page, choice, reviewed.revision);
    setResolving(false);
    if (resolved) {
      setComparing(false);
    } else {
      setReviewed(null);
      setReviewError(pageDraft(page)?.error ?? "Could not resolve the conflict.");
    }
  };
  const workspace = useSpacesWorkspace();
  const settle = async () => {
    if (!commitEditor(handle.current)) throw new Error(tr("Finish editing this slide first."));
    await savePageDraft(page);
    const current = pageDraft(page);
    if (!current || current.dirty || current.error) throw new Error(tr("Save or resolve this deck before moving it."));
  };
  const base = draft?.base ?? page;
  const moves: ItemAction[] = snapshot ? [] : documentActions(base, workspace?.server, settle, onMoved);
  if (base.shared?.removable && !base.trashed && !snapshot) moves.push({ label: tr("Move to trash"), icon: <Trash2 />, destructive: true,
    run: async () => { await settle(); await trashItem(page.server, page.id, true); onTrashed(); } });
  const offline = !snapshot && !draft?.conflict && isOffline(draft?.error);
  const status = offline ? (draft?.dirty ? "Offline. Draft kept" : "Offline") : snapshot ? `Revision ${page.revision}` : draft?.conflict ? "Draft kept" : draft?.saving ? "Saving…" : draft?.dirty ? "Unsaved changes" : "Saved";
  // The shared draft queue words its conflict for Pages.
  const message = error || assetError || (!snapshot && (draft?.conflict ? tr("This deck changed elsewhere. Your draft is kept.") : !offline && draft?.error));
  return <section className="spaces-document spaces-deck" data-inspector-open={inspectorOpen}>
    {/* The editor's own bar mounts in `toolbar`, so title, history and views
        share Carbon's one row; renaming the deck takes the whole row. */}
    <div className="spaces-document-tools" data-opf-title-row>
      <Presentation className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div ref={toolbar} className="spaces-deck-toolbar" onInput={(event) => {
        if (!readOnly && !live && event.target === handle.current?.deckTitle?.input) markPageDraftPending(page);
      }} />
      <div className="spaces-document-meta">
        <span role="status" className="spaces-document-status">{status}</span>
        <PeopleHere people={people} following={leader?.key ?? null} onFollow={follow} />
        {snapshot && <Button size="sm" variant="ghost" onClick={onOpenCurrent}>{tr("Open current deck")}</Button>}
        <Tooltip><TooltipTrigger asChild>
          <Button size="icon-sm" variant="ghost" aria-label={tr("Inspector")} aria-expanded={inspectorOpen}
            disabled={!ready} onClick={() => setInspectorOpen((open) => !open)}><PanelRight /></Button>
        </TooltipTrigger><TooltipContent>{inspectorOpen ? tr("Hide inspector") : tr("Show inspector")}</TooltipContent></Tooltip>
        <Tooltip><TooltipTrigger asChild>
          <Button size="sm" variant="ghost" disabled={!ready || exporting} onClick={() => void download()}>{exporting ? <Loader2 className="animate-spin" /> : <Download />}{exporting ? tr("Exporting…") : tr("Export")}</Button>
        </TooltipTrigger><TooltipContent>{tr("Download as an editable PowerPoint file")}</TooltipContent></Tooltip>
        <ItemMenu name={title} actions={moves} onError={setError} className="" />
        <Button size="sm" className="ml-1" disabled={!ready} onClick={() => handle.current?.present()}><Play />{tr("Present")}</Button>
      </div>
    </div>
    {message && <div role="alert" className="spaces-error mt-3">{message}
      {draft?.conflict ? <button onClick={() => { if (commitEditor(handle.current)) setComparing(true); }}>{tr("Review changes")}</button>
        : <button onClick={() => { if (draft?.dirty) void savePageDraft(page); setGeneration((n) => n + 1); }}>{tr("Retry")}</button>}
    </div>}
    {joining && <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />{tr("Opening editor…")}</div>}
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={mount} className="spaces-deck-studio" />
      {leader && <FollowFrame person={leader} onStop={() => follow(null)} />}
    </div>
    <Dialog open={comparing} onOpenChange={(open) => { if (!resolving) setComparing(open); }}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{tr("This deck changed elsewhere")}</DialogTitle>
          <DialogDescription>{tr("Using the saved deck discards your unsaved changes. Saving your draft creates a new revision.")}</DialogDescription>
        </DialogHeader>
        {reviewError && <div role="alert" className="spaces-error">{reviewError}<button onClick={() => setReviewAttempt((n) => n + 1)}>{tr("Reload saved deck")}</button></div>}
        <div className="deck-compare">
          <DeckSide label={reviewed ? tr("Saved · revision {{0}}", reviewed.revision) : tr("Saved")} saved={reviewed ?? undefined} source={reviewed?.markdown} other={draft?.markdown} images={previews.current} />
          <DeckSide label={tr("Your draft")} source={draft?.markdown} other={reviewed?.markdown} images={previews.current} />
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={resolving} onClick={() => setComparing(false)}>{tr("Keep editing")}</Button>
          <Button variant="outline" disabled={!reviewed || resolving} onClick={() => void resolve("saved")}>{tr("Use saved deck")}</Button>
          <Button disabled={!reviewed || resolving} onClick={() => void resolve("draft")}>{tr("Save my draft")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  </section>;
}

/// One half of the conflict dialog: the cover slide, then every slide title,
/// with the titles the other side lacks drawn in full ink.
function DeckSide({ label, source, other, images, saved }: { saved?: LocatedPage<Page>; label: string; source?: string; other?: string; images: Map<string, string> }) {
  useLanguage();
  const [cover, setCover] = useState<string | null>(null);
  useEffect(() => {
    let stopped = false;
    setCover(null);
    if (source && !saved) void Promise.resolve().then(() => renderSlide(JSON.parse(source), 0, images)).then((svg) => { if (!stopped) setCover(svg); }, () => {});
    return () => { stopped = true; };
  }, [source, images, saved]);
  const titles = source ? deckSlides(source) : [];
  const theirs = other ? deckSlides(other) : [];
  return <div className="min-w-0">
    <h3 className="mb-2 text-sm font-medium">{label}</h3>
    {saved ? <DeckCover page={saved} /> : <div className="deck-cover" aria-hidden="true">{cover ? <img className="deck-cover-svg" src={cover} alt="" /> : <Presentation />}</div>}
    {source ? <ol>{titles.map((title, index) => <li key={index} data-changed={theirs[index] !== title}>{title}</li>)}</ol>
      : <p className="mt-2 text-xs text-muted-foreground">{tr("Loading…")}</p>}
  </div>;
}
