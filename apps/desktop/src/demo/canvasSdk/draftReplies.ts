/// The draft half of `read_canvas_document` as the server answers it (canvas_steps.rs): a reader
/// that names a version it holds is sent what changed since, and any other the whole draft.

export type TextChange = [at: number, removed: number, inserted: string];

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).length;

export async function revisionOf(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** What differs between two texts, line by line where both have as many, in bytes as the server counts. */
export function textChanges(before: string, after: string): TextChange[] {
  if (before === after) return [];
  const [old, next] = [before.split("\n"), after.split("\n")];
  if (old.length !== next.length) return [changeOf(before, after, 0)];
  const out: TextChange[] = [];
  let at = 0;
  for (const [i, line] of old.entries()) {
    if (line !== next[i]) out.push(changeOf(line, next[i], at));
    at += bytes(line) + 1;
  }
  return out;
}

function changeOf(old: string, next: string, offset: number): TextChange {
  let start = 0;
  while (start < old.length && old[start] === next[start]) start++;
  let end = 0;
  while (end < Math.min(old.length, next.length) - start && old[old.length - 1 - end] === next[next.length - 1 - end]) end++;
  // Half a surrogate pair has no bytes of its own.
  if (/[\uDC00-\uDFFF]/.test(old[start] ?? next[start] ?? "") && start) start--;
  if (/[\uD800-\uDBFF]/.test(old[old.length - 1 - end] ?? next[next.length - 1 - end] ?? "") && end) end--;
  return [offset + bytes(old.slice(0, start)), bytes(old.slice(start, old.length - end)), next.slice(start, next.length - end)];
}

/** Every version a draft has had, so a reader holding any of them can be sent the rest. */
export class DraftReplies {
  private steps: { from: string; to: string; changes: TextChange[] }[] = [];
  private last = "";
  /** `whole` plays a server that has forgotten its steps, as one that restarted has. */
  constructor(private wire: (text: string) => Promise<string> = async (text) => text) {}
  forget() {
    this.steps = [];
    this.last = "";
  }
  async reply(saved: string, draft: string, args: Record<string, unknown>) {
    const to = await revisionOf(draft);
    const before = this.last || saved;
    if (before !== draft) this.steps.push({ from: await revisionOf(before), to, changes: textChanges(before, draft) });
    this.last = draft;
    const held = args.knownDraft as string | undefined;
    if (!held) return { preview: await this.wire(draft) };
    const send = async (patches: TextChange[][]) => ({ steps: { from: held, to, patches: await this.wire(JSON.stringify(patches)) } });
    if (held === to) return send([]);
    const at = this.steps.map((step) => step.from).lastIndexOf(held);
    if (at >= 0) return send(this.steps.slice(at).map((step) => step.changes));
    if (held === (await revisionOf(saved))) return send([textChanges(saved, draft)]);
    return { preview: await this.wire(draft) };
  }
}
