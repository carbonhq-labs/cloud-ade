import { useState, type ReactNode } from "react";
import { Files, Folder, Globe, NotebookPen, PenTool, Search } from "./icons";

import { DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { SERVICES } from "@/lib/integrationCatalog";
import { CUSTOMER_APPS, PERSONAL, SYNCED } from "./data";
import { Chip, ServiceIcon, Tile } from "./parts";
import { useBrain, type Dialog } from "./store";

const OWN: { title: string; detail: string; icon: ReactNode; dialog: Dialog }[] = [
  { title: "Files and notes", detail: "Write something down or drop files", icon: <NotebookPen className="size-4" />, dialog: { kind: "knowledge" } },
  { title: "Spaces", detail: "Slides, images, videos and files", icon: <Files className="size-4" />, dialog: { kind: "spaces" } },
  { title: "Canvas", detail: "Designs from your projects", icon: <PenTool className="size-4" />, dialog: { kind: "canvases" } },
  { title: "Website", detail: "One page or a whole site", icon: <Globe className="size-4" />, dialog: { kind: "website" } },
  { title: "Folder on this Mac", detail: "Stays current by itself", icon: <Folder className="size-4" />, dialog: { kind: "folder" } },
  { title: "ChatGPT or Claude", detail: "Bring over what it remembers", icon: <span className="flex gap-0.5"><ServiceIcon id="chatgpt" className="size-3" /><ServiceIcon id="claude" className="size-3" /></span>, dialog: { kind: "import" } },
];
const LEAD = ["notion", "gdrive", "confluence", "dropbox", "slack", "hubspot", "gmail", "calendar", "stripe", "intercom", "attio", "granola"];
const EXTRA = [
  { id: "gdrive", label: "Google Drive" }, { id: "confluence", label: "Confluence" }, { id: "gmail", label: "Gmail" }, { id: "calendar", label: "Google Calendar" },
];
const APPS = [...EXTRA, ...SERVICES.map(({ id, label }) => ({ id, label }))]
  .sort((a, b) => (LEAD.indexOf(a.id) + 1 || 99) - (LEAD.indexOf(b.id) + 1 || 99) || a.label.localeCompare(b.label));
export const appLabel = (id: string) => APPS.find(app => app.id === id)?.label ?? id;

/// `customers` is the list behind Accounts: apps alone, the ones that hold customers first.
export default function AddSource({ customers = false }: { customers?: boolean }) {
  const { sources, open } = useBrain();
  const [query, setQuery] = useState("");
  const wanted = query.trim().toLowerCase();
  const own = customers ? [] : OWN.filter(o => `${o.title} ${o.detail}`.toLowerCase().includes(wanted));
  const apps = APPS.filter(a => a.label.toLowerCase().includes(wanted));
  const groups = customers ? [
    { title: "Customers and billing", apps: CUSTOMER_APPS.flatMap(id => apps.filter(a => a.id === id)) },
    { title: "Other apps", apps: apps.filter(a => !CUSTOMER_APPS.includes(a.id)) },
  ].filter(g => g.apps.length) : apps.length ? [{ title: "Apps", apps }] : [];
  const row = "flex min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-ui outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50";
  return <DialogContent className="flex h-[min(640px,85dvh)] max-w-xl flex-col gap-0 p-0">
    <div className="px-5 pt-5 pb-3"><DialogTitle>{customers ? "Integrations" : "Add a source"}</DialogTitle><DialogDescription className="sr-only">{customers ? "Pick an app to connect" : "Pick something for the Brain to learn from"}</DialogDescription></div>
    <label className="mx-5 flex h-8 items-center gap-2 rounded-lg border border-input px-2.5 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
      <Search aria-hidden className="size-4 text-muted-foreground" /><input autoFocus aria-label={customers ? "Search integrations" : "Search sources"} placeholder="Search" value={query} onChange={e => setQuery(e.target.value)} className="min-w-0 flex-1 bg-transparent text-ui outline-none placeholder:text-muted-foreground" />
    </label>
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-4 pb-4">
      {own.length > 0 && <><h3 className="px-2 pb-1.5 text-xs text-muted-foreground">Your own</h3>
        <div className="mb-4 grid gap-0.5 sm:grid-cols-2">{own.map(o => <button key={o.title} type="button" className={row} onClick={() => open(o.dialog)}><Tile>{o.icon}</Tile><span className="min-w-0 flex-1"><span className="block truncate font-medium">{o.title}</span><span className="block truncate text-xs text-muted-foreground">{o.detail}</span></span>{(o.dialog.kind === "spaces" || o.dialog.kind === "canvases") && sources.some(s => s.kind === o.dialog.kind) && <Chip tone="on">Added</Chip>}</button>)}</div></>}
      {groups.map(group => <section key={group.title} className="mb-4 last:mb-0"><h3 className="px-2 pb-1.5 text-xs text-muted-foreground">{group.title}</h3>
        <div className="grid gap-0.5 sm:grid-cols-2">{group.apps.map(app => {
          const connected = sources.some(s => s.service === app.id);
          return <button key={app.id} type="button" className={row} onClick={() => open({ kind: "app", service: app.id, customers })}><Tile><ServiceIcon id={app.id} /></Tile>
            <span className="min-w-0 flex-1"><span className="block truncate font-medium">{app.label}</span><span className="block truncate text-xs text-muted-foreground">{SYNCED[app.id] ? "Synced or read live" : PERSONAL.includes(app.id) ? "Read live, only for you" : "Read live"}</span></span>
            {connected && <Chip tone="on">Connected</Chip>}</button>;
        })}</div></section>)}
      {!own.length && !apps.length && <p role="status" className="px-2 py-10 text-center text-ui text-muted-foreground">Nothing is called “{query}”. You can still add its website or export files from it.</p>}
    </div>
  </DialogContent>;
}
