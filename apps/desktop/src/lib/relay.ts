import { oncePer } from "@/lib/oncePer";
import type { AgentEvent, MessageSender } from "@/types/events";

/// The line `attribute` in `orchestration.rs` puts in front of a relayed
/// prompt, rebuilt verbatim from the sender the event already names.
///
/// Rebuilt, never parsed. A regex over the text would have to guess where the
/// line ends, and a title holding a bracket or a reworded prefix would break it
/// *silently* — taking part of what was actually said with it. Building the
/// exact string from the same `MessageSender` the backend built it from can
/// only fail the safe way: no match, nothing stripped, the line stays drawn.
export function senderPrefix(from: MessageSender, wording = ""): string {
  const where = from.machine ? ` on ${from.machine}${wording}` : "";
  return `[message from the Carbon session "${from.title}" (${from.sessionId})${where}]\n\n`;
}

/// What a remote sender's line said before #760, when trust ran one way.
/// Still in transcripts, so still taken off.
const ONE_WAY = ", which this machine cannot message back";

/// The relayed text as the reader wants it — the sender's line taken off.
///
/// The prefix is for the receiving *agent*, which has no channel but the prompt
/// text. The reader has the `from` field drawn above the bubble instead, so the
/// same fact spelled out again in the first line is noise on their side.
export function stripSenderPrefix(text: string, from: MessageSender | null | undefined): string {
  if (!from) return text;

  for (const prefix of [senderPrefix(from), senderPrefix(from, ONE_WAY)]) {
    if (text.startsWith(prefix)) return text.slice(prefix.length);
  }
  return text;
}

// A remote completion carries the child's actual title instead of "Task <id>".
// Check the envelope from tasks.rs against the sender before folding any reply.
export const crewResult = oncePer((event: AgentEvent) => {
  const p = event.payload;
  if (p.type !== "user_message" || !p.from) return null;
  const body = stripSenderPrefix(p.text, p.from);
  const header = /^Delegated task ([\w-]+) completed\. This is an immutable result; later child work has a separate identity\.\n/.exec(body);
  if (!header || (!p.from.machine && p.from.title !== `Task ${header[1]}`)) return null;
  try {
    const result = JSON.parse(body.slice(header[0].length));
    if (result?.sourceSessionId !== p.from.sessionId || typeof result.text !== "string" ||
        typeof result.outcome !== "string") return null;
    const succeeded = result.outcome === "succeeded";
    const text = succeeded ? result.text : `Task ${result.outcome}. ${result.text}`;
    return { succeeded, prompt: { ...event, payload: { ...p, text } } };
  } catch {
    return null;
  }
});
