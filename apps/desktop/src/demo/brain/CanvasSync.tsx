import { useState } from "react";

import ProfileIcon from "@/components/ProfileIcon";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { projectAppearance } from "@/lib/projectAppearance";
import { BOARDS, boardsIn, CANVASES, follow } from "./canvases";
import { count, number, PROJECTS, type Source, type Visibility } from "./data";
import { Card, VisibilityField } from "./parts";
import { held } from "./spaces";
import { useBrain } from "./store";

/// Which projects' canvases the Brain reads. Opens again to change the choice.
export default function CanvasSync() {
  const { sources, items, facts, set, open, go, say, record, left } = useBrain();
  const existing = sources.find(s => s.id === CANVASES);
  const [projects, setProjects] = useState<string[]>(existing?.projects ?? PROJECTS.map(p => p.path));
  const [except, setExcept] = useState<string[]>(existing?.except ?? []);
  const [visibility, setVisibility] = useState<Visibility>(existing?.visibility ?? "me");
  const flip = (list: string[], id: string) => list.includes(id) ? list.filter(x => x !== id) : [...list, id];
  const names = PROJECTS.filter(p => projects.includes(p.path)).map(p => p.name);
  const next: Source = { id: CANVASES, name: "Canvas", kind: "canvases", detail: "", pages: 0, status: "current", updated: "Now", feeds: ["business", "voice", "playbooks"], ...existing, scope: `Designs in ${names.join(" and ")}`, visibility, projects, except };
  const chosen = boardsIn(next).length;
  const kept = follow({ items, facts }, next, existing);
  const { pages } = held(kept.items, CANVASES);
  const room = left + (existing?.pages ?? 0);
  const save = () => {
    const more = pages > next.pages;
    const source: Source = { ...next, detail: count(chosen, "canvas", "canvases"), pages: more ? next.pages : pages, target: more ? pages : undefined, status: more ? "syncing" : "current", updated: more ? "Now" : "Just now" };
    set(s => ({ ...kept, sources: existing ? s.sources.map(x => x.id === CANVASES ? source : x) : [source, ...s.sources] }));
    record(existing ? "changed what the Brain reads in Canvas" : "added Canvas to the Brain");
    go({ at: "source", id: CANVASES });
    say(existing ? "Saved. New canvases follow the new choice." : visibility === "me" ? "Reading Canvas. Only you can find these canvases." : "Reading Canvas. The workspace can find these canvases.");
  };
  const box = "size-3.5 accent-foreground";
  return <DialogContent className="flex max-h-[88dvh] max-w-md flex-col">
    <DialogHeader><DialogTitle>{existing ? "What the Brain reads in Canvas" : "Add Canvas"}</DialogTitle><DialogDescription>New canvases in these projects join by themselves. Untick any you want left out.</DialogDescription></DialogHeader>
    <Card className="min-h-0 divide-y divide-hairline overflow-y-auto">{PROJECTS.map(project => {
      const on = projects.includes(project.path);
      const boards = BOARDS.filter(b => b.project === project.path);
      return <div key={project.path} role="group" aria-label={project.name} className="py-1 text-ui">
        <label className="flex min-h-9 cursor-pointer items-center gap-3 px-3.5"><input type="checkbox" className={box} checked={on} onChange={() => setProjects(list => flip(list, project.path))} />
          <ProfileIcon appearance={projectAppearance(project)} className="size-4 shrink-0" /><span className="min-w-0 flex-1 truncate font-medium">{project.name}</span><span className="text-muted-foreground tabular-nums">{on ? boards.filter(b => !except.includes(b.id)).length : 0} of {boards.length}</span></label>
        {on && boards.map(board => <label key={board.id} className="flex min-h-9 cursor-pointer items-center gap-3 pr-3.5 pl-10 hover:bg-accent/60"><input type="checkbox" className={box} checked={!except.includes(board.id)} onChange={() => setExcept(list => flip(list, board.id))} />
          <span className="min-w-0 flex-1 truncate">{board.name}</span><span className="text-muted-foreground">{board.date}</span></label>)}
      </div>;
    })}</Card>
    <p className="text-ui text-pretty text-muted-foreground">Uses {count(pages, "page")}. {number(room - pages)} left. The Brain keeps the frame names, words and comments, with a small preview. The canvases stay in their projects.</p>
    <VisibilityField value={visibility} onChange={setVisibility} />
    <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => open(existing ? null : { kind: "add" })}>{existing ? "Cancel" : "Back"}</Button><Button disabled={!chosen || pages > room} onClick={save}>{existing ? "Save" : `Add ${count(chosen, "canvas", "canvases")}`}</Button></div>
  </DialogContent>;
}
