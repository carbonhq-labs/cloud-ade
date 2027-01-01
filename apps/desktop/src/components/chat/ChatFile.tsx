import { useTranslate } from "@/lib/i18n";
import { useState, type ReactNode } from "react";
import { Download, FileText, FolderArchive, LoaderCircle } from "lucide-react";
import { pushNotice } from "@/hooks/useNotices";
import { basename } from "@/lib/format";
import { saveCloudArtifact } from "@/lib/saveCloudArtifact";
import { displayPath, invoke } from "@/lib/transport";
import { SHOW_IN_FILES } from "@/lib/platform";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type { WorkspaceNotice } from "../workspace/noticeSymbols";
import { Button } from "../ui/button";

/// A file the agent linked, with a download button: a compact chip inside a
/// sentence, a full card when the link is its paragraph's only content.
export default function ChatFile({ path, sessionId, alone, children }: {
  path: string; sessionId: string; alone: boolean; children: ReactNode;
}) {
  const tr = useTranslate();
  const [saving, setSaving] = useState(false);
  const name = basename(path);
  const Icon = /\.zip$/i.test(name) ? FolderArchive : FileText;
  async function download() {
    if (saving) return;
    setSaving(true);
    const notice: WorkspaceNotice = { sessionId: crypto.randomUUID(), kind: "completed", symbol: "download",
      label: tr("Download started"), subject: name, action: "Dismiss", onTake: () => {} };
    try {
      const content = await invoke<string>("read_chat_file", { sessionId, path: displayPath(path) });
      const dest = await saveCloudArtifact(name, content);
      if (dest === null) return;
      if (dest) {
        notice.label = "Downloaded";
        notice.subject = basename(dest);
        notice.detail = dest;
        notice.action = SHOW_IN_FILES;
        notice.onTake = () => void revealItemInDir(dest);
      }
    } catch (error) {
      notice.symbol = "warning";
      notice.label = "Download unavailable";
      notice.detail = String(error);
    } finally {
      setSaving(false);
    }
    pushNotice(notice);
  }
  const button = <Button type="button" size="icon-xs" variant="ghost" disabled={saving} aria-label={tr("Download {{0}}", name)}
    onClick={download} className={alone ? undefined : "size-5 rounded-sm"}>
    {saving ? <LoaderCircle className="animate-spin"/> : <Download/>}
  </Button>;
  if (!alone) {
    return <span className="inline-flex max-w-full items-center gap-1 rounded-md border bg-card py-px pr-px pl-1.5 align-bottom leading-snug">
      <Icon size={13} className="shrink-0 text-muted-foreground"/>
      <span className="min-w-0 truncate">{children}</span>
      {button}
    </span>;
  }
  return <span className="my-1 inline-flex max-w-full items-center gap-2 rounded-xl border bg-card p-1.5 align-middle shadow-sm">
    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted"><Icon size={16}/></span>
    <span className="min-w-0 truncate">{children}</span>
    {button}
  </span>;
}
