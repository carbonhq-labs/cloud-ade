import { translate, useTranslate } from "@/lib/i18n";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { CodeBlock, CodeBlockCopyButton, type CustomRenderer, type CustomRendererProps, type DiagramPlugin } from "streamdown";
import { Maximize2, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useTheme } from "@/hooks/useTheme";
import { cn } from "@/lib/utils";

/// Fenced blocks an assistant reply draws as what they describe: Mermaid as a
/// diagram, SVG as a picture, Markdown as its rendered page. Each keeps its
/// source a click away, and a fence still streaming is only ever its source.
///
/// `renderMarkdown` draws the Markdown preview; passed in rather than imported,
/// since `Markdown` is what holds these renderers.
export function richRenderers(renderMarkdown: (text: string) => ReactNode): CustomRenderer[] {
  const MarkdownFence = (props: CustomRendererProps) => <MarkdownFenceBlock {...props} render={renderMarkdown} />;
  return [
    { language: "mermaid", component: MermaidBlock },
    { language: "svg", component: SvgBlock },
    { language: ["markdown", "md"], component: MarkdownFence },
  ];
}

/// The fence as Streamdown would have drawn it, highlighted and with copy.
function Source({ code, language, isIncomplete = false }: { code: string; language: string; isIncomplete?: boolean }) {
  return (
    <CodeBlock code={code} language={language} isIncomplete={isIncomplete} lineNumbers={false}>
      <CodeBlockCopyButton code={code} />
    </CodeBlock>
  );
}

type View = { label: string; active: boolean; onSelect: () => void };

/// One rich block: a quiet label row with its view switch and actions, the body under it.
function Frame({ name, views, actions, children }: { name: string; views: View[]; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="my-3 flex flex-col gap-1.5" data-rich-block={name.toLowerCase()}>
      <div className="flex items-center gap-1 text-xs text-muted-foreground">
        <span className="mr-auto pl-0.5 font-medium">{name}</span>
        {views.map((view) => (
          <Button
            key={view.label}
            type="button"
            size="xs"
            variant="ghost"
            aria-pressed={view.active}
            className={cn("text-muted-foreground", view.active && "bg-muted text-foreground")}
            onClick={view.onSelect}
          >
            {view.label}
          </Button>
        ))}
        {actions}
      </div>
      {children}
    </div>
  );
}

function IconAction({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" size="icon-xs" variant="ghost" aria-label={label} onClick={onClick}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

let mermaidLoad: Promise<DiagramPlugin> | null = null;
/// Mermaid is a large bundle, fetched on the first diagram rather than with the app.
function loadMermaid(): Promise<DiagramPlugin> {
  mermaidLoad ??= import("@streamdown/mermaid").then(({ createMermaidPlugin }) =>
    createMermaidPlugin({
      config: {
        securityLevel: "strict",
        startOnLoad: false,
        suppressErrorRendering: true,
        maxTextSize: 50000,
        secure: ["securityLevel", "startOnLoad", "maxTextSize", "suppressErrorRendering", "secure"],
      },
    }),
  );
  mermaidLoad.catch(() => {
    mermaidLoad = null;
  });
  return mermaidLoad;
}

/// Drawn diagrams by theme and source, so a block remounted — the transcript
/// paging it back in, a streamed message committing — paints at once.
const drawn = new Map<string, string>();
const DRAWN_LIMIT = 48;
let queue: Promise<unknown> = Promise.resolve();
let renders = 0;

/// Mermaid's config is global, so renders run one at a time or a light and a
/// dark diagram could each be drawn in the other's theme.
export function drawMermaid(code: string, dark: boolean): Promise<string> {
  const key = `${dark ? "dark" : "light"}\n${code}`;
  const hit = drawn.get(key);
  if (hit !== undefined) return Promise.resolve(hit);
  const run = queue.then(async () => {
    const mermaid = (await loadMermaid()).getMermaid({ theme: dark ? "dark" : "default" });
    const { svg: markup } = await mermaid.render(`carbon-mermaid-${++renders}`, code);
    // Mermaid emits HTML labels with <br> and named entities. An SVG image requires XML.
    const template = document.createElement("template");
    template.innerHTML = markup;
    const diagram = template.content.querySelector("svg");
    if (!diagram) throw new Error(translate("Mermaid drew nothing"));
    const svg = new XMLSerializer().serializeToString(diagram).replaceAll("&nbsp;", "&#160;");
    drawn.set(key, svg);
    if (drawn.size > DRAWN_LIMIT) drawn.delete(drawn.keys().next().value!);
    return svg;
  });
  queue = run.catch(() => {});
  return run;
}

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

// Keep rendered SVG outside the app DOM, including Mermaid's IDs and styles.
function DiagramImage({ svg, full = false, onError }: { svg: string; full?: boolean; onError: () => void }) {
  const tr = useTranslate();
  const src = useMemo(() => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, [svg]);
  const width = Number(/\bviewBox="[^ ]+ [^ ]+ ([\d.]+) /.exec(svg)?.[1]);
  return <img src={src} alt={tr("Mermaid diagram")} width={Number.isFinite(width) ? Math.ceil(width) : undefined}
    className={full ? "max-w-none" : "max-w-full"} onError={onError} />;
}

function MermaidBlock({ code, language, isIncomplete }: CustomRendererProps) {
  const tr = useTranslate();
  const dark = useTheme().resolvedMode === "dark";
  const key = `${dark ? "dark" : "light"}\n${code}`;
  const [result, setResult] = useState<{ key: string; svg?: string; failed?: boolean }>(() => {
    const svg = drawn.get(key);
    return svg === undefined ? { key: "" } : { key, svg };
  });
  const [source, setSource] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState(2);
  useEffect(() => {
    if (isIncomplete || !code.trim()) return;
    let live = true;
    drawMermaid(code, dark).then(
      (svg) => live && setResult({ key, svg }),
      () => live && setResult({ key, failed: true }),
    );
    return () => {
      live = false;
    };
  }, [code, dark, isIncomplete, key]);

  // Never an error while the fence is open: half a diagram is invalid Mermaid.
  if (isIncomplete) return <Source code={code} language={language} isIncomplete />;
  const current = result.key === key ? result : undefined;
  if (current?.failed) {
    return (
      <div className="my-3 flex flex-col gap-1.5" data-rich-block="mermaid">
        <p className="pl-0.5 text-xs text-muted-foreground" role="status">{tr("This diagram could not be drawn. Its source is below.")}</p>
        <Source code={code} language={language} />
      </div>
    );
  }
  const svg = current?.svg;
  return (
    <Frame
      name="Diagram"
      views={[
        { label: tr("Diagram"), active: !source, onSelect: () => setSource(false) },
        { label: tr("Source"), active: source, onSelect: () => setSource(true) },
      ]}
      actions={
        svg && !source ? (
          <IconAction label={tr("Expand diagram")} onClick={() => setExpanded(true)}>
            <Maximize2 />
          </IconAction>
        ) : null
      }
    >
      {source || svg === undefined ? (
        <Source code={code} language={language} />
      ) : (
        <div className="flex justify-center overflow-x-auto rounded-lg border border-border/60 bg-background p-3" data-mermaid-diagram="">
          <DiagramImage svg={svg} onError={() => setResult({ key, failed: true })} />
        </div>
      )}
      {svg !== undefined && (
        <Dialog open={expanded} onOpenChange={setExpanded}>
          <DialogContent className="flex max-h-[90vh] w-[90vw] max-w-[90vw] flex-col sm:max-w-[90vw]">
            <DialogHeader>
              <DialogTitle>{tr("Diagram")}</DialogTitle>
              <DialogDescription className="sr-only">{tr("The diagram at a size you choose.")}</DialogDescription>
            </DialogHeader>
            <div className="flex items-center gap-1 text-xs text-muted-foreground">
              <IconAction label={tr("Zoom out")} onClick={() => setZoom((z) => Math.max(0, z - 1))}>
                <ZoomOut />
              </IconAction>
              <Button type="button" size="xs" variant="ghost" className="w-12 tabular-nums" onClick={() => setZoom(2)}>
                {Math.round(ZOOMS[zoom] * 100)}%
              </Button>
              <IconAction label={tr("Zoom in")} onClick={() => setZoom((z) => Math.min(ZOOMS.length - 1, z + 1))}>
                <ZoomIn />
              </IconAction>
            </div>
            <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border/60 bg-background p-4">
              <div className="mx-auto w-fit" style={{ zoom: ZOOMS[zoom] }} data-mermaid-zoom={ZOOMS[zoom]}>
                <DiagramImage svg={svg} full onError={() => setResult({ key, failed: true })} />
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </Frame>
  );
}

/// Past this the picture is left to the source: a data URL that size is the
/// agent pasting an asset, not drawing one.
const SVG_PREVIEW_LIMIT = 512 * 1024;

/// An `<img>` and never inline markup: an image document runs no script and
/// fetches nothing, which no sanitizer pass over the markup can promise.
export function svgImageSrc(code: string): string | null {
  if (code.length > SVG_PREVIEW_LIMIT || !/<svg[\s>]/i.test(code)) return null;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(code.trim())}`;
}

function SvgBlock({ code, language, isIncomplete }: CustomRendererProps) {
  const tr = useTranslate();
  const [source, setSource] = useState(false);
  const [broken, setBroken] = useState<string | null>(null);
  const src = isIncomplete ? null : svgImageSrc(code);
  if (!src || broken === src) return <Source code={code} language={language} isIncomplete={isIncomplete} />;
  return (
    <Frame
      name="SVG"
      views={[
        { label: tr("Image"), active: !source, onSelect: () => setSource(false) },
        { label: tr("Source"), active: source, onSelect: () => setSource(true) },
      ]}
    >
      {source ? (
        <Source code={code} language={language} />
      ) : (
        <div className="flex justify-center rounded-lg border border-border/60 bg-background p-3">
          <img src={src} alt={tr("SVG preview")} className="max-h-96 max-w-full object-contain" onError={() => setBroken(src)} />
        </div>
      )}
    </Frame>
  );
}

function MarkdownFenceBlock({ code, language, isIncomplete, render }: CustomRendererProps & { render: (text: string) => ReactNode }) {
  const tr = useTranslate();
  // Source first: a Markdown fence is usually an example meant to be copied.
  const [preview, setPreview] = useState(false);
  if (isIncomplete || !code.trim()) return <Source code={code} language={language} isIncomplete={isIncomplete} />;
  return (
    <Frame
      name="Markdown"
      views={[
        { label: tr("Source"), active: !preview, onSelect: () => setPreview(false) },
        { label: tr("Preview"), active: preview, onSelect: () => setPreview(true) },
      ]}
    >
      {preview ? (
        <div className="rounded-lg border border-border/60 px-4 py-3" data-markdown-preview="">
          {render(code)}
        </div>
      ) : (
        <Source code={code} language={language} />
      )}
    </Frame>
  );
}
