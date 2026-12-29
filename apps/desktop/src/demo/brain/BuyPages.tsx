import { useState } from "react";
import { Minus, Plus } from "./icons";

import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { number } from "./data";
import { useBrain } from "./store";

export default function BuyPages() {
  const { extra, total, set, open, say, record } = useBrain();
  const [packs, setPacks] = useState(1);
  return <DialogContent><DialogHeader><DialogTitle>Buy more pages</DialogTitle><DialogDescription>$10 a month for each 300,000 pages. Stop any time.</DialogDescription></DialogHeader>
    <div className="flex items-center justify-center gap-4 py-2"><Button size="icon" variant="outline" aria-label="Fewer pages" disabled={packs === 1} onClick={() => setPacks(packs - 1)}><Minus /></Button><div className="w-36 text-center" aria-live="polite"><div className="text-xl font-medium tabular-nums">{number(packs * 300_000)}</div><div className="text-ui text-muted-foreground">${packs * 10} a month</div></div><Button size="icon" variant="outline" aria-label="More pages" onClick={() => setPacks(packs + 1)}><Plus /></Button></div>
    <p className="text-ui text-muted-foreground">The plan would hold {number(total + packs * 300_000)} pages. Waiting pages continue by themselves.</p>
    <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => open(null)}>Cancel</Button><Button onClick={() => { set({ extra: extra + packs * 300_000 }); record(`bought ${number(packs * 300_000)} pages`); open(null); say("Added. Waiting pages continue now."); }}>Buy pages</Button></div></DialogContent>;
}
