import { inflateCanvasGzip, type CanvasSavePayload } from "./canvasSave";
import { request, requireCanvasAccess } from "@/lib/workspaceCloud";
import { invoke } from "@/lib/transport";
import type { SentDraft } from "./canvasDraft";

export type CanvasLocation = { projectPath: string; folder: string; name: string; archived: boolean };

export function sharedCanvas(project: string) {
  const match = /^carbon-cloud:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(project);
  return match && { user: match[1], workspace: match[2], id: match[3] };
}

export async function readCanvas(args: CanvasLocation) {
  const shared = sharedCanvas(args.projectPath);
  if (shared) {
    requireCanvasAccess(shared.user, shared.workspace);
    return (await request<{ body: string }>("sharedRead", shared)).body;
  }
  const raw = await invoke<string>("read_canvas_document", {
    ...args,
    gzip: typeof DecompressionStream !== "undefined",
  });
  return decodeCanvas(raw);
}

type CanvasReply = string | { content?: string; unchanged?: boolean; preview?: string; steps?: Extract<SentDraft, { from: string }>; owner?: string; waiting?: string; merges?: boolean; joining?: boolean };

/** What the caller already holds: a file goes by its hash, a shared canvas by the service's revision. */
type KnownCanvas = { sharedRevision?: number; draftRevision?: string; revision(): Promise<string | undefined> };

/**
 * The saved canvas and any draft over it. `content` is null when the canvas is still at `known`,
 * which spares sending it. A server from before that argument ignores it and sends the canvas.
 *
 * `draft` comes as what changed since the version `known` holds, which with none is the saved canvas.
 * `wholeDraft` asks for all of it, as does an app that names no version, and older servers send no other.
 *
 * `opening` is for a board with nothing on it: a large canvas that must first be joined with its draft
 * comes at once without it, as `joining`. The next read waits for the draft.
 */
export async function readCanvasWithPreview(args: CanvasLocation, known?: KnownCanvas, wholeDraft = false, opening = false) {
  const shared = sharedCanvas(args.projectPath);
  if (shared) {
    requireCanvasAccess(shared.user, shared.workspace);
    const reply = await request<{ body?: string; revision?: number; unchanged?: boolean }>("sharedRead", { ...shared, known: known?.sharedRevision });
    return { content: reply.unchanged ? null : reply.body!, sharedRevision: reply.revision, draft: null, owner: null, waiting: null, merges: false, joining: false };
  }
  const revision = await known?.revision();
  const result = await invoke<CanvasReply>("read_canvas_document", {
    ...args,
    gzip: typeof DecompressionStream !== "undefined",
    includePreview: true,
    includeWaiting: true,
    known: revision,
    knownDraft: wholeDraft ? undefined : (known?.draftRevision ?? revision),
    joinLater: opening || undefined,
  });
  if (typeof result === "string") return { content: await decodeCanvas(result), draft: null, owner: null, waiting: null, merges: false, joining: false };
  const content = result.unchanged ? null : await decodeCanvas(result.content!);
  const draft: SentDraft | null = result.steps ?? (result.preview ? { whole: result.preview } : null);
  // `owner` is the session drafting the preview; a server from before CBN-269 sends none.
  // `waiting` names a draft its agent left unfinished. Without a preview, the canvas has changed since.
  // `merges`: this server keeps a draft whose canvas changes under it (#175). An older one ends it.
  return { content, draft, owner: result.owner ?? null, waiting: result.waiting ?? null, merges: result.merges ?? false, joining: result.joining ?? false };
}

/** Keeps or discards the unfinished draft `waiting` names. */
export function settleCanvasDraft({ projectPath, folder, name }: CanvasLocation, waiting: string, keep: boolean) {
  return invoke<void>("settle_canvas_draft", { projectPath, folder, name, waiting, keep });
}

/** Stops an agent mid-draft. What it drafted waits for Keep or Discard, and its turn can't add to it. */
export function stopCanvasDraft({ projectPath, folder, name }: CanvasLocation) {
  return invoke<void>("stop_canvas_draft", { projectPath, folder, name });
}

function decodeCanvas(raw: string) {
  if (!raw.startsWith("gzip:")) return raw;
  return inflateCanvasGzip(raw.slice(5));
}

export async function saveCanvas(args: CanvasLocation, payload: CanvasSavePayload, plain: () => Promise<CanvasSavePayload>) {
  const shared = sharedCanvas(args.projectPath);
  if (shared) {
    const data = payload.gzip ? await plain() : payload;
    requireCanvasAccess(shared.user, shared.workspace);
    return request("canvasSave", { ...shared, ...data });
  }
  if (!payload.gzip) return invoke("save_canvas_document", { ...args, previous: payload.previous, content: payload.content });
  try {
    return await invoke("save_canvas_document_gzip", { ...args, previous: payload.previous, content: payload.content });
  } catch (error) {
    if (!String(error).includes("unknown command")) throw error;
    const fallback = await plain();
    return invoke("save_canvas_document", { ...args, previous: fallback.previous, content: fallback.content });
  }
}
