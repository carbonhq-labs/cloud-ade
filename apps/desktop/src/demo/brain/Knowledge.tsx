import { useRef, useState } from "react";
import { FileText, Image, NotebookPen, RotateCcw, Upload } from "./icons";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import Spinner from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { AREAS, type AreaId, type Item, type Visibility } from "./data";
import { Chip, Field, Meter, Rows, Tabs, TextArea, VisibilityField } from "./parts";
import { useBrain, useLater } from "./store";

type Tab = "note" | "document" | "image";
type Upload = { id: string; name: string; size: number; state: "same" | "reading" | "done" | "failed"; progress: number; why?: string; image?: boolean; description?: string };
const TEXT = ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv", "md", "txt", "json", "yaml", "yml", "html"];
const PICTURES = ["png", "jpg", "jpeg", "gif", "webp"];
const MB = 1024 * 1024;
const SAMPLES: Record<"document" | "image", { name: string; size: number }[]> = {
  document: [{ name: "User survey 2026.pdf", size: 640 * MB }, { name: "Refund rules.pdf", size: 0.2 * MB }, { name: "Price list.xlsx", size: 1.1 * MB }, { name: "Welcome film.mov", size: 210 * MB }],
  image: [{ name: "New session.png", size: 0.8 * MB }, { name: "How a session runs.webp", size: 0.3 * MB }, { name: "Logo.ai", size: 4 * MB }],
};
const megabytes = (size: number) => size < MB ? `${Math.max(1, Math.round(size / 1024))} KB` : `${(size / MB).toFixed(size < 10 * MB ? 1 : 0)} MB`;
const bare = (name: string) => name.replace(/\.[^.]+$/, "");

/// One sheet for everything a person adds by hand.
export default function Knowledge({ tab: first = "note", area, section }: { tab?: Tab; area?: AreaId; section?: string }) {
  const { set, open, say, record, items, full, writer, keeper } = useBrain();
  const later = useLater();
  const picker = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<Tab>(first);
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [visibility, setVisibility] = useState<Visibility>("workspace");
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [over, setOver] = useState(false);
  const change = (id: string, patch: Partial<Upload>) => setUploads(all => all.map(u => u.id === id ? { ...u, ...patch } : u));

  const read = (upload: Upload) => {
    const steps = Math.min(14, 3 + Math.ceil(upload.size / (60 * MB)));
    change(upload.id, { state: "reading", progress: 0 });
    for (let i = 1; i <= steps; i++) later(() => change(upload.id, i < steps ? { progress: i / steps }
      : { state: "done", progress: 1, description: upload.image ? `A screenshot called ${bare(upload.name).toLowerCase()}, with the Carbon sidebar on the left.` : undefined }), i * 380);
  };
  const add = (files: { name: string; size: number }[]) => {
    const allowed = tab === "image" ? PICTURES : TEXT;
    const next = files.map((file): Upload => {
      const kind = file.name.split(".").pop()?.toLowerCase() ?? "";
      const upload = { id: crypto.randomUUID(), name: file.name, size: file.size, progress: 0, image: tab === "image" };
      if (!allowed.includes(kind)) return { ...upload, state: "failed", why: kind === "mov" || kind === "mp4" ? "Video isn’t read yet." : `A .${kind} file can’t be read here.` };
      if (items.some(i => i.title.toLowerCase() === bare(file.name).toLowerCase())) return { ...upload, state: "same" };
      return { ...upload, state: "reading" };
    });
    setUploads(all => [...all, ...next]);
    next.filter(u => u.state === "reading").forEach(read);
  };
  const base = { area: area ?? null, visibility, by: "You", date: "Today", isNew: true, key: true } as const;
  const done = uploads.filter(u => u.state === "done");
  const save = () => {
    const fresh: Item[] = tab === "note"
      ? [{ ...base, id: crypto.randomUUID(), title: title.trim() || text.trim().split(/[.\n]/)[0].slice(0, 60), kind: "note", sourceId: "s-notes", passage: text.trim(), pages: 1 }]
      : done.map(u => ({ ...base, id: crypto.randomUUID(), title: bare(u.name), kind: u.image ? "image" as const : "document" as const, sourceId: "s-uploads", passage: u.description ?? "The first lines of the file would show here." }));
    set(s => ({ items: [...fresh, ...s.items.filter(i => !done.some(u => bare(u.name).toLowerCase() === i.title.toLowerCase()))],
      facts: section && area && tab === "note" ? [...s.facts, { id: crypto.randomUUID(), area, section, text: text.trim(), itemId: fresh[0].id, quote: text.trim(), date: "Today", edited: "You", isNew: true }] : s.facts }));
    record(tab === "note" ? `saved the note “${fresh[0].title}”` : `added ${fresh.length === 1 ? fresh[0].title : `${fresh.length} files`}`);
    open(null);
    say(section ? `Added to ${section}.` : !keeper ? "Saved. Agents can use it now. It waits in Not organized until an Atom looks after the Brain." : writer.agent && writer.mac ? "Saved. Agents can use it now, and it moves to an area shortly." : "Saved. Agents can use it now. It moves to an area once a Mac is on.");
  };
  const ready = tab === "note" ? !!text.trim() : done.length > 0 && !uploads.some(u => u.state === "reading");
  const pickTab = (next: Tab) => { setTab(next); setUploads([]); };

  return <SheetContent>
    <div className="px-5 pt-5 pb-3"><SheetTitle>{section ? `Add to ${section}` : "Add knowledge"}</SheetTitle><SheetDescription>{section ? AREAS.find(a => a.id === area)?.sections.find(s => s.title === section)?.hint : "Write it down or drop it in. Agents can use it right away."}</SheetDescription></div>
    {!section && <div className="px-4 pb-1"><Tabs label="Kind" value={tab} onPick={pickTab} options={[{ value: "note", label: "Note" }, { value: "document", label: "Documents" }, { value: "image", label: "Images" }]} /></div>}
    <div className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto px-5 py-4">
      {full && <p role="alert" className="text-ui">The plan is full. What you add is saved, and can be found once there is room.</p>}
      {tab === "note" ? <>
        <Field label="What should agents know?">{id => <TextArea id={id} autoFocus className="min-h-40" placeholder="We answer users within two hours on weekdays." value={text} onChange={e => setText(e.target.value)} />}</Field>
        {!section && <Field label="Title" optional>{id => <Input id={id} value={title} placeholder="Taken from the first line" onChange={e => setTitle(e.target.value)} />}</Field>}
      </> : <>
        <div onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={e => { e.preventDefault(); setOver(false); add([...e.dataTransfer.files]); }}
          className={cn("flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-6 py-9 text-center text-ui transition-colors", over && "border-ring bg-accent")}>
          {tab === "image" ? <Image aria-hidden className="size-7 text-muted-foreground" /> : <FileText aria-hidden className="size-7 text-muted-foreground" />}
          <p className="font-medium">Drop {tab === "image" ? "images" : "files"} here</p>
          <p className="max-w-[40ch] text-muted-foreground">{tab === "image" ? "PNG, JPEG, GIF or WebP. Each gets a description you can edit." : "PDF, Word, Excel, PowerPoint, CSV, Markdown, text, JSON, YAML or HTML. Any size."}</p>
          <div className="mt-1 flex gap-2"><Button size="sm" variant="outline" onClick={() => picker.current?.click()}><Upload />Choose</Button><Button size="sm" variant="ghost" onClick={() => add(SAMPLES[tab])}>Try sample files</Button></div>
          <input ref={picker} hidden type="file" multiple onChange={e => { add([...e.target.files ?? []]); e.target.value = ""; }} />
        </div>
        {uploads.length > 0 && <Rows label="Files">{uploads.map(u => <div key={u.id} className="grid gap-2 px-3.5 py-2.5 text-ui">
          <div className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate font-medium">{u.name}</span><span className="text-muted-foreground tabular-nums">{megabytes(u.size)}</span>
            {u.state === "done" && <Chip tone="on">Ready</Chip>}{u.state === "failed" && <Chip tone="bad">Not added</Chip>}{u.state === "reading" && <Spinner className="size-3.5" />}</div>
          {u.state === "reading" && <><Meter value={u.progress} max={1} label={`Reading ${u.name}`} />{u.size > 100 * MB && <p className="text-xs text-muted-foreground">Large file. Finished pages can already be found, and a lost connection picks up from here.</p>}</>}
          {u.state === "failed" && <p className="text-muted-foreground">{u.why}</p>}
          {u.state === "same" && <div className="flex flex-wrap items-center gap-2"><p className="min-w-0 flex-1 text-muted-foreground">The Brain already has this file.</p><Button size="xs" variant="ghost" onClick={() => setUploads(all => all.filter(x => x.id !== u.id))}>Skip</Button><Button size="xs" variant="secondary" onClick={() => read(u)}><RotateCcw />Replace it</Button></div>}
          {u.description !== undefined && <TextArea aria-label={`Description of ${u.name}`} className="min-h-16" value={u.description} onChange={e => change(u.id, { description: e.target.value })} />}
        </div>)}</Rows>}
      </>}
      <VisibilityField value={visibility} onChange={setVisibility} />
    </div>
    <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3"><Button variant="ghost" onClick={() => open(null)}>Cancel</Button><Button disabled={!ready} onClick={save}>{tab === "note" && <NotebookPen />}Save</Button></div>
  </SheetContent>;
}
