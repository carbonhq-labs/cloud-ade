import { hiddenFile, useHiddenFiles, useDiffColors, useDiffMarkdown, useDiffView } from "@/lib/viewPreferences";
import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { getFiletypeFromFileName, parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, ChevronDown, ChevronRight, Copy, Ellipsis, ExternalLink, Eye, FileText, SquareCode } from "lucide-react";
import { useCodeThemeWithMode } from "@/hooks/useCodeTheme";
import { useHighlighter } from "@/hooks/useHighlighter";
import { invoke } from "@/lib/transport";
import { basename } from "@/lib/format";
import { Markdown } from "../chat/Markdown";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem as Item, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { DisplayTools, Reviewed, Tool, toggle } from "./PullDisplayTools";
import { changeDisplay, type Display } from "./pullDisplayState";
import type { PullProps, PullInfo } from "./PullControls";
import { ButtonBase } from "@/components/ui/button";
import { useReviewGuide } from "./PullDetails";

type File = { path: string; added: number; removed: number; raw: string; diff?: FileDiffMetadata };
type Chapter = { title: string; summary: string; files: File[] };
const pad = (n: number) => String(n).padStart(2, "0");

/// Orders the diff by the review's chapters, keeping files the guide missed in a last chapter of their own.
export function guideChapters(guide: { chapters: { title: string; summary: string; files: string[] }[] }, files: File[]): Chapter[] {
  const byPath = new Map(files.map(file => [file.path, file]));
  const placed = new Set<string>();
  const chapters = guide.chapters.map(c => ({ title: c.title, summary: c.summary, files: c.files.flatMap(path => {
    const file = byPath.get(path);
    if (!file || placed.has(path)) return [];
    placed.add(path);
    return [file];
  }) })).filter(c => c.files.length);
  const rest = files.filter(file => !placed.has(file.path));
  return rest.length ? [...chapters, { title: chapters.length ? "Other changes" : "Changes", summary: "", files: rest }] : chapters;
}

export function parseFiles(patch: string): File[] {
  return patch.split(/^(?=diff --git )/m).filter(raw => raw.trim()).map(raw => {
    let diff: FileDiffMetadata | undefined;
    try {
      diff = parsePatchFiles(raw, undefined, true)[0]?.files[0];
    } catch {
      // Unrecognized patches must remain readable and copyable.
    }
    return {
      raw, diff, path: diff?.name || raw.split("\n", 1)[0].split(" b/").at(-1) || "Patch",
      added: diff?.hunks.reduce((n, h) => n + h.additionLines, 0) ?? 0,
      removed: diff?.hunks.reduce((n, h) => n + h.deletionLines, 0) ?? 0,
    };
  });
}

function Patch({ file, display }: { file: File; display: Display }) {
  const { pair, resolvedMode } = useCodeThemeWithMode();
  const ready = useHighlighter(getFiletypeFromFileName(basename(file.path)), pair);
  const options = useMemo(() => ({
    theme: pair, themeType: resolvedMode, disableFileHeader: true,
    diffStyle: display.split ? "split" as const : "unified" as const,
    overflow: display.wrap ? "wrap" as const : "scroll" as const,
  }), [pair, resolvedMode, display.split, display.wrap]);
  if (!ready || !file.diff?.hunks.length) return <pre className="scrollbar-overlay overflow-auto p-3 text-code">{file.raw}</pre>;
  return <FileDiff fileDiff={file.diff} options={options} className="overflow-hidden text-code"/>;
}

function Lines({ file }: { file: File }) {
  const start = file.raw.indexOf("\n@@");
  if (start === -1) return null;
  const changes = file.raw.slice(start).split("\n").filter(line => /^[+-]/.test(line));
  if (!changes.length) return null;
  return <div className="change-lines">
    {changes.slice(0, 20).map((line, i) =>
      <div key={i} data-sign={line[0]}><span>{line[0]}</span>{line.slice(1)}</div>)}
    {changes.length > 20 && <div className="pull-secondary pl-3">… {changes.length - 20} more lines</div>}
  </div>;
}

type Props = Pick<PullProps, "pr" | "cwd"> & {
  info?: PullInfo;
  guide: boolean;
  displays: Map<string, Display>;
  heading: ReactNode;
  toolbar: (tools: ReactNode) => ReactNode;
  copy: (value: string) => void;
};

export function PullDiff({ cwd, pr, info, guide, displays, heading, toolbar, copy }: Props) {
  const [commit, setCommit] = useState("");
  const oid = guide ? "" : commit;
  const [revision, reload] = useReducer(n => n + 1, 0);
  const [result, setResult] = useState<{ key: string; files?: File[]; error?: string }>();
  const key = oid || (info?.headRefOid && info.baseRefOid ? info.baseRefOid + info.headRefOid : pr.updatedAt);
  const [, refresh] = useReducer(n => n + 1, 0);
  const list = useRef<HTMLDivElement>(null);
  const stored = useReviewGuide(pr, guide);
  useEffect(() => {
    let live = true;
    const read = oid ? invoke<string>("pr_commit_diff", { cwd, oid }) : invoke<string>("pr_diff", { cwd, number: pr.number });
    read.then(patch => {
      if (live) setResult({ key, files: parseFiles(patch) });
    }).catch(e => { if (live) setResult({ key, error: String(e) }); });
    return () => { live = false; };
  }, [cwd, pr.number, key, oid, revision]);

  const current = result?.key === key ? result : undefined;
  const files = current?.files ?? [];
  const [selected] = useHiddenFiles();
  const [colors] = useDiffColors();
  const [layout] = useDiffView();
  const [markdownView] = useDiffMarkdown();
  const hidden = new Set(files.filter(file => hiddenFile(file.path, selected)));
  const visible = files.filter(file => !hidden.has(file));
  const added = Array.from(hidden).reduce((sum, f) => sum - f.added, pr.additions);
  const removed = Array.from(hidden).reduce((sum, f) => sum - f.removed, pr.deletions);
  if (!displays.has(key)) displays.set(key, changeDisplay());
  const d = displays.get(key)!;
  const defaults = { blue: colors === "accessible", split: layout === "split", source: markdownView === "source" };
  if (defaults.blue !== d.defaults.blue) d.blue = defaults.blue;
  if (defaults.split !== d.defaults.split) d.split = defaults.split;
  if (defaults.source !== d.defaults.source) d.source.clear();
  d.defaults = defaults;
  const commits = info?.commits;
  const tools = files.length ? <DisplayTools display={d} files={files} refresh={refresh}/> : null;
  function jump(file: File) {
    d.collapsed.delete(file.path);
    refresh();
    requestAnimationFrame(() => [...list.current?.querySelectorAll<HTMLElement>("[data-path]") ?? []]
      .find(el => el.dataset.path === file.path)?.scrollIntoView({ block: "start" }));
  }
  const chapters = guide && stored?.chapters.length ? guideChapters(stored, files) : null;
  const outdated = !!stored && !!info?.headRefOid && stored.sha !== info.headRefOid;
  function section(file: File) {
    const i = files.indexOf(file);
    const { path, diff } = file;
    const expanded = !d.collapsed.has(path);
    const markdown = /\.(?:mdx?|markdown|mdown)$/i.test(path) && !!diff?.additionLines.length;
    const preview = markdown && (d.source.has(path) === defaults.source);
    const threads = pr.comments.flatMap(c => [c, ...c.replies]).filter(c => !c.resolved && c.path?.replace(/:\d+$/, "") === path);
    function mode(source: boolean) {
      if (source !== defaults.source) d.source.add(path); else d.source.delete(path);
      d.collapsed.delete(path);
      refresh();
    }
    return <section className="change-section" data-hidden={hidden.has(file)} key={path} data-path={path}>
      {guide && <>
        {chapters ? <h4>{basename(path)}</h4> : <h3>{basename(path)}</h3>}
        <div className="change-index">{pad(i + 1)} / {pad(files.length)}
          <Reviewed display={d} refresh={refresh} path={path} section/>
        </div>
        <div className="pull-description">
          {diff?.prevName && <p>Renamed from <code>{diff.prevName}</code></p>}
          {diff?.hunks.slice(0, 4).map((h, j) => h.hunkContext && <p key={j}><code>{h.hunkContext}</code></p>)}
          {threads.map(c => <p key={c.url}><ButtonBase onClick={() => void openUrl(c.url)}>{c.author} · {c.path}</ButtonBase> {c.body}</p>)}
        </div>
      </>}
      <div className="change-box">
        <div className="change-head">
          <ButtonBase aria-expanded={expanded} onClick={() => { toggle(d.collapsed, path); refresh(); }}>
            {expanded ? <ChevronDown/> : <ChevronRight/>}<FileText/><span className="truncate">{path}</span>
          </ButtonBase>
          {markdown && <Tool label="Rendered preview" selected={preview} onClick={() => mode(false)}><Eye/></Tool>}
          <Tool label="Source diff" selected={!preview} onClick={() => mode(true)}><SquareCode/></Tool>
          <DropdownMenu>
            <DropdownMenuTrigger className="pull-icon" aria-label={"Options for " + path}><Ellipsis/></DropdownMenuTrigger>
            <DropdownMenuContent className="pull-menu" align="end">
              <Item onSelect={() => copy(path)}><Copy/>Copy file path</Item>
              <Item onSelect={() => copy(file.raw)}><Copy/>Copy patch</Item>
            </DropdownMenuContent>
          </DropdownMenu>
          {guide && <><span className="change-add">+{file.added}</span><span className="change-del">−{file.removed}</span></>}
          <Reviewed display={d} refresh={refresh} path={path}/>
        </div>
        {expanded && (preview && diff ? <div className="change-render">
          {diff.hunks.map((h, j) => <div key={j}>
            {!!h.collapsedBefore && <div className="change-context">{h.collapsedBefore} unchanged lines</div>}
            <div className="change-block"><Markdown>{diff.additionLines.slice(h.additionLineIndex,h.additionLineIndex + h.additionCount).join("")}</Markdown></div>
          </div>)}
        </div> : <Patch file={file} display={d}/>)}
      </div>
    </section>;
  }
  const menu = <div className="change-bar">
    <DropdownMenu>
      <DropdownMenuTrigger disabled={!files.length}>Files <span>{files.length}</span><ChevronDown/></DropdownMenuTrigger>
      <DropdownMenuContent className="pull-menu max-w-80" align="start">
        {files.map(file => <Item className={hidden.has(file) ? "opacity-50" : undefined} key={file.path} onSelect={() => jump(file)}><FileText/><span className="truncate">{file.path}</span>
          {d.reviewed.has(file.path) && <Check className="ml-auto"/>}</Item>)}
      </DropdownMenuContent>
    </DropdownMenu>
    <DropdownMenu>
      <DropdownMenuTrigger disabled={!commits?.nodes.length}>Commits <span>{oid.slice(0,7) || commits?.totalCount || "Unavailable"}</span><ChevronDown/></DropdownMenuTrigger>
      <DropdownMenuContent className="pull-menu max-w-80" align="start">
        <Item onSelect={() => setCommit("")}>All commits{!oid && <Check className="ml-auto"/>}</Item>
        {commits && commits.totalCount > commits.nodes.length && <Item disabled>Latest {commits.nodes.length} commits</Item>}
        {commits?.nodes.map(({commit: c}) => <Item key={c.oid} onSelect={() => setCommit(c.oid)}>
          <span className="truncate">{c.oid.slice(0,7)} {c.messageHeadline}</span>{oid === c.oid && <Check className="ml-auto"/>}
        </Item>)}
      </DropdownMenuContent>
    </DropdownMenu>
    <span className="flex-1"/>{tools}
  </div>;
  return <>
    {toolbar(guide && tools)}
    <div className="pull-scroll scrollbar-overlay" key={guide ? "guide" : "diff"}>
      <div className={guide ? "pull-guide" : "pull-diff"} data-wrap={d.wrap} data-blue={d.blue}>
        {guide ? <>
          {heading}
          <h3>Overview</h3>
          <div className="pull-description">
            {info?.body && <Markdown>{info.body}</Markdown>}
            {chapters ? <>
              <p className="guide-source">Chapters from Carbon’s review of <code>{stored!.sha.slice(0, 7)}</code>{outdated && " · Pushed since"}</p>
              <ol>{chapters.map((c, n) => <li key={n}>
                <ButtonBase onClick={() => jump(c.files[0])}>{c.title}</ButtonBase> <span className="guide-count">{c.files.length} {c.files.length === 1 ? "file" : "files"}</span>
              </li>)}</ol>
            </> : <ol>{files.map(file => <li className={hidden.has(file) ? "opacity-50" : undefined} key={file.path}>
              <ButtonBase onClick={() => jump(file)}><FileText/>{file.path}</ButtonBase>
            </li>)}</ol>}
          </div>
          {!!files.length && <div className="change-box change-summary">
            <ButtonBase className="change-head" aria-expanded={d.summaryOpen} onClick={() => { d.summaryOpen = !d.summaryOpen; refresh(); }}>
              {d.summaryOpen ? <ChevronDown/> : <ChevronRight/>}Before / after
              <span className="ml-auto change-add">+{added}</span><span className="change-del">−{removed}</span>
            </ButtonBase>
            {d.summaryOpen && visible.slice(0, 8).map(file => <div key={file.path}>
              <ButtonBase className="change-caption" onClick={() => jump(file)}>{file.path}</ButtonBase><Lines file={file}/>
            </div>)}
            {d.summaryOpen && visible.length > 8 && <ButtonBase className="change-caption" onClick={() => jump(visible[8])}>
              {visible.length - 8} more files
            </ButtonBase>}
          </div>}
        </> : menu}
        {!current ? <p role="status" className="p-3">Loading diff…</p> : current.error ? <div className="grid justify-items-start gap-2 py-4">
          <p role="alert">Diff unavailable. {current.error}</p>
          <ButtonBase className="pull-blue" onClick={reload}>Retry</ButtonBase>
          <ButtonBase onClick={() => void openUrl(oid ? pr.url + "/commits/" + oid : pr.url + "/files")}>View on GitHub <ExternalLink/></ButtonBase>
        </div> : !files.length && <p className="py-4">No changes</p>}
        <div ref={list}>
          {chapters ? chapters.map((c, n) => <div className="guide-chapter" key={n}>
            <div className="change-index">Chapter {pad(n + 1)} / {pad(chapters.length)}</div>
            <h3>{c.title}</h3>
            {c.summary && <div className="pull-description"><p>{c.summary}</p></div>}
            {c.files.map(section)}
          </div>) : files.map(section)}
        </div>
      </div>
    </div>
  </>;
}
