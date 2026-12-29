import { useState } from "react";
import { Check } from "./icons";

import { StillAtomAvatar } from "@/components/atoms/AtomAvatar";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { Rows } from "./parts";
import { useBrain } from "./store";

/// Picks which of the workspace's Atoms looks after the Brain.
export default function Keeper() {
  const { atoms, people, keeper, set, open, go, say, record } = useBrain();
  const [picked, setPicked] = useState(keeper);
  const atom = atoms.find(a => a.id === picked);
  const save = () => {
    set({ keeper: picked, dialog: null });
    record(atom ? `made ${atom.name} the Brain Atom` : "left the Brain without an Atom");
    say(atom ? `${atom.name} looks after the Brain now.` : "No Atom looks after the Brain. New items wait in Not organized.");
  };
  const row = "flex w-full cursor-pointer items-center gap-3 px-3.5 py-2.5 text-left text-ui outline-none hover:bg-accent/60 has-focus-visible:bg-accent/60";
  return <DialogContent className="flex max-h-[88dvh] max-w-md flex-col">
    <DialogHeader><DialogTitle>Who looks after the Brain?</DialogTitle><DialogDescription>Pick any Atom. It keeps its own job and also files new items, drafts missing facts and watches for conflicts.</DialogDescription></DialogHeader>
    <Rows label="Atoms" className="min-h-0 overflow-y-auto">
      {atoms.map(a => <label key={a.id} className={row}><input type="radio" name="keeper" className="sr-only" checked={picked === a.id} onChange={() => setPicked(a.id)} /><StillAtomAvatar look={a.look} size={28} />
        <span className="min-w-0 flex-1"><span className="block truncate font-medium">{a.name}</span><span className="block truncate text-muted-foreground">{a.role} · {people.find(p => p.id === a.owner)?.name}</span></span><Check aria-hidden className={cn("size-4", picked !== a.id && "invisible")} /></label>)}
      <label className={row}><input type="radio" name="keeper" className="sr-only" checked={!picked} onChange={() => setPicked(null)} /><span className="min-w-0 flex-1"><span className="block font-medium">No one</span><span className="block text-muted-foreground">Agents can still search. New items wait in Not organized.</span></span><Check aria-hidden className={cn("size-4", picked && "invisible")} /></label>
    </Rows>
    <p className="text-ui text-pretty text-muted-foreground">It sees shared items only, and still asks before changing a shared fact.</p>
    <div className="flex items-center gap-2"><Button variant="ghost" onClick={() => go({ at: "market" })}>Find another Atom</Button><Button className="ml-auto" variant="ghost" onClick={() => open(null)}>Cancel</Button><Button disabled={picked === keeper} onClick={save}>{atom ? `Choose ${atom.name}` : "Choose no one"}</Button></div>
  </DialogContent>;
}
