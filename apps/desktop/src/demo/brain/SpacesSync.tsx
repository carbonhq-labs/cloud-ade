import { useState } from "react";

import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { count, number, type Source, type SpaceKind, type Visibility } from "./data";
import { Rows, VisibilityField } from "./parts";
import { FILES, follow, held, KINDS, SPACES } from "./spaces";
import { useBrain } from "./store";

/// Which kinds of file in Spaces the Brain reads. Opens again to change the choice.
export default function SpacesSync() {
  const { sources, items, facts, set, open, go, say, record, left } = useBrain();
  const existing = sources.find(s => s.id === SPACES);
  const [kinds, setKinds] = useState<SpaceKind[]>(existing?.kinds ?? ["pages", "slides", "images", "videos", "documents"]);
  const [visibility, setVisibility] = useState<Visibility>(existing?.visibility ?? "me");
  const next: Source = { id: SPACES, name: "Spaces", kind: "spaces", detail: "", pages: 0, status: "current", updated: "Now", feeds: ["business", "voice", "playbooks"], ...existing, visibility, kinds };
  const kept = follow({ items, facts }, next, existing);
  const { files, pages } = held(kept.items);
  const room = left + (existing?.pages ?? 0);
  const speech = kinds.includes("videos") || kinds.includes("audio");
  const save = () => {
    const more = pages > next.pages;
    const source: Source = { ...next, detail: count(files, "file"), pages: more ? next.pages : pages, target: more ? pages : undefined, status: more ? "syncing" : "current", updated: more ? "Now" : "Just now" };
    set(s => ({ ...kept, sources: existing ? s.sources.map(x => x.id === SPACES ? source : x) : [source, ...s.sources] }));
    record(existing ? "changed what the Brain reads in Spaces" : "added Spaces to the Brain");
    go({ at: "source", id: SPACES });
    say(existing ? "Saved. New files follow the new choice." : visibility === "me" ? "Reading Spaces. Only you can find these files." : "Reading Spaces. The workspace can find these files.");
  };
  return <DialogContent className="flex max-h-[88dvh] max-w-md flex-col">
    <DialogHeader><DialogTitle>{existing ? "What the Brain reads in Spaces" : "Add Spaces"}</DialogTitle><DialogDescription>New files of these kinds join by themselves. You can leave out any single file.</DialogDescription></DialogHeader>
    <Rows label="Kinds of file" className="min-h-0 overflow-y-auto">{KINDS.map(({ id, label, Icon, read }) => { const size = FILES.filter(f => f.kind === id).length; return <label key={id} className="flex cursor-pointer items-center gap-3 px-3.5 py-2 text-ui hover:bg-accent/60">
      <input type="checkbox" className="size-3.5 accent-foreground" checked={kinds.includes(id)} onChange={() => setKinds(list => list.includes(id) ? list.filter(k => k !== id) : [...list, id])} />
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1"><span className="block font-medium">{label}</span><span className="block text-pretty text-muted-foreground">{read}</span></span><span className="text-muted-foreground tabular-nums">{size}</span></label>; })}</Rows>
    <p className="text-ui text-pretty text-muted-foreground">Uses {count(pages, "page")}. {number(room - pages)} left. The Brain keeps the text and a small preview. The files stay in Spaces.{speech && " Your dictation model writes down speech, so recordings never leave this Mac."}</p>
    <VisibilityField value={visibility} onChange={setVisibility} />
    <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => open(existing ? null : { kind: "add" })}>{existing ? "Cancel" : "Back"}</Button><Button disabled={!kinds.length || pages > room} onClick={save}>{existing ? "Save" : `Add ${count(files, "file")}`}</Button></div>
  </DialogContent>;
}
