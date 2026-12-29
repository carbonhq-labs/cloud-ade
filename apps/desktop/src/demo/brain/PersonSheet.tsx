import { Mail, MessageSquare } from "./icons";

import ProfileAvatar from "@/components/profile/ProfileAvatar";
import { Button } from "@/components/ui/button";
import { SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { PrivateMark, Rows } from "./parts";
import { useBrain } from "./store";

export default function PersonSheet({ id }: { id: string }) {
  const { people, atoms, set, compose, say } = useBrain();
  const person = people.find(p => p.id === id);
  if (!person) return null;
  const boss = people.find(p => p.id === person.reportsTo);
  const owned = atoms.filter(a => a.owner === id);
  const facts: [string, string][] = [["Company", person.company], ["Role", person.role], ["Last contact", person.last], ["Known by", person.knows.join(", ")], ...(boss ? [["Reports to", boss.name] as [string, string]] : []), ...(owned.length ? [["Atoms", owned.map(a => a.name).join(", ")] as [string, string]] : [])];
  return <SheetContent className="w-[min(100%,26rem)]">
    <div className="flex items-center gap-3 px-5 pt-5 pr-14 pb-4"><ProfileAvatar name={person.name} avatar={null} size={44} /><div className="min-w-0"><SheetTitle>{person.name}</SheetTitle><SheetDescription>{person.group}</SheetDescription></div></div>
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 pb-6 text-ui"><p className="text-pretty">{person.about}</p>
      <Rows>{facts.map(([label, value]) => <div key={label} className="flex justify-between gap-4 px-3.5 py-2.5"><span className="shrink-0 text-muted-foreground">{label}</span><span className="text-right">{value}</span></div>)}</Rows>
      {person.email && <Rows><div className="flex items-center gap-2 px-3.5 py-2.5"><Mail aria-hidden className="size-4 text-muted-foreground" /><span className="min-w-0 flex-1 truncate">{person.email}</span>{person.private && <PrivateMark />}</div>
        <div className="flex items-center gap-3 px-3.5 py-2.5"><p className="min-w-0 flex-1 text-muted-foreground">{person.private ? "From your mail. Only you see it." : "Shared with the workspace."}</p><Button size="sm" variant="ghost" onClick={() => { set(s => ({ people: s.people.map(p => p.id === id ? { ...p, private: !p.private } : p) })); say(person.private ? "Shared with the workspace." : "Only you see it again."); }}>{person.private ? "Share" : "Stop sharing"}</Button></div></Rows>}
    </div>
    <div className="border-t border-border px-5 py-3"><Button className="w-full" onClick={() => compose(`What should I know about ${person.name} before I write to them?`)}><MessageSquare />Start a thread</Button></div>
  </SheetContent>;
}
