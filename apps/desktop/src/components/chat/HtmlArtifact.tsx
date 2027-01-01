import { useTranslate } from "@/lib/i18n";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BookmarkPlus, Check, CodeXml, Copy, Download, Eye, LoaderCircle, Maximize2, RotateCcw, ShieldAlert, TriangleAlert } from "lucide-react";
import { saveHtmlArtifact } from "@/lib/chatArtifact";
import { cn } from "@/lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import {
  ARTIFACT_SANDBOX, DEFAULT_ARTIFACT_HEIGHT, MAX_ARTIFACT_CHARS, artifactDocument, artifactShell, clampHeight,
  isArtifactMessage,
} from "./htmlArtifactDocument";
import { useArtifactTheme, type ArtifactTheme } from "./htmlArtifactTheme";

type Status = { tone: "error"; text: string } | null;
type SaveState = { state: "idle" | "busy" | "done" } | { state: "failed"; error: string };

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200) || "Unknown error";

/**
 * A self-contained HTML visual the agent wrote, run in an opaque-origin frame under a strict
 * content security policy. Its markup only ever reaches the frame's `srcdoc`, never the app's DOM.
 */
export default function HtmlArtifact({ html, title, onSave }: {
  html: string; title: string; onSave?: () => Promise<void>;
}) {
  const tr = useTranslate();
  const label = title.trim() || tr("Interactive visual");
  const theme = useArtifactTheme();
  // The frame takes later themes by message; rebuilding `srcdoc` would restart the visual.
  const [firstTheme] = useState(theme);
  const srcdoc = useMemo(() => artifactShell(artifactDocument(html, firstTheme), firstTheme.scheme, label), [html, firstTheme, label]);
  const runnable = html.trim() !== "" && html.length <= MAX_ARTIFACT_CHARS;

  const [source, setSource] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [run, setRun] = useState(0);
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  const [exporting, setExporting] = useState(false);
  const [save, setSave] = useState<SaveState>({ state: "idle" });
  const [status, setStatus] = useState<Status>(null);
  const alive = useRef(true);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(copyTimer.current);
    };
  }, []);

  async function copy() {
    clearTimeout(copyTimer.current);
    try {
      await navigator.clipboard.writeText(html);
      if (alive.current) setCopied("done");
    } catch {
      if (alive.current) setCopied("failed");
    }
    copyTimer.current = setTimeout(() => alive.current && setCopied("idle"), 1600);
  }

  async function exportHtml() {
    if (exporting) return;
    setExporting(true);
    setStatus(null);
    try {
      await saveHtmlArtifact(label, artifactShell(artifactDocument(html, theme), theme.scheme, label, true));
    } catch (error) {
      if (alive.current) setStatus({ tone: "error", text: `Couldn't export: ${errorText(error)}` });
    } finally {
      if (alive.current) setExporting(false);
    }
  }

  async function saveToSpaces() {
    if (!onSave || save.state === "busy" || save.state === "done") return;
    setSave({ state: "busy" });
    try {
      await onSave();
      if (alive.current) setSave({ state: "done" });
    } catch (error) {
      if (alive.current) setSave({ state: "failed", error: errorText(error) });
    }
  }

  const saveLabel = save.state === "busy" ? "Saving to Spaces…" : save.state === "done" ? "Saved to Spaces" : "Save to Spaces";
  let body: ReactNode;
  if (!html.trim()) {
    body = <p className="p-4 text-ui text-muted-foreground">{tr("This visual is empty.")}</p>;
  } else if (!runnable) {
    body = <p className="p-4 text-ui text-muted-foreground">
      {tr("This visual is too large to run here. Export it, or view its source.")}
    </p>;
  } else {
    body = <ArtifactFrame key={`${run}:${srcdoc}`} srcdoc={srcdoc} theme={theme} label={label} onRerun={() => setRun(n => n + 1)}/>;
  }

  return (
    <figure aria-label={label} className="my-2 overflow-hidden rounded-xl border bg-card shadow-(--shadow-card)">
      <figcaption className="flex h-9 items-center gap-0.5 border-b pr-1.5 pl-3">
        <span className="min-w-0 flex-1 truncate text-ui font-medium">{label}</span>
        <Action label={source ? tr("Show visual") : tr("Show source")} onClick={() => setSource(s => !s)}>
          {source ? <Eye/> : <CodeXml/>}
        </Action>
        <Action label={copied === "done" ? tr("Copied") : copied === "failed" ? tr("Couldn't copy") : tr("Copy source")} onClick={() => void copy()}>
          {copied === "done" ? <Check/> : <Copy/>}
        </Action>
        {runnable && <Action label={tr("Expand")} onClick={() => setExpanded(true)}><Maximize2/></Action>}
        <Action label={exporting ? tr("Exporting…") : tr("Export HTML")} busy={exporting} onClick={() => void exportHtml()}>
          {exporting ? <LoaderCircle className="animate-spin"/> : <Download/>}
        </Action>
        {onSave && (
          <Action label={save.state === "failed" ? tr("Couldn't save: {{0}}", save.error) : saveLabel} busy={save.state === "busy"}
            inert={save.state === "done"} onClick={() => void saveToSpaces()}>
            {save.state === "busy" ? <LoaderCircle className="animate-spin"/> : save.state === "done" ? <Check/> : <BookmarkPlus/>}
          </Action>
        )}
      </figcaption>
      <div hidden={source}>{body}</div>
      {source && <pre tabIndex={0} aria-label={tr("Source of {{0}}", label)}
        className="max-h-120 overflow-auto p-3 font-mono text-xs leading-relaxed whitespace-pre text-foreground">{html}</pre>}
      <div role="status" aria-live="polite" className="empty:hidden">
        {save.state === "done" && <StatusLine tone="info">{tr("Saved to Spaces")}</StatusLine>}
        {save.state === "failed" && <StatusLine tone="error">{tr("Couldn't save to Spaces:")} {save.error}</StatusLine>}
        {status && <StatusLine tone={status.tone}>{status.text}</StatusLine>}
      </div>
      {runnable && (
        <Dialog open={expanded} onOpenChange={setExpanded}>
          <DialogContent className="flex h-[85vh] w-[min(1200px,94vw)] max-w-none flex-col gap-3">
            <DialogHeader className="pr-8">
              <DialogTitle className="truncate">{label}</DialogTitle>
              <DialogDescription className="sr-only">{tr("An interactive visual running in a sandbox.")}</DialogDescription>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-hidden rounded-lg border bg-card">
              <ArtifactFrame key={`${run}:${srcdoc}`} srcdoc={srcdoc} theme={theme} label={label} fill
                onEscape={() => setExpanded(false)} onRerun={() => setRun(n => n + 1)}/>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </figure>
  );
}

/** One running copy of the visual. Mounted fresh for each document and each "Run again". */
function ArtifactFrame({ srcdoc, theme, label, fill, onEscape, onRerun }: {
  srcdoc: string; theme: ArtifactTheme; label: string; fill?: boolean; onEscape?: () => void; onRerun: () => void;
}) {
  const tr = useTranslate();
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(DEFAULT_ARTIFACT_HEIGHT);
  const [left, setLeft] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [link, setLink] = useState(false);
  const loads = useRef(0);
  const latest = useRef({ theme, onEscape });

  useEffect(() => {
    latest.current.onEscape = onEscape;
  });
  useEffect(() => {
    latest.current.theme = theme;
    frame.current?.contentWindow?.postMessage({ carbonArtifact: true, type: "theme", theme }, "*");
  }, [theme]);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const win = frame.current?.contentWindow;
      if (!win || event.source !== win || !isArtifactMessage(event.data)) return;
      const message = event.data;
      switch (message.type) {
        case "ready":
          win.postMessage({ carbonArtifact: true, type: "theme", theme: latest.current.theme }, "*");
          break;
        case "size":
          setHeight(clampHeight(message.height));
          break;
        case "error":
          setError(message.message.slice(0, 300));
          break;
        case "blocked":
          setBlocked(true);
          break;
        case "link":
          setLink(true);
          break;
        case "escape":
          latest.current.onEscape?.();
          break;
        case "leaving":
          setLeft(true);
          break;
      }
    };
    addEventListener("message", receive);
    return () => removeEventListener("message", receive);
  }, []);

  if (left) {
    return (
      <div role="alert" className={cn("flex flex-col items-center justify-center gap-2 p-6 text-center text-ui text-muted-foreground", fill && "h-full")}>
        <ShieldAlert className="size-5"/>
        <p>{tr("This visual tried to open another page, so Carbon stopped it.")}</p>
        <Button type="button" size="sm" variant="outline" onClick={onRerun}><RotateCcw/>{tr("Run again")}</Button>
      </div>
    );
  }
  return (
    <div className={cn(fill && "flex h-full flex-col")}>
      <iframe
        ref={frame}
        title={label}
        srcDoc={srcdoc}
        // No allow-same-origin: shell and visual keep opaque origins, so they reach neither the app's
        // storage nor Tauri's IPC, which refuses a post without the invoke key neither can read.
        sandbox={ARTIFACT_SANDBOX}
        referrerPolicy="no-referrer"
        // The shell never navigates; a second load means something made it.
        onLoad={() => {
          loads.current += 1;
          if (loads.current > 1) setLeft(true);
        }}
        className={cn("block w-full border-0 bg-transparent", fill && "min-h-0 flex-1")}
        style={fill ? undefined : { height }}
      />
      {(error !== null || blocked || link) && (
        <div role="status" aria-live="polite" className="border-t">
          {error !== null && <StatusLine tone="error">{error ? tr("The visual hit an error: {{0}}", error) : tr("The visual hit a script error.")}</StatusLine>}
          {blocked && <StatusLine tone="info">{tr("Carbon blocked an external request.")}</StatusLine>}
          {link && <StatusLine tone="info">{tr("Links don't open from inside a visual.")}</StatusLine>}
        </div>
      )}
    </div>
  );
}

function StatusLine({ tone, children }: { tone: "info" | "error"; children: ReactNode }) {
  return (
    <p className={cn("flex items-start gap-1.5 px-3 py-1.5 text-xs", tone === "error" ? "text-destructive" : "text-muted-foreground")}>
      {tone === "error" && <TriangleAlert className="mt-px size-3.5 shrink-0"/>}
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

/** An icon button with its name in a real tooltip. Busy or settled, it stays focusable and says why. */
function Action({ label, busy, inert, onClick, children }: {
  label: string; busy?: boolean; inert?: boolean; onClick: () => void; children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-xs" aria-label={label}
          aria-busy={busy || undefined} aria-disabled={busy || inert || undefined}
          className="text-muted-foreground aria-disabled:cursor-default"
          onClick={() => {
            if (!busy && !inert) onClick();
          }}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
