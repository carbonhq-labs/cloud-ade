import { useState } from "react";
import { Check, Inbox } from "./icons";

import { Button } from "@/components/ui/button";
import { AREAS, type Fact, type Review as Entry } from "./data";
import { Card, Chip, Empty, Page, TextArea } from "./parts";
import { useBrain } from "./store";

const KIND = { held: { tone: "new", label: "New" }, conflict: { tone: "warn", label: "Sources disagree" }, stale: { tone: "off", label: "Source is gone" } } as const;

function Waiting({ entry }: { entry: Entry }) {
  const { reviews, facts, owner, set, say, record } = useBrain();
  const [text, setText] = useState<string | null>(null);
  const area = AREAS.find(a => a.id === entry.area)!;
  const close = (message: string, fact?: string) => {
    const before = { reviews, facts };
    const added: Fact[] = fact ? [{ id: crypto.randomUUID(), area: entry.area, section: entry.section, text: fact, itemId: entry.kind === "conflict" ? "i-pricing" : "", quote: "", date: "Today", edited: "You", isNew: true, from: entry.kind === "conflict" ? undefined : entry.from }] : [];
    const replaced = entry.kind === "conflict" && fact ? facts.filter(f => f.id !== "f4") : facts;
    set({ reviews: reviews.filter(r => r.id !== entry.id), facts: [...replaced, ...added] });
    record(fact ? `kept “${fact}”` : "dropped a suggestion");
    say(message, () => set(before));
  };
  const head = <div className="flex flex-wrap items-center gap-2 text-ui"><Chip tone={KIND[entry.kind].tone}>{KIND[entry.kind].label}</Chip><span className="text-muted-foreground">{area.label}, {entry.section}</span><span className="ml-auto text-muted-foreground">{entry.date}</span></div>;
  if (entry.kind === "conflict") return <Card className="grid gap-3 p-4">{head}<h2 className="text-base font-medium">{entry.question}</h2>
    <div className="grid gap-2 @2xl:grid-cols-2">{entry.options.map(option => <div key={option.text} className="flex flex-col gap-2 rounded-lg border border-hairline-strong p-3 text-ui"><p className="font-medium">{option.text}</p><p className="text-pretty text-muted-foreground">“{option.quote}”</p><p className="text-xs text-muted-foreground">{option.from} · {option.date}</p>{owner && <Button size="sm" variant="outline" className="mt-auto self-start" onClick={() => close(`Kept “${option.text}” The other version won’t come back.`, option.text)}><Check />This one is right</Button>}</div>)}</div></Card>;
  return <Card className="grid gap-3 p-4">{head}
    {text === null ? <p className="text-base font-medium text-pretty">{entry.text}</p> : <TextArea autoFocus aria-label="Fact" className="min-h-16" value={text} onChange={e => setText(e.target.value)} />}
    <div className="grid gap-0.5 text-ui text-muted-foreground">{entry.kind === "held" && entry.quote && <p className="text-pretty">“{entry.quote}”</p>}<p>{entry.from}. {entry.why}</p></div>
    {owner && <div className="flex flex-wrap gap-2">{text === null ? <><Button size="sm" onClick={() => close("Kept. Agents can use it now.", entry.text)}><Check />Keep</Button><Button size="sm" variant="outline" onClick={() => setText(entry.text)}>Edit</Button><Button size="sm" variant="ghost" onClick={() => close("Dropped. No agent ever read it.")}>Drop</Button></>
      : <><Button size="sm" disabled={!text.trim()} onClick={() => close("Kept in your words.", text.trim())}>Save and keep</Button><Button size="sm" variant="ghost" onClick={() => setText(null)}>Cancel</Button></>}</div>}
  </Card>;
}

export default function Review() {
  const { reviews, owner } = useBrain();
  return <Page icon={<Inbox />} title="To review" description={owner ? "Things the Brain isn’t sure about. Agents don’t read them until you decide." : "Owners decide on these. Agents don’t read them until then."}>
    {reviews.length === 0 ? <Empty icon={Check} title="Nothing is waiting">Doubtful facts, conflicts and facts whose source is gone will wait here.</Empty> : <div className="flex max-w-3xl flex-col gap-3">{reviews.map(entry => <Waiting key={entry.id} entry={entry} />)}</div>}
  </Page>;
}
