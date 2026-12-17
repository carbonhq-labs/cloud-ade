type Role = "user" | "assistant";
type Message = { role: Role; text: string };
type RecordValue = Record<string, unknown>;
export const maxTranscriptBytes = 16 * 1024 * 1024;
const maxLines = 50_000;
const maxMessages = 500;
const maxPageBytes = 240 * 1024;

const record = (value: unknown): value is RecordValue => !!value && typeof value === "object" && !Array.isArray(value);
const role = (value: unknown): value is Role => value === "user" || value === "assistant";

const sensitive = /-----BEGIN [^\n]{0,80}PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|[sr]k[-_]|AKIA|ASIA|xox[baprs]-|AIza)[\w-]{8,}|\b(?:Bearer|Basic)\s+\S+|(?:api[_ -]?key|password|passphrase|token|secret|authorization|cookie)["']?(?:\s*(?:[:=]|\bis\b)\s*\S+|\s+[\w-]{12,})|\beyJ[\w-]+\.[\w-]+\.[\w-]+|:\/\/[^\s/:]+:[^\s/]+@/i;
const metadata = /^\s*(?:# AGENTS\.md instructions for |<(?:environment_context|system-reminder|local-command|command-name|permissions instructions|user_instructions|turn_aborted|subagent_notification)\b)/i;

function textBlocks(content: unknown, type: string) {
  if (!Array.isArray(content)) return "";
  return content.filter(record).flatMap(part => part.type === type && typeof part.text === "string" ? [part.text] : []).join("\n");
}

function message(row: RecordValue): Message | undefined {
  if (role(row.type) && !row.isMeta && !row.isSidechain && !row.isCompactSummary && !row.toolUseResult &&
    record(row.message) && row.message.role === row.type) {
    const content = row.message.content;
    return { role: row.type, text: typeof content === "string" ? content : textBlocks(content, "text") };
  }
  const p = row.payload;
  if (!record(p)) return;
  if (row.type === "event_msg" && typeof p.message === "string") {
    if (p.type === "user_message") return { role: "user", text: p.message };
    if (p.type === "agent_message") return { role: "assistant", text: p.message };
  }
  if (row.type === "response_item" && p.type === "message" && role(p.role)) {
    return { role: p.role, text: textBlocks(p.content, p.role === "user" ? "input_text" : "output_text") };
  }
}

export function messageMarkdown({ role, text }: Message) {
  // A transcript can contain Markdown, including its own closing fences.
  const literal = text.replace(/`(?=``)/g, "`\u200b");
  return "## " + (role === "user" ? "You" : "Assistant") + "\n\n```text\n" + literal + "\n```\n\n";
}

export function parseTranscript(source: string) {
  if (source.length > maxTranscriptBytes) throw new Error("Choose a transcript up to 16 MB.");
  const lines = source.split("\n", maxLines + 1);
  if (lines.length > maxLines) throw new Error("Choose a transcript with at most 50,000 lines.");
  const messages: (Message & { fallback: boolean })[] = [];
  const events = new Set<Role>();
  let provider = "";
  let omitted = 0;
  let bytes = 0;
  const encoder = new TextEncoder();
  for (const line of lines) {
    if (!line.trim()) continue;
    let row: unknown;
    try { row = JSON.parse(line); } catch { omitted++; continue; }
    if (!record(row)) continue;
    const entry = message(row);
    if (!entry || !entry.text.trim()) continue;
    const format = role(row.type) ? "Claude Code" : "Codex";
    if (provider && provider !== format) throw new Error("Choose one agent’s transcript at a time.");
    provider = format;
    if (entry.text.length > maxPageBytes) throw new Error("Choose a shorter transcript.");
    if (sensitive.test(entry.text) || metadata.test(entry.text) || /[\p{Cc}]/u.test(entry.text.replace(/[\t\n\r]/g, ""))) {
      omitted++;
      continue;
    }
    // Codex can record both representations of the same exchange.
    if (row.type === "event_msg") events.add(entry.role);
    if (messages.length >= 2 * maxMessages) throw new Error("Choose a shorter transcript.");
    messages.push({ ...entry, fallback: row.type === "response_item" });
  }
  const visible = messages.filter(item => !item.fallback || !events.has(item.role)).map(({ role, text }) => ({ role, text }));
  if (visible.length > maxMessages) throw new Error("Choose a shorter transcript.");
  if (!visible.length) throw new Error("No readable conversation found. Choose a Claude Code or Codex session in JSONL format.");
  for (const item of visible) bytes += encoder.encode(messageMarkdown(item)).length;
  if (bytes > maxPageBytes) throw new Error("Choose a shorter transcript to fit one Carbon page.");
  return { provider, messages: visible, omitted };
}
