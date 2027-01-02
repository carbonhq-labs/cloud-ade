import { useTranslate } from "@/lib/i18n";
import { useEffect, useState } from "react";
import type { CustomRenderer, CustomRendererProps } from "streamdown";
import { useChatSession } from "@/hooks/useChatSession";
import { useFeatureFlags } from "@/hooks/useFeatureFlags";
import { saveArtifactPage, type ChatArtifact } from "@/lib/chatArtifact";
import { invoke } from "@/lib/transport";
import { Button } from "../ui/button";
import HtmlArtifact from "./HtmlArtifact";

export function PublishedArtifact({ id, sessionId }: { id: string; sessionId: string }) {
  const tr = useTranslate();
  const [artifact, setArtifact] = useState<ChatArtifact>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { pagesEnabled } = useFeatureFlags();
  useEffect(() => {
    let current = true;
    invoke<ChatArtifact>("read_chat_artifact", { sessionId, id }).then(
      result => { if (current) setArtifact(result); },
      () => { if (current) setFailed(true); },
    );
    return () => { current = false; };
  }, [sessionId, id, attempt]);
  if (failed) return (
    <div role="alert" className="flex items-center gap-2 text-ui text-muted-foreground">
      {tr("Preview unavailable")}
      <Button size="sm" variant="outline" onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>{tr("Try again")}</Button>
    </div>
  );
  if (!artifact) return <p role="status" className="text-ui text-muted-foreground">{tr("Loading preview…")}</p>;
  return <HtmlArtifact {...artifact} onSave={pagesEnabled ? () => saveArtifactPage(sessionId, artifact) : undefined} />;
}

function ArtifactFence({ code, isIncomplete }: CustomRendererProps) {
  const tr = useTranslate();
  const { sessionId } = useChatSession();
  const id = code.trim();
  if (isIncomplete) return <p role="status" className="text-ui text-muted-foreground">{tr("Preparing preview…")}</p>;
  if (!sessionId || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) {
    return <pre className="overflow-auto"><code>{code}</code></pre>;
  }
  return <PublishedArtifact key={sessionId + id} sessionId={sessionId} id={id} />;
}

export const artifactRenderers: CustomRenderer[] = [{ language: "carbon-artifact", component: ArtifactFence }];
