import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Plus } from "lucide-react";
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export function PullOptions({ field, options, selected, toggle, mark, busy, disabled }: {
  field: "reviewers" | "labels";
  options: string[];
  selected: string[];
  toggle: (name: string) => void;
  mark: (name: string) => ReactNode;
  busy?: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const row = useRef<HTMLDivElement>(null);
  const people = field === "reviewers";
  const visible = selected.slice(0, people ? 5 : 1);
  const remaining = selected.length - visible.length;
  const term = query.trim().toLowerCase();
  const matches = options.filter(name => name.toLowerCase().includes(term));
  const search = "Search " + field;
  const add = "Add " + field;
  useEffect(() => {
    row.current?.scrollIntoView({ block: "nearest" });
  }, [active, query]);

  return <Popover open={open} onOpenChange={next => {
    setOpen(next);
    setQuery("");
    setActive(-1);
  }}>
    <PopoverTrigger disabled={disabled} className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 hover:bg-muted aria-expanded:bg-muted [&>svg]:size-3" aria-label={selected.length ? "Edit " + field + ", " + selected.join(", ") : add}>
      {selected.length ? <>
        <span className="flex h-[18px] shrink-0 items-center -space-x-1 *:not-first:ring-1 *:ring-background">
          {visible.map(name => <span key={name} className="inline-flex rounded-full">{mark(name)}</span>)}
        </span>
        {visible.length === 1 && <span className="truncate">{selected[0]}</span>}
        {remaining > 0 && <span className="text-muted-foreground">+{remaining}</span>}
      </> : <><Plus />{add}</>}
    </PopoverTrigger>
    <PopoverContent align="start" sideOffset={4} collisionPadding={8} aria-label={add}
        style={{ width: people ? 288 : 320 }}
        className="z-50 flex max-h-(--available-height) max-w-(--available-width) flex-col overflow-hidden rounded-2xl bg-popover text-ui text-popover-foreground shadow-lg ring-1 ring-foreground/10 backdrop-blur-xl">
        <Command loop value={matches[active] ?? null} onValueChange={name => { if (!busy) setActive(matches.indexOf(name)); }}
          query={query} onQueryChange={next => { setQuery(next); setActive(next.trim() ? 0 : -1); }}>
        <CommandInput aria-label={search} placeholder={search} lit={!busy && !!matches[active]}
          className="h-[37px] w-full shrink-0 border-b border-hairline px-3.5 outline-none placeholder:text-muted-foreground/70" />
        <CommandList aria-label={field} aria-multiselectable aria-busy={busy}
          className="scrollbar-overlay max-h-[292px] min-h-0 overflow-y-auto p-1.5">
          {!matches.length ? (
            <div role="status" className="flex h-[60px] items-center justify-center gap-2 text-muted-foreground">
              No {field} found
            </div>
          ) : <>
            {people && <div className="px-2 pb-1 text-xs text-muted-foreground">Reviewers</div>}
            {matches.map((name, i) => (
              <CommandItem key={name} value={name} aria-checked={selected.includes(name)}
                ref={active === i ? row : undefined} onSelect={() => { if (!busy) toggle(name); }}
                className={"flex h-7 cursor-pointer items-center gap-2 rounded-full px-2 select-none" + (active === i ? " bg-foreground/[0.075]" : "")}>
                {mark(name)}{name}
                {selected.includes(name) && <Check className="ml-auto size-3.5" />}
              </CommandItem>
            ))}
          </>}
        </CommandList></Command>
      </PopoverContent>
  </Popover>;
}
