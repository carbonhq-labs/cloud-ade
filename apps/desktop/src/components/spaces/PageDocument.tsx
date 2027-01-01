import { useTranslate, displayLocale, translate } from "@/lib/i18n";
import { useMarkdownView } from "@/lib/viewPreferences";
import { folderNameOf } from "@/lib/projectFolders";
import { Suspense, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Check, Code2, Eye, FileText, Folder, History, Loader2, Link2, ListTree, MessageSquarePlus, MoreHorizontal, PanelTop, Presentation, Paperclip, SlidersHorizontal, Star, Trash2, Undo2, type LucideIcon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useHotkey } from "@/hooks/useHotkey";
import { editPageDraft, isSharedPage, livePageOf, markPageDraftPending, pageDraft, persistPageDraft, refreshPageDraft, resolvePageDraft, savePageDraft, usePageDocument } from "@/hooks/usePageDocument";
import { isOffline, openPage, pageUrl, referencePageInTask, startChatWithPages, readPage, type LocatedPage, type Page, type PageTarget } from "@/lib/pages";
import { movedCaret } from "@/lib/mergeDocument";
import { artifactPageSource, richMarkdownReason } from "@/lib/pageMarkdown";
import { formOf } from "../../../../cloud/pageForm.mjs";
import { invoke, serverOfPath } from "@/lib/transport";
import { workspaceOf } from "@/lib/spaceSession";
import { useSpacesWorkspace } from "@/lib/workspaceCloud";
import { serverName } from "@/lib/servers";
import { cn } from "@/lib/utils";
import { preloadable } from "@/lib/preloadable";
import type { Project } from "@/types/events";
import type { PageEditorHandle } from "./RichPageEditor";
import PageHistory from "./PageHistory";
import { documentActions } from "./workspaceActions";
import PageBacklinks from "./PageBacklinks";
import PageMentionPicker from "./PageMentionPicker";
import PagePreview, { resolvePageImage } from "./PagePreview";
import { uploadSpaceAsset, usePageAssets } from "@/hooks/usePageAssets";
import LinearSyncPanel from "./LinearSyncPanel";
import DocumentOutline from "./DocumentOutline";
import { FollowFrame, peopleOf, PeopleHere, SourceCarets, useFollowing, useLive } from "./LivePeople";

/// Spaces preloads it soon after it opens, so the first Page opened doesn't wait on it (#400).
export const RichPageEditor = preloadable(() => import("./RichPageEditor"));
type Mode = "rich" | "source" | "preview";

/// Keeps the caret on its words when a field's text changes without a key typed in it.
function useSteadyCaret(field: RefObject<HTMLTextAreaElement | null>, value: string) {
  const caret = useRef<[number, number]>([0, 0]);
  const typed = useRef<string | null>(null);
  const before = useRef(value);
  useLayoutEffect(() => {
    const [was, by, element] = [before.current, typed.current, field.current];
    before.current = value;
    typed.current = null;
    if (!element || was === value || by === value || document.activeElement !== element) return;
    element.setSelectionRange(movedCaret(was, value, caret.current[0]), movedCaret(was, value, caret.current[1]));
  }, [field, value]);
  const at = ({ selectionStart, selectionEnd }: HTMLTextAreaElement) => { caret.current = [selectionStart, selectionEnd]; };
  return { at, typing: (element: HTMLTextAreaElement) => { typed.current = element.value; at(element); } };
}

/// Document state survives its view; the editor is only one way of editing that state.
export default function PageDocument({ page, active, projects, visibleProjects, onSaved, onTrashed, onMoved, onFlushReady }: {
  page: LocatedPage<Page>; active: boolean; projects: Project[]; visibleProjects: string[] | null;
  onSaved: (page: LocatedPage<Page>) => void;
  onTrashed: () => void; onMoved: (to: PageTarget) => void; onFlushReady: (flush: () => void) => void;
}) {
  const tr = useTranslate();
  const draft = usePageDocument(page, active);
  const { assets, error: assetError, refresh: refreshAssets } = usePageAssets(page, active);
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<number | null>(null);
  const [linkPickerOpen, setLinkPickerOpen] = useState(false);
  const artifact = artifactPageSource(draft.markdown) !== null;
  const together = isSharedPage(page);
  const live = livePageOf(page);
  useLive(live);
  const sourceForm = together && (live?.form ?? formOf(draft.markdown)) === "source";
  const reason = richMarkdownReason(draft.markdown) ?? (sourceForm ? tr("This Page is too long to edit together as a document. Edit its source instead.") : null);
  const body = live ? live.source : draft.markdown;
  const [preferred] = useMarkdownView();
  const [chosen, setMode] = useState<Mode>(() => artifact ? "preview" : reason && preferred === "rich" ? "source" : preferred);
  // Someone else can turn the document into one only its source shows.
  const mode = chosen === "rich" && sourceForm ? "source" : chosen;
  useEffect(() => { if (mode !== chosen) setMode(mode); }, [mode, chosen]);
  const [editorPending, setEditorPending] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [wide, setWide] = useState(false);
  const [formatting, setFormatting] = useState(false);
  const [copied, setCopied] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLTextAreaElement>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (copiedTimer.current) clearTimeout(copiedTimer.current); }, []);
  useLayoutEffect(() => {
    const field = title.current;
    if (!field) return;
    let width = field.getBoundingClientRect().width;
    let frame = 0;
    const fit = () => {
      if (!field.getBoundingClientRect().width) return;
      field.style.height = "auto";
      field.style.height = `${field.scrollHeight}px`;
    };
    fit();
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === width) return;
      width = entry.contentRect.width;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    observer.observe(field);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [draft.title]);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [remote, setRemote] = useState<LocatedPage<Page> | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const editor = useRef<PageEditorHandle>(null);
  const richEdited = useRef(false);
  const source = useRef<HTMLTextAreaElement>(null);
  const titleCaret = useSteadyCaret(title, draft.title);
  const sourceCaret = useSteadyCaret(source, body);
  const people = live ? peopleOf(live) : [];
  const [followed, setFollowed] = useState<string | null>(null);
  const leader = people.find(({ key }) => key === followed);
  useFollowing(live, scroll, source, mode, leader, () => setFollowed(null));
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const isDirty = draft.dirty || editorPending;
  const bodyGeneration = useRef(0);
  const [editorGeneration, setEditorGeneration] = useState(0);

  const flush = () => {
    if (mode === "rich" && editor.current && richEdited.current) {
      const markdown = editor.current.getMarkdown();
      editPageDraft(page, { markdown });
      richEdited.current = false;
    }
    setEditorPending(false);
    persistPageDraft(page);
  };
  const save = async () => { flush(); await savePageDraft(page); };
  const switchMode = (next: Mode) => {
    flush();
    const current = pageDraft(page);
    if (next === "rich" && current && (richMarkdownReason(current.markdown) || (live && live.form === "source"))) return;
    setMode(next);
  };
  useEffect(() => {
    onFlushReady(flush);
    const unload = () => flush();
    window.addEventListener("beforeunload", unload);
    return () => { window.removeEventListener("beforeunload", unload); };
  });
  useEffect(() => {
    if (draft.base.revision !== page.revision) onSaved(draft.base);
  }, [draft.base, page.revision, onSaved]);
  // A body the editor didn't write came from someone else. It goes in around the caret, before another key can land.
  const previousBody = useRef(draft.markdown);
  useLayoutEffect(() => {
    const before = previousBody.current;
    previousBody.current = draft.markdown;
    if (live || draft.markdown === before) return;
    const rich = editor.current;
    if (!rich || draft.pending || editorPending || rich.getMarkdown() === draft.markdown) return;
    const unsafe = richMarkdownReason(draft.markdown);
    if (unsafe) setMode("source");
    else if (!rich.applyMarkdown(draft.markdown)) setEditorGeneration(++bodyGeneration.current);
  }, [live, draft.markdown, draft.pending, editorPending]);
  useHotkey("doc.save", () => void save(), { enabled: active && !draft.base.trashed, page: true });

  const insert = (text: string) => {
    if (mode === "rich" && editor.current) editor.current.insertMarkdown(text);
    else {
      const current = live?.source ?? pageDraft(page)?.markdown ?? draftRef.current.markdown;
      const from = source.current?.selectionStart ?? current.length;
      const to = source.current?.selectionEnd ?? from;
      editPageDraft(page, { markdown: `${current.slice(0, from)}${text}${current.slice(to)}` });
      source.current?.focus();
    }
  };
  const upload = async (files: FileList | null) => {
    if (!files?.length || uploading !== null) return;
    setUploading(0); setActionError(null);
    try {
      for (const file of Array.from(files)) {
        const asset = await uploadSpaceAsset(page, file, setUploading);
        await refreshAssets();
        const label = asset.name.replace(/[\\[\]]/g, "\\$&");
        insert(`${asset.mimeType.startsWith("image/") ? "!" : ""}[${label}](${asset.url})\n\n`);
      }
    } catch (reason) { setActionError(String(reason)); }
    finally { setUploading(null); if (fileInput.current) fileInput.current.value = ""; }
  };
  const referenceInTask = async (makeDeck = false) => {
    await save();
    const current = pageDraft(page);
    if (current && !current.dirty && !current.conflict && !current.saving) {
      if (makeDeck) startChatWithPages([current.base], "Create a slide deck from this Page. Write OpenPresentation JSON, then save it in Carbon Spaces with `carbon pages create-deck --title <title> --file <deck.json>`.");
      else referencePageInTask(current.base);
    }
    else setActionError(translate("Save or resolve this Page before referencing it in a task."));
  };

  const trash = async () => {
    await save();
    const current = pageDraft(page);
    if (!current || current.dirty || current.error) return;
    try {
      await invoke("set_page_trashed", { id: page.id, revision: current.base.revision, trashed: !current.base.trashed }, page.server);
      await refreshPageDraft(page);
      onTrashed();
    } catch (error) { setActionError(String(error)); }
  };
  const compare = async () => {
    flush();
    setConflictOpen(true);
    try { setRemote(await readPage(page)); }
    catch (error) { setActionError(String(error)); }
  };
  const resolve = async (choice: "saved" | "draft") => {
    await resolvePageDraft(page, choice, remote?.revision);
    if (choice === "saved") { bodyGeneration.current++; setEditorGeneration(bodyGeneration.current); }
    setConflictOpen(false);
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(pageUrl({ id: page.id, server: page.server }));
      setCopied(true);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch { setActionError(translate("The link could not be copied. Try again.")); }
  };
  const workspace = useSpacesWorkspace();
  const shared = workspaceOf(page.server) !== null;
  /// Everything typed is saved before the document leaves, or the move would take an older one.
  const settle = async () => {
    await save();
    const current = pageDraft(page);
    if (!current || current.dirty || current.error) throw new Error(translate("Save or resolve this Page before moving it."));
  };
  const moves = documentActions({ ...draft.base, shared: draft.base.shared ?? page.shared }, workspace?.server, settle, onMoved);
  const offline = !draft.conflict && isOffline(draft.error);
  const status = offline ? (isDirty ? "Offline. Draft kept" : "Offline") : draft.saving ? "Saving…" : draft.conflict ? "Draft kept" : isDirty ? "Unsaved changes" : "Saved";
  const projectOptions = [...new Map([
    ...draft.projectPaths.flatMap((path) => {
      const name = folderNameOf(path);
      return name === null ? [] : [{ path, name }];
    }),
    ...projects.filter((project) => serverOfPath(project.path) === page.server),
  ].map((project) => [project.path, project])).values()];

  const opening = <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />{tr("Opening editor…")}</div>;

  return <div className="spaces-document" data-wide={wide}>
    <div className="spaces-document-tools">
      <div className="spaces-document-crumb"><FileText aria-hidden="true" /><span>{draft.title || tr("Untitled")}</span></div>
      <DocumentTool label={draft.favorite ? tr("Remove from favorites") : tr("Add to favorites")} Icon={Star} selected={draft.favorite} disabled={draft.base.trashed} onClick={() => editPageDraft(page, { favorite: !draft.favorite })} />
      <DropdownMenu><DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label={tr("Document options")}><MoreHorizontal /></Button></DropdownMenuTrigger><DropdownMenuContent className="w-56">
        <DropdownMenuLabel>{tr("Document")}</DropdownMenuLabel>
        {moves.map((move) => <DropdownMenuItem key={move.label} onSelect={() => { setActionError(null); void Promise.resolve(move.run()).catch((reason) => setActionError(String(reason))); }}>{move.icon}{move.label}</DropdownMenuItem>)}
        <DropdownMenuItem onSelect={() => void copyLink()}><Link2 />{tr("Copy document link")}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => { flush(); setOutlineOpen(false); setHistoryOpen((v) => !v); }}><History />{tr("Version history")}</DropdownMenuItem>
        <DropdownMenuItem disabled={draft.base.trashed} onSelect={() => setLinkPickerOpen(true)}><Link2 />{tr("Link another Page")}</DropdownMenuItem>
        <DropdownMenuItem disabled={draft.base.trashed || uploading !== null} onSelect={() => fileInput.current?.click()}><Paperclip />{tr("Attach files…")}</DropdownMenuItem>
        <DropdownMenuItem disabled={draft.base.trashed} onSelect={() => void referenceInTask()}><MessageSquarePlus />{tr("Use in task")}</DropdownMenuItem>
        <DropdownMenuItem disabled={draft.base.trashed} onSelect={() => void referenceInTask(true)}><Presentation />{tr("Create slides with agent")}</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem checked={mode === "rich"} disabled={!!reason || draft.base.trashed} onCheckedChange={() => switchMode("rich")}>{tr("Edit document")}</DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem checked={mode === "source"} onCheckedChange={() => switchMode("source")}><Code2 />{tr("Markdown source")}</DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem checked={mode === "preview"} onCheckedChange={() => switchMode("preview")}><Eye />{tr("Preview")}</DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={draft.base.shared?.removable === false} variant={draft.base.trashed ? "default" : "destructive"} onSelect={() => void trash()}>{draft.base.trashed ? <Undo2 /> : <Trash2 />}{draft.base.trashed ? tr("Restore document") : tr("Move to trash")}</DropdownMenuItem>
      </DropdownMenuContent></DropdownMenu>
      <div className="spaces-document-meta">
        <span role="status" className="spaces-document-status">{status}</span>
        {artifact && !draft.base.trashed && <Button size="sm" variant="ghost" onClick={() => switchMode(mode === "source" ? "preview" : "source")}>
          {mode === "source" ? <><Eye />{tr("Preview")}</> : <><Code2 />{tr("Edit source")}</>}
        </Button>}
        <PeopleHere people={people} following={leader?.key ?? null} onFollow={setFollowed} />
        {isDirty && !live?.online && <Button size="sm" variant="ghost" onClick={() => void save()} disabled={draft.saving || draft.conflict}>{tr("Save")}</Button>}
        <DropdownMenu><DropdownMenuTrigger asChild><Button size="sm" variant="ghost" aria-label={tr("Document display options and metadata")}><SlidersHorizontal /><span className="spaces-document-edited">{tr("Edited")} {new Date(draft.base.modified).toLocaleDateString(displayLocale(), { month: "short", day: "numeric" })}</span></Button></DropdownMenuTrigger><DropdownMenuContent align="end" className="w-60">
          <DropdownMenuLabel>{tr("Display options")}</DropdownMenuLabel>
          <DropdownMenuCheckboxItem checked={wide} onCheckedChange={setWide}>{tr("Full width")}</DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem checked={formatting} disabled={mode !== "rich" || draft.base.trashed} onCheckedChange={setFormatting}><PanelTop />{tr("Formatting toolbar")}</DropdownMenuCheckboxItem>
          <DropdownMenuSeparator />
          {!shared && <><DropdownMenuLabel>{tr("Linked projects")}</DropdownMenuLabel>
          {projectOptions.map((p) => <DropdownMenuCheckboxItem key={p.path} checked={draft.projectPaths.includes(p.path)} disabled={draft.base.trashed} onSelect={(e) => e.preventDefault()} onCheckedChange={(checked) => editPageDraft(page, { projectPaths: checked ? [...draft.projectPaths, p.path] : draft.projectPaths.filter((path) => path !== p.path) })}><Folder />{p.name}</DropdownMenuCheckboxItem>)}
          {!projectOptions.length && <DropdownMenuItem disabled>{tr("No projects on this server")}</DropdownMenuItem>}</>}
          {draft.base.shared && <DropdownMenuLabel>{tr("Created by {{0}}", draft.base.shared.creatorName ?? "—")}<br />{tr("Edited by {{0}}", draft.base.shared.editorName ?? "—")}</DropdownMenuLabel>}
          <DropdownMenuSeparator /><DropdownMenuLabel>{serverName(page.server)} {tr("· Revision")} {draft.base.revision}</DropdownMenuLabel>
        </DropdownMenuContent></DropdownMenu>
        <DocumentTool label={copied ? tr("Link copied") : tr("Copy document link")} Icon={copied ? Check : Link2} onClick={() => void copyLink()} />
        <DocumentTool label={outlineOpen ? tr("Close outline") : tr("Open outline")} Icon={ListTree} selected={outlineOpen} disabled={mode === "source"} onClick={() => { setHistoryOpen(false); setOutlineOpen((v) => !v); }} />
      </div>
    </div>
    {((!offline && draft.error) || actionError || assetError) && <div className="spaces-error" role="alert">{actionError || draft.error || assetError}<button onClick={() => draft.conflict ? void compare() : void save()}>{draft.conflict ? tr("Review changes") : tr("Retry")}</button></div>}
    <input ref={fileInput} type="file" multiple className="hidden" aria-label={tr("Attach files to Page")} onChange={(event) => void upload(event.target.files)} />
    {uploading !== null && <div className="px-[5.5%] py-2 text-xs text-muted-foreground" role="status">{tr("Uploading attachment…")} {Math.round(uploading * 100)}%</div>}
    <div className="spaces-document-body">
      <div ref={scroll} className="spaces-document-scroll"><article className="spaces-document-content">
        <div className="spaces-document-icon"><FileText aria-hidden="true" /></div>
        <textarea ref={title} rows={1} className="spaces-document-title" value={draft.title} onSelect={(e) => titleCaret.at(e.currentTarget)} onChange={(e) => { titleCaret.typing(e.target); editPageDraft(page, { title: e.target.value.replace(/\n/g, " ") }); }} placeholder={tr("Untitled")} aria-label={tr("Page title")} readOnly={draft.base.trashed} />
        {mode === "source" && reason && <p className="mb-5 text-xs text-muted-foreground">{reason}</p>}
        {mode === "preview" || draft.base.trashed ? <PagePreview title={draft.title} markdown={draft.markdown || "*This Page is empty.*"} server={page.server} assets={assets} onOpenPage={openPage} /> : mode === "source" ?
          <div className="relative">
            <textarea ref={source} className="spaces-source" value={body} onSelect={(e) => { sourceCaret.at(e.currentTarget); live?.showCaret([e.currentTarget.selectionStart, e.currentTarget.selectionEnd]); }} onBlur={() => live?.showCaret(null)} onCompositionStart={() => live?.compose(true)} onCompositionEnd={() => live?.compose(false)} onChange={(e) => { sourceCaret.typing(e.target); editPageDraft(page, { markdown: e.target.value }); live?.showCaret([e.target.selectionStart, e.target.selectionEnd]); }} aria-label={tr("Page Markdown")} placeholder={tr("Start writing in Markdown…")} spellCheck={false} />
            {live && <SourceCarets live={live} field={source} />}
          </div> : together && !live ? opening :
          <Suspense fallback={opening}><RichPageEditor key={live?.seat ?? editorGeneration} ref={editor} live={live} showToolbar={formatting} markdown={draft.markdown} resolveImage={(src) => resolvePageImage(src, page.server, assets)} onAttach={() => fileInput.current?.click()} onOpenPage={(target) => openPage({ ...target, server: target.relative ? page.server : target.server })} onEdit={() => { richEdited.current = true; markPageDraftPending(page); setEditorPending(true); }} onChange={(markdown) => { editPageDraft(page, { markdown }); persistPageDraft(page); richEdited.current = false; setEditorPending(false); }} /></Suspense>}
        {!shared && <LinearSyncPanel page={draft.base} dirty={isDirty} active={active} onPageUpdated={() => { void refreshPageDraft(page); }} />}
        <PageBacklinks page={page} active={active} visibleProjects={visibleProjects} />
      </article></div>
      {leader && <FollowFrame person={leader} onStop={() => setFollowed(null)} />}
      <DocumentOutline containerRef={scroll} contentKey={page.server + ":" + page.id + ":" + mode} open={outlineOpen && mode !== "source"} onOpenChange={setOutlineOpen} />
      {historyOpen && <PageHistory page={draft.base} assets={assets} dirty={isDirty} onClose={() => setHistoryOpen(false)} onRestored={() => { void resolvePageDraft(page, "saved"); bodyGeneration.current++; setEditorGeneration(bodyGeneration.current); }} />}
    </div>
    <PageMentionPicker contextKey={`${page.server}:${page.id}`} open={linkPickerOpen} onOpenChange={setLinkPickerOpen} visibleProjects={visibleProjects} onSelect={(linked) => {
      const label = linked.title.replace(/[\\[\]]/g, "\\$&");
      insert(`[${label}](${pageUrl({ id: linked.id, server: linked.server, relative: linked.server === page.server })})`);
    }} />
    <Dialog open={conflictOpen} onOpenChange={setConflictOpen}><DialogContent className="max-w-4xl"><DialogHeader><DialogTitle>{tr("This Page changed elsewhere")}</DialogTitle><DialogDescription>{tr("Compare the saved document with your draft. Both versions remain available in history after you save.")}</DialogDescription></DialogHeader><div className="grid min-h-0 grid-cols-2 gap-4"><div><h3 className="mb-2 text-sm font-medium">{tr("Saved Page")}</h3><pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-3 text-xs">{remote ? `${remote.title}\n\n${remote.markdown}` : tr("Loading…")}</pre></div><div><h3 className="mb-2 text-sm font-medium">{tr("Your draft")}</h3><pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-3 text-xs">{draft.title}{"\n\n"}{draft.markdown}</pre></div></div><div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setConflictOpen(false)}>{tr("Keep editing")}</Button><Button variant="outline" disabled={!remote} onClick={() => void resolve("saved")}>{tr("Use saved version")}</Button><Button disabled={!remote} onClick={() => void resolve("draft")}>{tr("Save my version")}</Button></div></DialogContent></Dialog>
  </div>;
}

function DocumentTool({ label, Icon, selected, disabled, onClick }: { label: string; Icon: LucideIcon; selected?: boolean; disabled?: boolean; onClick: () => void }) {
  return <Tooltip><TooltipTrigger asChild><Button size="icon-sm" variant="ghost" aria-label={label} aria-pressed={selected} disabled={disabled} onClick={onClick}><Icon className={cn(selected && "text-primary")} /></Button></TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>;
}
