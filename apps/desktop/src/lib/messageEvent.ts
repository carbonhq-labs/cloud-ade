import { parseSlashCommand } from "@/lib/slash";

/// Commands that ship with a harness. Only these are named on `message_sent`;
/// a user's or a plugin's own command is reported as `other`, since its name
/// is the reader's.
const BUILT_IN_COMMANDS = new Set([
  "add-dir", "agents", "clear", "compact", "config", "context", "cost", "diff", "doctor", "export", "help",
  "hooks", "init", "mcp", "memory", "model", "new", "permissions", "plan", "pr-comments", "resume", "review",
  "rewind", "security-review", "status", "todos", "usage",
]);

export type Delivery = "new" | "turn" | "steer" | "queue";

/// `message_sent`'s properties: counts, flags and fixed names, never the text.
export function messageProperties(message: string, attachments: { isImage: boolean }[], delivery: Delivery, harness: string) {
  const slash = parseSlashCommand(message);
  const images = attachments.filter((a) => a.isImage).length;
  return {
    harness,
    delivery,
    images,
    files: attachments.length - images,
    slash: !!slash,
    slash_command: slash ? (BUILT_IN_COMMANDS.has(slash.name) ? slash.name : "other") : undefined,
    mentions: message.match(/(?:^|\s)@\S/g)?.length ?? 0,
    length: lengthBucket(message.length),
  };
}

function lengthBucket(n: number): string {
  if (n < 100) return "lt_100";
  if (n < 1000) return "lt_1k";
  if (n < 10000) return "lt_10k";
  return "gte_10k";
}
