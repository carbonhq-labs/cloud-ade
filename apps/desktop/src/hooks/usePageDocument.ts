import { useEffect, useSyncExternalStore } from "react";
import { translate } from "@/lib/i18n";
import { listen, type ServerId } from "@/lib/transport";
import { mergeDeck, mergeLatest, noteWritten, pick } from "@/lib/mergeDocument";
import { workspaceOf } from "@/lib/spaceSession";
import type { LivePage, Unsent } from "@/lib/livePage";
import { lineTo } from "@/lib/liveSpaces";
import { catchUpPage, pageKey, readPage, setPageFavorite, updatePage, type LocatedPage, type Page, type PageTarget } from "@/lib/pages";

export type PageDraft = {
  base: LocatedPage<Page>;
  title: string;
  markdown: string;
  projectPaths: string[];
  favorite: boolean;
  saving: boolean;
  pending: boolean;
  dirty: boolean;
  error: string | null;
  conflict: boolean;
  /// When each paragraph of a shared Page's draft was written, which settles a clash with what others wrote.
  written?: Unsent["written"];
  titleAt?: number;
};
type Entry = { state: PageDraft; kept?: boolean; live?: LivePage; openers: number; listeners: Set<() => void>; timer?: ReturnType<typeof setTimeout>; flight?: Promise<void>; refreshAfterSave?: boolean };
const documents = new Map<string, Entry>();
const STORAGE = "ade.pageDraft.";

/// A Page of a workspace is edited together, in a room. A deck is still saved whole.
export const isSharedPage = (page: LocatedPage<Page>) => workspaceOf(page.server) !== null && page.format !== "opf";
const unsentOf = ({ base, title, markdown, written, titleAt }: PageDraft): Unsent => ({
  title, markdown, written: written ?? [], titleAt: titleAt ?? 0, base: { title: base.title, markdown: base.markdown, revision: base.revision },
});

/// Prepares a document before navigation, including any locally recovered draft.
export function openPageDraft(page: LocatedPage<Page>): PageDraft { return entryFor(page).state; }

function clean(page: LocatedPage<Page>): PageDraft {
  return { base: page, title: page.title, markdown: page.markdown, projectPaths: page.projectPaths, favorite: page.favorite, saving: false, pending: false, dirty: false, error: null, conflict: false };
}

function entryFor(page: LocatedPage<Page>): Entry {
  const key = pageKey(page);
  const existing = documents.get(key);
  if (existing) return existing;
  let state = clean(page);
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE + key) ?? "null") as PageDraft | null;
    if (saved?.base && pageKey(saved.base) === key && typeof saved.markdown === "string" && typeof saved.title === "string" && Array.isArray(saved.projectPaths)) {
      const draft = { ...saved, saving: false, pending: false, dirty: true };
      if (isSharedPage(page)) {
        // Joined by the service, which knows what others wrote since and when.
        const { title, markdown, revision } = saved.base;
        state = { ...draft, base: { ...page, title, markdown, revision }, favorite: page.favorite, projectPaths: page.projectPaths, error: null, conflict: false };
      } else {
      const joined = saved.base.revision !== page.revision && joinDraft(draft, page);
      state = joined ? { ...draft, ...joined }
        : { ...draft, error: saved.base.revision !== page.revision ? "The saved Page changed while this draft was closed." : null, conflict: saved.base.revision !== page.revision };
      }
    }
  } catch { /* A draft remains usable when browser storage is unavailable. */ }
  const entry: Entry = { state, kept: state.dirty, openers: 0, listeners: new Set() };
  documents.set(key, entry);
  return entry;
}

function persist(entry: Entry) {
  const { state } = entry;
  try {
    const key = STORAGE + pageKey(state.base);
    if (state.dirty) localStorage.setItem(key, JSON.stringify(state));
    // Another window on this Page keeps its draft in the same place.
    else if (entry.kept) localStorage.removeItem(key);
    entry.kept = state.dirty;
  } catch { /* The server remains authoritative when local draft storage is full. */ }
}

function publish(entry: Entry, changes: Partial<PageDraft>) {
  const next = { ...entry.state, ...changes };
  next.dirty = entry.live ? entry.live.unsent : next.pending || next.title !== next.base.title || next.markdown !== next.base.markdown ||
    next.favorite !== next.base.favorite || [...next.projectPaths].sort().join("\n") !== [...next.base.projectPaths].sort().join("\n");
  entry.state = next;
  for (const listener of entry.listeners) listener();
}

/// An accepted save only normalizes fields that have not changed since submission.
export function acceptPageSave(current: PageDraft, submitted: PageDraft, saved: LocatedPage<Page>): Partial<PageDraft> {
  return {
    base: saved,
    title: current.title === submitted.title ? saved.title : current.title,
    markdown: current.markdown === submitted.markdown ? saved.markdown : current.markdown,
    projectPaths: current.projectPaths === submitted.projectPaths ? saved.projectPaths : current.projectPaths,
    favorite: current.favorite === submitted.favorite ? saved.favorite : current.favorite,
    saving: false, error: null, conflict: false,
  };
}

/// A workspace deck takes in a teammate's newer version around this draft. Null where both changed the same slide,
/// and always for a Personal one, whose other writer is an agent the reader should hear about.
export function joinDraft(draft: PageDraft, remote: LocatedPage<Page>): Partial<PageDraft> | null {
  const { base } = draft;
  if (!workspaceOf(remote.server) || remote.trashed || remote.format !== "opf") return null;
  const title = pick(base.title, draft.title, remote.title);
  const markdown = mergeDeck(base.markdown, draft.markdown, remote.markdown);
  if (!title || markdown === null) return null;
  return {
    base: remote, title: title.value, markdown, projectPaths: remote.projectPaths,
    favorite: draft.favorite === base.favorite ? remote.favorite : draft.favorite, error: null, conflict: false,
  };
}

/// A live rich edit protects its draft before Markdown serialization has run.
export function markPageDraftPending(target: PageTarget) {
  const entry = documents.get(pageKey(target));
  if (entry) publish(entry, { pending: true });
}

/// Brings a shared Page into its room. Its editor and its drawing code load with the first one.
async function goLive(entry: Entry) {
  const { LivePage } = await import("@/lib/livePage");
  clearTimeout(entry.timer);
  await entry.flight;
  const { base } = entry.state;
  // Checked after the last wait, since two views can get here together.
  if (!entry.live && documents.get(pageKey(base)) === entry) {
    clearTimeout(entry.timer);
    const { dirty } = entry.state;
    const target = { id: base.id, server: base.server };
    const text = { title: entry.state.base.title, markdown: entry.state.base.markdown, revision: entry.state.base.revision };
    entry.live = new LivePage(base.id, lineTo(base.server), {
      changed(page, known, unsent) {
        const changed = known.revision !== entry.state.base.revision;
        publish(entry, {
          ...page, pending: false, saving: !!unsent && !!entry.live?.online, written: unsent?.written, titleAt: unsent?.titleAt,
          base: { ...entry.state.base, ...known, ...(changed && { modified: new Date().toISOString() }) },
        });
        persist(entry);
      },
      async catchUp(unsent, edits) {
        try {
          const saved = await catchUpPage(target, unsent, edits);
          if ("held" in saved) return saved;
          publish(entry, { base: { ...entry.state.base, ...saved } });
          return { title: saved.title, markdown: saved.markdown, revision: saved.revision };
        } catch (reason) { void refreshPageDraft(target); throw reason; }
      },
      failed: (error) => { if (entry.state.error !== error) publish(entry, { error, saving: false }); },
      closed: (error) => { publish(entry, { error, saving: false }); void refreshPageDraft(target); },
    }, text, dirty ? unsentOf(entry.state) : null);
    publish(entry, {});
  }
  if (entry.openers) entry.live?.open();
}

/// The timer belongs to the document, so navigation cannot cancel an autosave.
export function editPageDraft(target: PageTarget, changes: Partial<Pick<PageDraft, "title" | "markdown" | "projectPaths" | "favorite">>) {
  const entry = documents.get(pageKey(target));
  if (!entry) return;
  if (isSharedPage(entry.state.base) && changes.favorite !== undefined) {
    const { favorite } = changes;
    publish(entry, { favorite, base: { ...entry.state.base, favorite } });
    void setPageFavorite(target, favorite).catch((reason) => publish(entry, { favorite: !favorite, base: { ...entry.state.base, favorite: !favorite }, error: String(reason) }));
    return;
  }
  if (entry.live) {
    if (changes.title !== undefined) entry.live.setTitle(changes.title);
    if (changes.markdown !== undefined) entry.live.setSource(changes.markdown);
    return;
  }
  const noted = isSharedPage(entry.state.base) && changes.markdown !== undefined
    && { written: [...noteWritten(new Map(entry.state.written), entry.state.markdown, changes.markdown, Date.now())] };
  publish(entry, { ...changes, ...noted, ...(changes.title !== undefined && { titleAt: Date.now() }), ...(changes.markdown !== undefined ? { pending: false } : {}) });
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    persist(entry);
    if (!entry.state.conflict) void savePageDraft(target);
    // An edit taken back leaves nothing to save, so the newer version it held off is read here.
    if (!entry.state.dirty && entry.refreshAfterSave) { entry.refreshAfterSave = false; void refreshPageDraft(target); }
  }, 700);
}

/// Writes through one queue per Page; later keystrokes remain a separate draft.
export async function savePageDraft(target: PageTarget): Promise<void> {
  const entry = documents.get(pageKey(target));
  if (!entry) return;
  if (entry.live) { if (!entry.state.base.trashed) await entry.live.save(); return; }
  clearTimeout(entry.timer);
  if (entry.flight) { await entry.flight; if (!entry.state.error) await savePageDraft(target); return; }
  if (entry.state.pending || !entry.state.dirty || entry.state.conflict || entry.state.base.trashed) return;
  const submitted = entry.state;
  persist(entry);
  publish(entry, { saving: true, error: null });
  const flight = (async () => {
    try {
      const shared = isSharedPage(submitted.base);
      const saved = shared ? await catchUpPage(target, unsentOf(submitted)) as LocatedPage<Page> : await updatePage(submitted.base, {
        title: submitted.title.trim() || "Untitled", markdown: submitted.markdown,
        projectPaths: submitted.projectPaths, favorite: submitted.favorite,
      });
      const accepted = acceptPageSave(entry.state, submitted, saved);
      if (shared) {
        // The service answers with others' edits in it, which belong under what was typed during the call.
        const mine = noteWritten(new Map(), submitted.markdown, entry.state.markdown, Date.now());
        accepted.markdown = mergeLatest(submitted.markdown, entry.state.markdown, saved.markdown, { mine, theirs: new Map() });
        accepted.written = [...mine];
      }
      publish(entry, accepted);
    } catch (reason) {
      const error = String(reason);
      const conflict = /conflict/i.test(error);
      const remote = conflict && workspaceOf(target.server) ? await readPage(target).catch(() => null) : null;
      // Keys still on their way to Markdown would be lost in a join, so their own save tries again.
      if (remote && entry.state.pending) publish(entry, { saving: false });
      else publish(entry, { saving: false, error, conflict, ...(remote && joinDraft(entry.state, remote)) });
    } finally {
      entry.flight = undefined;
      persist(entry);
      if (entry.refreshAfterSave) { entry.refreshAfterSave = false; void refreshPageDraft(target); }
      if (entry.state.dirty && !entry.state.error) entry.timer = setTimeout(() => void savePageDraft(target), 100);
    }
  })();
  entry.flight = flight;
  await flight;
}

/// External revisions replace a clean editor and flag a dirty one without changing its base.
export async function refreshPageDraft(target: PageTarget) {
  const entry = documents.get(pageKey(target));
  if (!entry) return;
  if (entry.flight) { entry.refreshAfterSave = true; return; }
  if (entry.live?.online) return;
  try {
    const remote = await readPage(target);
    if (entry.live) {
      const { title, markdown, revision } = entry.state.base;
      publish(entry, { base: { ...remote, title, markdown, revision }, favorite: remote.favorite });
      if (!remote.trashed) entry.live.refreshed({ title: remote.title, markdown: remote.markdown, revision: remote.revision });
      return;
    }
    if (!entry.state.dirty && !entry.state.conflict && entry.state.error) publish(entry, { error: null });
    if (entry.flight || remote.revision <= entry.state.base.revision) return;
    if (entry.state.pending && workspaceOf(target.server)) { entry.refreshAfterSave = true; return; }
    if (entry.state.dirty && isSharedPage(remote)) return void savePageDraft(target);
    const joined = entry.state.dirty && !entry.state.conflict ? joinDraft(entry.state, remote) : null;
    if (joined) { publish(entry, joined); void savePageDraft(target); }
    else if (entry.state.dirty) publish(entry, { conflict: true, error: "This Page changed elsewhere. Your draft is kept." });
    else publish(entry, clean(remote));
  } catch (reason) { publish(entry, { error: String(reason) }); }
}

/// Sends what was written while the workspace was out of reach, including by an earlier run of the app.
export async function sendKeptDrafts(server: ServerId) {
  const kept = Object.keys(localStorage).filter((key) => key.startsWith(`${STORAGE}${server}:`)).map((key) => key.slice(STORAGE.length + server.length + 1));
  for (const id of kept) {
    const target = { id, server };
    try {
      if (!documents.has(pageKey(target))) openPageDraft(await readPage(target));
      await savePageDraft(target);
    } catch { /* It stays kept, and the Page says why when it is opened. */ }
  }
}

/// Saves what was typed last, so a move never takes an older document. Throws where a person has to settle it.
export async function settlePageDraft(target: PageTarget) {
  const key = pageKey(target);
  if (!documents.has(key)) {
    if (localStorage.getItem(STORAGE + key) === null) return;
    openPageDraft(await readPage(target));
  }
  // The rich editor hands over its text a moment after the keys.
  for (let i = 0; i < 20 && pageDraft(target)?.pending; i++) await new Promise((resolve) => setTimeout(resolve, 100));
  await savePageDraft(target);
  const state = pageDraft(target);
  if (state?.dirty) throw new Error(translate("Open “{{0}}” and save or resolve it before moving it.", state.title));
}

/// Forgets what was open of a workspace. Edits it has not taken stay on disk for when this person is back.
export function closeWorkspaceDocuments(server: ServerId) {
  for (const [key, entry] of documents) {
    if (!key.startsWith(`${server}:`)) continue;
    clearTimeout(entry.timer);
    entry.live?.close();
    persist(entry);
    documents.delete(key);
  }
}

/// Resolution is explicit; saving the draft still compares against the freshly read revision.
export async function resolvePageDraft(target: PageTarget, choice: "saved" | "draft", reviewedRevision?: number) {
  const entry = documents.get(pageKey(target));
  if (!entry) return false;
  // A room settles everything itself, a restored version included.
  if (entry.live) return true;
  try {
    const remote = await readPage(target);
    if ((choice === "draft" || reviewedRevision !== undefined) && remote.revision !== reviewedRevision) {
      publish(entry, { conflict: true, error: "The document changed again. Review the latest revision before choosing." });
      return false;
    }
    if (choice === "saved") publish(entry, clean(remote));
    else {
      publish(entry, { base: remote, conflict: false, error: null });
      await savePageDraft(target);
    }
    persist(entry);
    return !entry.state.dirty && !entry.state.error;
  } catch (reason) {
    publish(entry, { error: String(reason) });
    return false;
  }
}

/// The room's document, once a shared Page has one.
export function livePageOf(target: PageTarget): LivePage | undefined { return documents.get(pageKey(target))?.live; }

export function pageDraft(target: PageTarget): PageDraft | undefined { return documents.get(pageKey(target))?.state; }

/// Flushes rich-editor text before its owner navigates or the browser closes.
export function persistPageDraft(target: PageTarget) {
  const entry = documents.get(pageKey(target));
  if (!entry) return;
  entry.live?.flush();
  persist(entry);
}

/// UI and agents share revisions; reconnects catch changes missed while offline.
export function usePageDocument(page: LocatedPage<Page>, active: boolean) {
  const entry = entryFor(page);
  const state = useSyncExternalStore((listener) => {
    entry.listeners.add(listener);
    return () => { entry.listeners.delete(listener); };
  }, () => entry.state);
  const key = pageKey(page);
  const { trashed } = state.base;
  useEffect(() => {
    if (!active || trashed || !isSharedPage(page)) return;
    let here = false;
    const look = () => {
      const seen = !document.hidden;
      if (seen) entry.live?.open();
      else entry.live?.rest(5 * 60_000);
      if (here !== seen) { here = seen; entry.openers += seen ? 1 : -1; }
    };
    look();
    goLive(entry).catch((reason) => publish(entry, { error: String(reason) }));
    document.addEventListener("visibilitychange", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
      if (here) entry.openers--;
      if (!entry.openers) entry.live?.rest();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry, active, trashed]);
  useEffect(() => {
    if (!active) return;
    void refreshPageDraft(page);
    const off = listen<{ id?: string }>("pages_changed", ({ payload, server }) => {
      // A workspace says only that something in it changed.
      if (server === page.server && (!payload.id || payload.id === page.id)) void refreshPageDraft(page);
    });
    const reconnect = listen("live_state", ({ server }) => { if (server === page.server) void refreshPageDraft(page); });
    return () => { void off.then((fn) => fn()); void reconnect.then((fn) => fn()); };
  // A Page's stable identity selects its queue, independently of local keystrokes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, active]);
  return state;
}
