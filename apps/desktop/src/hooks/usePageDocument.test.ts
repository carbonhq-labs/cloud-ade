import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ update: vi.fn(), read: vi.fn(), catchUp: vi.fn(), favorite: vi.fn() }));
vi.mock("@/lib/pages", async (original) => ({ ...(await original<typeof import("@/lib/pages")>()), updatePage: calls.update, readPage: calls.read, catchUpPage: calls.catchUp, setPageFavorite: calls.favorite }));
vi.mock("@/lib/transport", () => ({ listen: vi.fn(async () => () => {}), LOCAL: "local", qualify: (p: string) => p }));
import { closeWorkspaceDocuments, editPageDraft, markPageDraftPending, openPageDraft, pageDraft, refreshPageDraft, resolvePageDraft, savePageDraft, sendKeptDrafts, settlePageDraft } from "./usePageDocument";
import type { LocatedPage, Page } from "@/lib/pages";

let id = 0;
const page = (): LocatedPage<Page> => ({ id: `test-${++id}`, server: "local", title: "Original", markdown: "# Original\n", projectPaths: ["/a"], revision: 1, favorite: false, trashed: false, created: "2026-11-08", modified: "2026-11-08" });

beforeEach(() => { vi.useFakeTimers(); calls.update.mockReset(); calls.read.mockReset(); calls.catchUp.mockReset(); calls.favorite.mockReset(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe("managed Page drafts", () => {
  it("does not save or normalize an untouched document", async () => {
    const original = page();
    openPageDraft(original);
    await savePageDraft(original);
    expect(calls.update).not.toHaveBeenCalled();
    expect(pageDraft(original)?.markdown).toBe(original.markdown);
  });

  it("keeps edits made while a save is in flight", async () => {
    const original = page();
    openPageDraft(original);
    let finish!: (saved: LocatedPage<Page>) => void;
    calls.update.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    editPageDraft(original, { markdown: "first edit" });
    const saving = savePageDraft(original);
    editPageDraft(original, { markdown: "second edit" });
    finish({ ...original, markdown: "first edit", revision: 2 });
    await saving;
    expect(pageDraft(original)).toMatchObject({ markdown: "second edit", dirty: true, base: { revision: 2, markdown: "first edit" } });
  });

  it("normalizes only the submitted title and project order after acceptance", async () => {
    const original = page();
    openPageDraft(original);
    editPageDraft(original, { title: "  New title  ", projectPaths: ["/z", "/a"] });
    calls.update.mockResolvedValue({ ...original, title: "New title", projectPaths: ["/a", "/z"], revision: 2 });
    await savePageDraft(original);
    expect(pageDraft(original)).toMatchObject({ title: "New title", projectPaths: ["/a", "/z"], dirty: false });
  });

  it("protects rich input before its delayed Markdown serialization", async () => {
    const original = page();
    openPageDraft(original);
    markPageDraftPending(original);
    calls.read.mockResolvedValue({ ...original, markdown: "agent edit", revision: 2 });
    await refreshPageDraft(original);
    await savePageDraft(original);
    expect(calls.update).not.toHaveBeenCalled();
    expect(pageDraft(original)).toMatchObject({ conflict: true, markdown: original.markdown, base: { revision: 1 } });
  });

  it("stops autosave at a conflict until the user resolves it", async () => {
    const original = page();
    openPageDraft(original);
    editPageDraft(original, { markdown: "my draft" });
    calls.update.mockRejectedValueOnce("Page conflict: expected revision 1, found 2");
    await savePageDraft(original);
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.update).toHaveBeenCalledTimes(1);
    expect(pageDraft(original)).toMatchObject({ markdown: "my draft", conflict: true, dirty: true });
    calls.read.mockResolvedValue({ ...original, revision: 2, markdown: "agent edit" });
    calls.update.mockResolvedValue({ ...original, revision: 3, markdown: "my draft" });
    await resolvePageDraft(original, "draft", 2);
    expect(calls.update.mock.calls[1][0].revision).toBe(2);
    expect(pageDraft(original)).toMatchObject({ dirty: false, conflict: false, base: { revision: 3 } });
  });

  it.each(["draft", "saved"] as const)("preserves the draft when the reviewed revision changes before choosing %s", async (choice) => {
    const original = page();
    openPageDraft(original);
    editPageDraft(original, { markdown: "my draft" });
    calls.read.mockResolvedValue({ ...original, revision: 3, markdown: "unseen agent edit" });
    expect(await resolvePageDraft(original, choice, 2)).toBe(false);
    expect(calls.update).not.toHaveBeenCalled();
    expect(pageDraft(original)).toMatchObject({ markdown: "my draft", conflict: true, base: { revision: 1 } });
  });

  it("catches up on an agent change delivered before the UI save reply", async () => {
    const original = page();
    openPageDraft(original);
    let finish!: (saved: LocatedPage<Page>) => void;
    calls.update.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    calls.read.mockResolvedValue({ ...original, revision: 3, markdown: "agent edit after UI commit" });
    editPageDraft(original, { markdown: "UI edit" });
    const saving = savePageDraft(original);
    await refreshPageDraft(original);
    finish({ ...original, markdown: "UI edit", revision: 2 });
    await saving;
    await Promise.resolve();
    expect(calls.read).toHaveBeenCalledTimes(1);
    expect(pageDraft(original)).toMatchObject({ markdown: "agent edit after UI commit", dirty: false, base: { revision: 3 } });
  });
});

describe("workspace Page drafts", () => {
  const body = "One.\n\nTwo.\n";
  const shared = () => ({ ...page(), server: "workspace-w1", markdown: body, projectPaths: [] });

  it("sends what was written with when, and takes in the answer around later keys", async () => {
    const original = shared();
    openPageDraft(original);
    editPageDraft(original, { markdown: body.replace("One", "Mine") });
    let answer!: (saved: LocatedPage<Page>) => void;
    calls.catchUp.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const saving = savePageDraft(original);
    expect(calls.catchUp.mock.calls[0][1]).toMatchObject({ markdown: "Mine.\n\nTwo.\n", base: { revision: 1, markdown: body }, written: expect.arrayContaining([["Mine.", expect.any(Number)]]) });
    editPageDraft(original, { markdown: "Mine now.\n\nTwo.\n" });
    answer({ ...original, markdown: "Mine.\n\nTheirs.\n", revision: 3 });
    await saving;
    expect(pageDraft(original)).toMatchObject({ markdown: "Mine now.\n\nTheirs.\n", dirty: true, conflict: false, base: { revision: 3 } });
  });

  it("never asks which version to keep", async () => {
    const original = shared();
    openPageDraft(original);
    editPageDraft(original, { markdown: body.replace("One", "Mine") });
    calls.read.mockResolvedValue({ ...original, markdown: body.replace("One", "Theirs"), revision: 2 });
    calls.catchUp.mockResolvedValueOnce({ ...original, markdown: "Mine.\n\nTwo.\n", revision: 3 });
    await refreshPageDraft(original);
    await vi.advanceTimersByTimeAsync(50);
    expect(calls.update).not.toHaveBeenCalled();
    expect(pageDraft(original)).toMatchObject({ markdown: "Mine.\n\nTwo.\n", dirty: false, conflict: false, base: { revision: 3 } });
  });

  it("stars a shared Page without saving its text", async () => {
    const original = shared();
    openPageDraft(original);
    calls.favorite.mockResolvedValueOnce(undefined);
    editPageDraft(original, { favorite: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(pageDraft(original)).toMatchObject({ favorite: true, dirty: false });
    expect(calls.catchUp).not.toHaveBeenCalled();
    calls.favorite.mockRejectedValueOnce("Offline");
    editPageDraft(original, { favorite: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(pageDraft(original)).toMatchObject({ favorite: true, error: "Offline" });
  });

  it("waits for live typing before taking in a newer version", async () => {
    const original = shared();
    openPageDraft(original);
    markPageDraftPending(original);
    calls.read.mockResolvedValue({ ...original, markdown: body.replace("Two", "Theirs"), revision: 2 });
    await refreshPageDraft(original);
    expect(pageDraft(original)).toMatchObject({ markdown: body, conflict: false });
    editPageDraft(original, { markdown: body });
    await vi.advanceTimersByTimeAsync(800);
    expect(pageDraft(original)).toMatchObject({ markdown: body.replace("Two", "Theirs"), dirty: false });
  });

  it("keeps an edit made offline and sends it on reconnect", async () => {
    const original = shared();
    openPageDraft(original);
    editPageDraft(original, { title: "Offline" });
    calls.catchUp.mockRejectedValueOnce("Carbon can’t reach the workspace.");
    await savePageDraft(original);
    expect(pageDraft(original)).toMatchObject({ dirty: true, conflict: false });
    vi.stubGlobal("localStorage", { [`ade.pageDraft.workspace-w1:${original.id}`]: "", setItem: () => {}, removeItem: () => {}, getItem: () => null });
    calls.catchUp.mockResolvedValueOnce({ ...original, title: "Offline", revision: 2 });
    await sendKeptDrafts("workspace-w1");
    vi.unstubAllGlobals();
    expect(pageDraft(original)).toMatchObject({ dirty: false, error: null, base: { revision: 2 } });
  });

  it("saves a draft before its Page moves, and refuses where it cannot", async () => {
    const original = page();
    openPageDraft(original);
    editPageDraft(original, { markdown: "last words" });
    calls.update.mockResolvedValueOnce({ ...original, markdown: "last words", revision: 2 });
    await settlePageDraft(original);
    expect(pageDraft(original)).toMatchObject({ dirty: false, base: { revision: 2 } });
    editPageDraft(original, { markdown: "more" });
    calls.update.mockRejectedValueOnce(new Error("Revision conflict."));
    await expect(settlePageDraft(original)).rejects.toThrow("Original");
  });

  it("forgets a workspace's documents and keeps what was not sent", () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
    const [read, edited, other] = [{ ...page(), server: "workspace-w2" }, { ...page(), server: "workspace-w2" }, page()];
    for (const one of [read, edited, other]) openPageDraft(one);
    editPageDraft(edited, { markdown: "offline" });
    closeWorkspaceDocuments("workspace-w2");
    expect([read, edited, other].map((one) => !!pageDraft(one))).toEqual([false, false, true]);
    expect([...kept.keys()]).toEqual([`ade.pageDraft.workspace-w2:${edited.id}`]);
    expect(openPageDraft(edited).markdown).toBe("offline");
    vi.unstubAllGlobals();
  });
});
