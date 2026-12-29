import { useState } from "react";
import { FileText, FolderOpen } from "./icons";

import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { count, number, type Visibility } from "./data";
import { Rows, VisibilityField } from "./parts";
import { useBrain } from "./store";

const FILES = [
  { name: "Brand book.pdf", pages: 48 }, { name: "User interviews/Alder Street.docx", pages: 14 }, { name: "User interviews/Kitebird.docx", pages: 11 },
  { name: "Finance/Payroll December.xlsx", pages: 6 }, { name: "Roadmap 2027.md", pages: 4 },
];

export default function FolderSync() {
  const { set, open, go, say, record, left } = useBrain();
  const [picked, setPicked] = useState(false);
  const [off, setOff] = useState<string[]>([]);
  const [visibility, setVisibility] = useState<Visibility>("me");
  const chosen = FILES.filter(f => !off.includes(f.name));
  const pages = chosen.reduce((sum, f) => sum + f.pages, 0);
  const add = () => {
    const id = `s-${crypto.randomUUID()}`;
    set(s => ({ sources: [{ id, name: "~/Documents/Carbon", kind: "folder", detail: "Folder on this Mac", pages: 0, target: pages, status: "syncing", updated: "Now", feeds: ["learnings"], visibility }, ...s.sources] }));
    record("added a folder from this Mac");
    go({ at: "source", id });
    say(visibility === "me" ? "Uploading. Only you can find these files." : "Uploading. The workspace can find these files.");
  };
  return <DialogContent className="max-w-md">
    <DialogHeader><DialogTitle>Sync a folder</DialogTitle><DialogDescription>{picked ? "Untick what should stay on your Mac. Nothing has been uploaded yet." : "Changed files upload by themselves. Your originals are never touched."}</DialogDescription></DialogHeader>
    {!picked ? <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border py-9"><FolderOpen aria-hidden className="size-7 text-muted-foreground" /><Button autoFocus variant="outline" onClick={() => setPicked(true)}>Choose a folder</Button></div> : <>
      <Rows label="Files in ~/Documents/Carbon">{FILES.map(file => <label key={file.name} className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-ui hover:bg-accent/60">
        <input type="checkbox" className="size-3.5 accent-foreground" checked={!off.includes(file.name)} onChange={() => setOff(all => all.includes(file.name) ? all.filter(n => n !== file.name) : [...all, file.name])} />
        <FileText aria-hidden className="size-4 text-muted-foreground" /><span className="min-w-0 flex-1 truncate">{file.name}</span><span className="text-muted-foreground tabular-nums">{file.pages}</span></label>)}</Rows>
      <p className="text-ui text-muted-foreground">Uses {count(pages, "page")}. {number(left)} left. 214 hidden files and node_modules are skipped.</p>
      <VisibilityField value={visibility} onChange={setVisibility} /></>}
    <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => open({ kind: "add" })}>Back</Button><Button disabled={!picked || !chosen.length || pages > left} onClick={add}>Sync {picked ? count(chosen.length, "file") : "folder"}</Button></div>
  </DialogContent>;
}
