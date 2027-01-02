import { lazy, Suspense, useState } from "react";
import { ArrowUpRight, Download, History, RotateCw } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HeaderIconButton as Icon } from "@/components/layout/IssueTabs";
import HtmlArtifact from "@/components/chat/HtmlArtifact";
import PagePreview from "@/components/spaces/PagePreview";
import "@/components/spaces/spaces.css";
import "@/components/spaces/rich-editor.css";
import "@/components/spaces/page-preview.css";
import access from "./handoff/connections.html?raw";
import viewer from "./handoff/task-viewer.html?raw";
import rows from "./handoff/checks.json";
import { csv, report } from "./checks";
import { describe, items, isPage, type Output, type Page, type Pages } from "./outputs";
import { FlowDrawing, FlowEditor, type Flow } from "./Flow";
import diagram from "./handoff/summarize.svg";
import { HandoffGuide, Diagram } from "./Handoff";
import { RunCard } from "./Surface";

const RichPageEditor = lazy(() => import("@/components/spaces/RichPageEditor"));

export function Attachment({ id, pages, open, parent, revision, replay }: {
  id: Output; pages: Pages; open: (id: Output) => void; parent: string; revision: number; replay?: boolean;
}) {
  if (id === "browser" || id === "canvas") {
    return <RunCard kind={id} sessionId={parent} revision={revision} replay={replay}/>;
  }
  if (id === "checks" || id === "access") return <HtmlArtifact title={items[id].name} html={id === "checks" ? report : access} onSave={async () => open(id)}/>;
  if (id === "diagram") return <Diagram/>;
  const { name, icon: Glyph, kind } = describe(id, pages);
  return <button onClick={() => open(id)} className="crew-line my-1 max-w-[360px] border border-hairline bg-card text-left shadow-(--shadow-card)">
    <Glyph className="mx-1 size-4 shrink-0 text-muted-foreground"/>
    <span className="min-w-0 flex-1"><span className="block truncate font-medium">{name}</span>
      <small>{kind}{id === "csv" && " · 30 checks"}</small></span><ArrowUpRight size={14} className="mr-1 text-muted-foreground"/>
  </button>;
}

const filters = ["All", "Media", "Files"] as const;

export function Library({ ids, pages, open, nodes }: {
  ids: Output[]; pages: Pages; open: (id: Output) => void; nodes: Flow;
}) {
  const [query, search] = useState("");
  const [type, filter] = useState<typeof filters[number]>("All");
  const matches = ids.filter(id => {
    const { name, kind } = describe(id, pages);
    return (name + " " + kind).toLowerCase().includes(query.trim().toLowerCase());
  });
  const isMedia = (id: Output) => id === "diagram" || id === "canvas";
  const media = type === "Files" ? [] : matches.filter(isMedia);
  const files = type === "Media" ? [] : matches.filter(id => !isMedia(id));
  return <div className="crew-body">
    <Input type="search" aria-label="Search library" placeholder="Search library" value={query} onChange={e => search(e.target.value)}
      className="text-ui md:text-ui"/>
    <div className="my-2 flex flex-wrap gap-1">{filters.map(t =>
      <Button key={t} size="sm" className="crew-filter" variant="ghost" aria-pressed={t === type} onClick={() => filter(t)}>{t}</Button>)}</div>
    {!media.length && !files.length && <p className="sub py-4">{ids.length ? "No matching items" : "Pages and files from this conversation will appear here."}</p>}
    {!!media.length && <div className="mb-3 grid grid-cols-[repeat(auto-fill,minmax(min(150px,100%),1fr))] gap-2">
      {media.map(id => {
        const { name, icon: Glyph, kind } = describe(id, pages);
        return <button key={id} onClick={() => open(id)} aria-label={name + " · " + kind}
          className="min-w-0 overflow-hidden rounded-xl border border-hairline bg-card text-left hover:bg-sidebar-accent">
          <span aria-hidden className="flex aspect-video items-center justify-center overflow-hidden border-b border-hairline">
            {id === "canvas" ? <FlowDrawing nodes={nodes}/> :
              <img src={diagram} alt="" className="size-full bg-[#f8fafc] object-contain"/>}
          </span>
          <span className="flex items-center gap-2 px-2.5 py-2">
            <Glyph className="size-3.5 shrink-0 text-muted-foreground"/><span className="truncate">{name}</span>
          </span>
        </button>;
      })}
    </div>}
    {!!files.length && <ul className="atom-library-list">
      {files.map(id => {
        const { name, icon: Glyph, kind } = describe(id, pages);
        return <li key={id}>
          <button type="button" className="atom-library-row" onClick={() => open(id)}>
            <Glyph className="size-4 shrink-0 text-muted-foreground"/>
            <span className="min-w-0 flex-1 truncate">{name}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{kind}</span>
          </button>
        </li>;
      })}
    </ul>}
  </div>;
}

function Document({ page, edit }: { page: Page; edit: (patch: Partial<Page>) => void }) {
  const [older, previous] = useState(false);
  const [preview, read] = useState(false);
  const [editing, typing] = useState(false);
  return <div className="spaces-document">
    <div className="spaces-document-tools">
      <span className="sub mr-auto">{older ? "Previous version" : editing ? "Saving…" : "Saved in preview"}</span>
      {page.previous !== undefined && <Icon label={older ? "Current version" : "Previous version"} expanded={older}
        onClick={() => previous(!older)}><History/></Icon>}
      {older ? <Button size="sm" variant="outline" onClick={() => {
        edit({ markdown: page.previous, previous: page.markdown }); previous(false);
      }}>Restore</Button> : <Button size="sm" variant="ghost" onClick={() => read(!preview)}>{preview ? "Edit" : "Preview"}</Button>}
    </div>
    <div className="spaces-document-scroll">
      <article className="spaces-document-content">
        <input aria-label="Page title" placeholder="Untitled" readOnly={preview || older} className="spaces-document-title mb-5"
          value={page.title} onChange={e => edit({ title: e.target.value })}/>
        {preview || older ? <PagePreview markdown={older ? page.previous ?? "" : page.markdown} server="local" assets={[]}/> :
          <Suspense fallback={<p className="sub">Opening editor…</p>}>
            <RichPageEditor markdown={page.markdown} onEdit={() => typing(true)}
              onChange={markdown => { edit({ markdown }); typing(false); }}/>
          </Suspense>}
      </article>
    </div>
  </div>;
}

function Browser() {
  const [reload, refresh] = useState(0);
  return <>
    <div className="crew-header flex items-center gap-2 border-b border-hairline p-2">
      <Icon label="Reload viewer" onClick={() => refresh(reload + 1)}><RotateCw/></Icon>
      <span className="sub min-w-0 flex-1 truncate rounded-lg bg-muted px-3 py-1.5">handoffSDK/examples/task-viewer.html</span>
      <a aria-label="Download viewer" className="p-1.5" download="task-viewer.html" href={"data:text/html;charset=utf-8," + encodeURIComponent(viewer)}><Download size={15}/></a>
    </div>
    <iframe key={reload} className="min-h-0 w-full flex-1" title="Handoff task viewer" sandbox="allow-scripts" srcDoc={viewer}/>
  </>;
}

function Sheet() {
  const [query, search] = useState("");
  const visible = rows.filter(row => row.join(" ").toLowerCase().includes(query.toLowerCase()));
  return <div className="crew-body">
    <div className="mb-3 flex items-center gap-2">
      <Input type="search" aria-label="Filter checks" value={query} onChange={e => search(e.target.value)} placeholder="Filter checks"/>
      <a className={buttonVariants({size:"sm",variant:"outline"})} download="checks.csv" href={"data:text/csv;charset=utf-8," + encodeURIComponent(csv)}><Download/>CSV</a>
    </div>
    {!visible.length ? <p className="sub">No matching checks</p> :
      <table className="w-full text-left text-xs"><thead><tr><th>Check</th><th>Result</th></tr></thead>
        <tbody>{visible.map(([area, name, result, note]) => <tr key={name} className="border-t border-hairline align-top">
          <td className="py-2 pr-3">{area} · {name}<small className="sub mt-1 block break-words">{note}</small></td>
          <td className={result === "pass" ? "py-2 text-accent-add" : "py-2 text-accent-command"}>{result === "pass" ? "Passed" : "Skipped"}</td>
        </tr>)}</tbody>
      </table>}
  </div>;
}

export function OutputBody({ id, pages, edit, nodes, change }: {
  id: Output; pages: Pages; edit: (patch: Partial<Page>) => void; nodes: Flow; change: (nodes: Flow) => void;
}) {
  if (isPage(id)) return <Document key={pages[id].previous} page={pages[id]} edit={edit}/>;
  if (id === "browser") return <Browser/>;
  if (id === "canvas") return <FlowEditor nodes={nodes} change={change}/>;
  if (id === "guide") return <HandoffGuide/>;
  if (id === "diagram") return <div className="m-auto p-3"><Diagram/></div>;
  if (id === "csv") return <Sheet/>;
  if (id === "checks" || id === "access") return <div className="crew-body"><HtmlArtifact html={id === "checks" ? report : access} title={items[id].name}/></div>;
  return null;
}
