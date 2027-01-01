import { useTranslate } from "@/lib/i18n";
import { useState } from "react";
import type { AnimateOptions } from "streamdown";
import { artifactRenderers } from "./ChatArtifact";
import { referenceComponents } from "../workspace/References";
import { threadPlugins } from "../workspace/threadReferences";
import { Markdown } from "@/components/chat/Markdown";
import MessageActions from "@/components/chat/MessageActions";
import { useAtomMessageReactions } from "@/components/chat/AtomMessageReactions";
import { useChatSession } from "@/hooks/useChatSession";
import { splitIssueProposal } from "@/lib/issueDraft";

const wordFade: AnimateOptions = {
  animation: "carbonWord", duration: 150, easing: "ease-out", sep: "word", stagger: 0,
};

/// Full-width and unbubbled — assistant output is the page's main content, and
/// wrapping code blocks or tables in a bubble only costs horizontal room.
export default function AssistantMessage({
  text,
  ts,
  streaming = false,
  reactionMessageId,
}: {
  text: string;
  ts?: string;
  streaming?: boolean;
  reactionMessageId?: string;
}) {
  const tr = useTranslate();
  const [initialLength] = useState(text.length);
  const { issueDrafting } = useChatSession();
  const reactions = useAtomMessageReactions(streaming ? undefined : reactionMessageId, "start");
  const content = issueDrafting ? splitIssueProposal(text, streaming).text : text;
  if (!content.trim()) return streaming && issueDrafting && text.includes("```carbon-issue")
    ? <p role="status" className="text-ui text-muted-foreground">{tr("Preparing issue review…")}</p> : null;
  return (
    <div className="assistant-message group/message flex min-w-0 flex-col gap-1.5">
      <Markdown
        className={streaming && text.length <= initialLength ? "assistant-prose stream-start" : "assistant-prose"}
        streaming={streaming}
        animated={streaming && wordFade}
        components={referenceComponents}
        rehypePlugins={threadPlugins}
        renderers={artifactRenderers}
        linkFilePaths
        rich
      >
        {content}
      </Markdown>
      {!streaming && content.trim() && (
        <MessageActions text={content} ts={ts} thread={ts !== undefined} copyLabel="Copy response" tooltipAlign="start" reactionPicker={reactions?.picker} />
      )}
      {reactions?.row}
    </div>
  );
}
