import { useTranslate, translate } from "@/lib/i18n";
import { useMemo, useState, type ReactNode } from "react";
import { Check, ChevronDown, FolderGit2 } from "lucide-react";
import { Popover } from "radix-ui";
import { initial } from "@/lib/shorten";
import { selectWorkspace, type Overview, type Workspace } from "@/lib/workspaceCloud";
import { SelectField } from "@/components/ui/select-field";
import { OrganizationTasks } from "../OrganizationTasks";
import type { Entry, Option } from "./data";
import { day, defaults, shift, summarize, type Filters, type Range } from "./report";
import { Calendar, Chart, Choice, Heatmap, Summary } from "./Charts";
import { useActivity } from "./useActivity";
import "./activity.css";

export default function Activity({ w, overview }: { w: Workspace; overview: Overview }) {
  const tr = useTranslate();
  const { items, entries, errors, loading, retry } = useActivity(w, overview);
  return <>
    {overview.workspaces.length > 1 && <div className="px-4"><SelectField label={tr("Workspace")} value={w.id} size="sm"
      options={overview.workspaces.map(item => ({ value: item.id, label: item.name }))} onChange={selectWorkspace} /></div>}
    <Dashboard items={items} entries={entries} members={w.members} reviews={!!overview.codeReviews} notice={
      loading ? "Loading activity…" : errors.length ? <>{errors.join(" and ")} {tr("activity may be incomplete.")} <button onClick={retry}>{tr("Retry")}</button></>
        : !overview.activityReport ? "Update Carbon Cloud to include organization activity." : null
    } />
    {overview.privateTasks && <OrganizationTasks w={w} overview={overview} />}
  </>;
}

function Avatar({ item, member }: { item?: Option; member: boolean }) {
  if (member) return <span aria-hidden className="activity-avatar">{initial(item?.name ?? "").toUpperCase() || "?"}</span>;
  if (item?.icon?.startsWith("data:image/")) return <img alt="" className="size-4 rounded" src={item.icon} />;
  return <FolderGit2 aria-hidden size={15} />;
}

function Picker({ member = false, options, value, pick }: {
  member?: boolean; options: Option[]; value: string[]; pick: (value: string[]) => void;
}) {
  const tr = useTranslate();
  const [query, search] = useState("");
  const name = member ? "Member" : "Project";
  const all = member ? "Everyone" : "All projects";
  const selected = options.filter(o => value.includes(o.id));
  const label = !selected.length ? all : selected.length === 1 ? selected[0].name : selected.length + " " + name.toLowerCase() + "s";
  const filtered = options.filter(o => o.name.toLowerCase().includes(query.trim().toLowerCase()));
  function option(item?: Option) {
    const checked = item ? value.includes(item.id) : !value.length;
    return <button key={item?.id ?? "all"} type="button" role="checkbox" aria-checked={checked}
      onClick={() => pick(!item ? [] : checked ? value.filter(v => v !== item.id) : [...value, item.id])}>
      <span className="activity-check">{checked && <Check size={12} />}</span>
      <Avatar item={item ?? options[0]} member={member} />
      <span className="truncate">{item?.name ?? all}</span>
      {!item && <span className="ml-auto text-muted-foreground">{options.length}</span>}
    </button>;
  }
  return <Popover.Root onOpenChange={() => search("")}>
    <Popover.Trigger className="activity-picker"><span>{name}</span>
      <Avatar member={member} item={selected[0] ?? options[0]} /><span className="truncate">{label}</span><ChevronDown size={11} />
    </Popover.Trigger>
    <Popover.Portal><Popover.Content className="activity-menu" align="end" sideOffset={4} collisionPadding={10} aria-label={name + "s"}>
      <input type="search" aria-label={(tr("Filter") + " ") + name.toLowerCase() + "s"} placeholder={(tr("Filter") + " ") + name.toLowerCase() + "s"}
        value={query} onChange={e => search(e.target.value)}
        onKeyDown={e => {
          if (e.key === "Enter" && filtered.length === 1) {
            e.preventDefault();
            const id = filtered[0].id;
            pick(value.includes(id) ? value.filter(v => v !== id) : [...value, id]);
          }
        }} />
      <div>{option()}<p>{name}s</p>{filtered.map(option)}{!filtered.length && <p>{tr("No matches")}</p>}</div>
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}

const ranges: Range[] = ["24h","7d","30d","90d"];
function Dates({ filters, now, apply }: { filters: Filters; now: number; apply: (patch: Partial<Filters>) => void }) {
  const tr = useTranslate();
  const [open, setOpen] = useState(false);
  return <div className="activity-dates" role="group" aria-label={tr("Period")}>
    {ranges.map(range => <button key={range} aria-pressed={range === filters.range} onClick={() => apply({ range })}>{range}</button>)}
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger aria-pressed={filters.range === "Custom"}>{filters.range === "Custom" ? filters.from + " – " + filters.to : tr("Custom")}</Popover.Trigger>
      <Popover.Portal><Popover.Content className="activity-menu" align="start" sideOffset={4} aria-label={tr("Custom dates")}>
        <form onSubmit={event => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const from = String(form.get("from")), to = String(form.get("to"));
          if (from > to) {
            const field = event.currentTarget.querySelector<HTMLInputElement>("[name=to]")!;
            field.setCustomValidity(translate("Choose an end date on or after the start."));
            field.reportValidity();
            return;
          }
          apply({ from, to, range: "Custom" });
          setOpen(false);
        }} onInput={e => e.currentTarget.querySelector<HTMLInputElement>("[name=to]")!.setCustomValidity("")}>
          {(["from","to"] as const).map(key => <label key={key}>{key === "from" ? tr("From") : tr("To")}
            <input name={key} type="date" defaultValue={filters[key]} min={day(shift(now,-364))} max={day(now)} required />
          </label>)}
          <button type="submit">{tr("Apply")}</button>
        </form>
      </Popover.Content></Popover.Portal>
    </Popover.Root>
  </div>;
}

export function Dashboard({ items, members, entries, reviews, notice }: {
  items: Option[]; members: Option[]; entries: Entry[]; reviews: boolean; notice?: ReactNode;
}) {
  const tr = useTranslate();
  const now = useMemo(() => Date.now(), [entries]);
  const [filters, set] = useState(() => defaults(now));
  const apply = (patch: Partial<Filters>) => set(prev => ({ ...prev, ...patch }));
  const report = useMemo(() => summarize(entries, filters, now), [entries, filters, now]);
  const names = new Map(members.map(m => [m.id, m.name]));
  return <div className="activity">
    <div className="activity-filters">
      <Dates filters={filters} apply={apply} now={now} />
      <div>
        <Choice label="Source" options={["All","Cloud","Local"]} value={filters.source} pick={source => apply({ source })} />
        <Picker options={items} value={filters.projects} pick={projects => apply({ projects })} />
        <Picker member options={members} value={filters.members} pick={members => apply({ members })} />
      </div>
      {notice && <p role="status">{notice}</p>}
    </div>
    <Summary report={report} reviews={reviews} />
    <Calendar annual={report.annual} />
    <Chart title={tr("Pull requests merged with Carbon vs without")} report={report} names={names} kind="pulls" />
    <Chart title={tr("Feedback loops")} report={report} names={names} kind="loops" />
    <Chart title={tr("Agent hours")} report={report} names={names} kind="hours" />
    <Heatmap heat={report.heat} />
  </div>;
}
