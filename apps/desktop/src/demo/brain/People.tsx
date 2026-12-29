import { useState } from "react";
import { Network, Search, Users } from "./icons";

import ProfileAvatar from "@/components/profile/ProfileAvatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { count, GROUPS, type PersonGroup } from "./data";
import { Empty, Page, RowButton, Rows, Tabs } from "./parts";
import { SavedHere } from "./Area";
import { useBrain } from "./store";

export default function People() {
  const { people, open, go } = useBrain();
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<PersonGroup | "Everyone">("Everyone");
  const matches = people.filter(p => `${p.name} ${p.role} ${p.company}`.toLowerCase().includes(query.trim().toLowerCase()));
  const shown = matches.filter(p => group === "Everyone" || p.group === group);
  return <Page wide icon={<Users />} title="People" description="Everyone we deal with, so an agent knows who someone is before it writes to them." actions={<Button variant="outline" onClick={() => go({ at: "org" })}><Network />Org chart</Button>}>
    <div className="grid items-start gap-x-10 gap-y-8 @4xl:grid-cols-[minmax(0,1fr)_250px]"><div className="flex min-w-0 flex-col gap-4">
      <div className="relative"><Search aria-hidden className="absolute top-2 left-2.5 size-4 text-muted-foreground" /><Input aria-label="Search people" placeholder="Search by name, role or company" className="pl-8" value={query} onChange={e => setQuery(e.target.value)} /></div>
      <Tabs label="Show" value={group} onPick={setGroup} options={(["Everyone", ...GROUPS] as const).map(value => ({ value, label: value, count: value === "Everyone" ? matches.length : matches.filter(p => p.group === value).length }))} />
      {shown.length === 0 ? <Empty icon={Users} title="No one matches">Try another name, or pick a different group.</Empty>
        : <Rows label={count(shown.length, "contact")}>{shown.map(p => <RowButton key={p.id} onClick={() => open({ kind: "person", id: p.id })}><ProfileAvatar name={p.name} avatar={null} size={30} /><span className="min-w-0 flex-1"><span className="block truncate font-medium">{p.name}</span><span className="block truncate text-muted-foreground">{p.role}, {p.company}</span></span><span className="hidden text-muted-foreground @xl:block">{p.group}</span><span className="w-20 text-right text-muted-foreground">{p.last}</span></RowButton>)}</Rows>}
    </div><SavedHere id="people" /></div>
  </Page>;
}
