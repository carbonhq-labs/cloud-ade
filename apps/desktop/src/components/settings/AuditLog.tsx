import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Building2, Cpu, Inbox, Search, SlidersVertical } from "lucide-react";
import { Popover } from "radix-ui";
import Avatar from "@/components/Avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { relativeTime } from "@/lib/format";
import { request, selectWorkspace, type Overview, type Workspace } from "@/lib/workspaceCloud";
import SettingsHeaderAction from "./headerAction";

const icons = { organization: Building2, project: Inbox, model: Cpu };
type Entry = {
  id: string; created: number; actor: string; action: string; subject?: string; kind?: keyof typeof icons;
};
const defaults = { actor: "", action: "", days: 0, order: "newest" };
const ranges = [
  { value: 0, label: "All time" }, { value: 1, label: "Last 24 hours" },
  { value: 7, label: "Last 7 days" }, { value: 30, label: "Last 30 days" },
];
const ordering = [{ value: "newest", label: "Newest first" }, { value: "oldest", label: "Oldest first" }];

export default function AuditLog({ w, overview }: { w: Workspace; overview: Overview }) {
  const [events, setEvents] = useState<Entry[]>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState(defaults);
  const [now, setNow] = useState(Date.now);
  const allowed = !!w.plan && (w.owner || !!w.admin);
  useEffect(() => {
    if (!allowed) return;
    let live = true;
    setError(false);
    request<Entry[]>("activity", { workspace: w.id }).then(rows => {
      if (live) setEvents(rows);
    }).catch(() => {
      if (!live) return;
      setEvents(undefined);
      setError(true);
    });
    return () => { live = false; };
  }, [w, allowed, attempt]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);

  if (!allowed) return null;
  const members = new Map(w.members.map(m => [m.id, m]));
  const name = (id: string) => {
    const member = members.get(id);
    return member?.name || member?.email || (id === "polar" ? "Polar" : "Former member");
  };
  const actors = [...new Set(events?.map(e => e.actor))].map(value => ({ value, label: name(value) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const actions = [...new Set(events?.map(e => e.action))].sort().map(value => ({ value, label: value }));
  const ascending = filters.order === "oldest";
  const Arrow = ascending ? ArrowUp : ArrowDown;
  const filtered = filters.actor || filters.action || filters.days || ascending;
  const term = query.trim().toLowerCase();
  const rows = events?.filter(e =>
    (!filters.actor || e.actor === filters.actor) && (!filters.action || e.action === filters.action) &&
    (!filters.days || e.created * 1000 >= now - filters.days * 86400000) &&
    [name(e.actor), members.get(e.actor)?.email, e.subject].some(text => text?.toLowerCase().includes(term))
  ).sort((a, b) => ascending ? a.created - b.created : b.created - a.created);
  const workspaces = overview.workspaces.filter(item => item.plan && (item.owner || item.admin));

  return <section className="audit-log" data-setting="Audit log">
    {workspaces.length > 1 && <SettingsHeaderAction>
      <SelectField label="Workspace" size="sm" value={w.id} className="max-w-60" onChange={selectWorkspace}
        options={workspaces.map(item => ({ value: item.id, label: item.name }))} />
    </SettingsHeaderAction>}
    <div className="mb-4 flex items-center gap-1.5">
      <div className="relative min-w-0 flex-1">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground/50" />
        <Input type="search" data-setting="Search by person or subject" aria-label="Search by person or subject" placeholder="Search by person or subject"
          className="rounded-md pl-8 placeholder:text-muted-foreground/55" value={query} onChange={e => setQuery(e.target.value)} />
      </div>
      <Popover.Root>
        <Tooltip>
          <TooltipTrigger asChild>
            <Popover.Trigger asChild>
              <Button variant="ghost" size="icon" data-setting="Filter and order" aria-label="Filter and order" className={filtered ? "bg-muted" : "text-muted-foreground"}>
                <SlidersVertical className="size-3.5" />
              </Button>
            </Popover.Trigger>
          </TooltipTrigger>
          <TooltipContent>Filter and order</TooltipContent>
        </Tooltip>
        <Popover.Portal>
          <Popover.Content align="end" sideOffset={4} collisionPadding={12} aria-label="Audit log filters"
            className="z-50 grid max-h-(--radix-popover-content-available-height) w-72 max-w-[calc(100vw-24px)] grid-cols-[auto_minmax(0,1fr)] items-center gap-2 overflow-y-auto rounded-xl border border-border bg-popover p-3 text-ui text-popover-foreground shadow-lg backdrop-blur-xl">
            Actor<SelectField label="Actor" size="sm" value={filters.actor} onChange={actor => setFilters({ ...filters, actor })}
              options={[{ value: "", label: "All actors" }, ...actors]} />
            Action<SelectField label="Action" size="sm" value={filters.action} onChange={action => setFilters({ ...filters, action })}
              options={[{ value: "", label: "All actions" }, ...actions]} />
            Date range<SelectField label="Date range" size="sm" value={filters.days} options={ranges}
              onChange={days => setFilters({ ...filters, days })} />
            Order<SelectField label="Order" size="sm" value={filters.order} options={ordering}
              onChange={order => setFilters({ ...filters, order })} />
            <Button className="col-span-2 justify-self-end" variant="ghost" size="sm" disabled={!filtered}
              onClick={() => setFilters(defaults)}>Reset</Button>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
    <div className="overflow-x-auto">
      <table className="w-full min-w-[480px] table-fixed text-left" aria-label="Audit log">
        <colgroup><col className="w-[58px]" /><col className="w-[150px]" /><col className="w-[150px]" /><col /></colgroup>
        <thead><tr>
          <th aria-sort={ascending ? "ascending" : "descending"}>
            <button type="button" className="flex h-8 cursor-pointer items-center gap-0.5 hover:text-foreground"
              onClick={() => setFilters({ ...filters, order: ascending ? "newest" : "oldest" })}>
              When<Arrow aria-hidden className="size-3 text-foreground" />
            </button>
          </th>
          <th>Actor</th><th>Action</th><th>Subject</th>
        </tr></thead>
        <tbody>{rows?.map(event => {
          const actor = name(event.actor);
          const email = members.get(event.actor)?.email;
          const date = new Date(event.created * 1000);
          const Icon = event.kind && icons[event.kind];
          return <tr key={event.id}>
            <td><time dateTime={date.toISOString()} title={date.toLocaleString()}>{relativeTime(date.toISOString())}</time></td>
            <td><div className="flex items-center gap-1.5">
              <Avatar src={null} name={actor} className="size-[18px] rounded-md bg-[#5b4035] text-[10px] text-white" />
              <span className="truncate" title={email ? actor + " · " + email : actor}>{actor}</span>
            </div></td>
            <td className="truncate" title={event.action}>{event.action}</td>
            <td><div className="flex items-center gap-1.5 text-muted-foreground">
              {event.subject && Icon && <Icon aria-hidden className="size-3 shrink-0 opacity-55" />}
              <span className="truncate" title={event.subject}>{event.subject}</span>
            </div></td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    {error ? <div role="alert" className="py-4">Couldn’t load the audit log. <Button variant="outline" size="sm"
      onClick={() => setAttempt(n => n + 1)}>Try again</Button></div> :
      !rows?.length && <p role="status" className="py-6 text-center text-muted-foreground">
        {!events ? "Loading audit log…" : events.length ? "No matching events." : "No events yet."}
      </p>}
    {events?.length === 300 && <p className="mt-4 text-xs text-muted-foreground">Showing results from the 300 most recent events.</p>}
  </section>;
}
