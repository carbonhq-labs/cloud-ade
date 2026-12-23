import { useEffect, useRef, useState } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command";

const timezones = [...new Set(["UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? [])])];

export default function TimezoneField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const activeRow = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const query = value.toLowerCase();
  const matches = timezones.filter((zone) => zone.toLowerCase().includes(query));
  const expanded = open && matches.length > 0;
  const activeZone = active === null ? undefined : matches[active];

  const close = () => {
    setOpen(false);
    setActive(null);
  };
  const pick = (zone: string) => {
    onChange(zone);
    close();
  };
  useEffect(() => {
    activeRow.current?.scrollIntoView({ block: "nearest" });
  }, [active, expanded]);

  return (
    <Command loop value={expanded ? activeZone ?? null : null} onValueChange={(zone) => setActive(matches.indexOf(zone))}
      query={value} onQueryChange={(next) => {
        onChange(next);
        setOpen(true);
        setActive(null);
      }}>
    <Popover open={expanded} onOpenChange={(next, details) => {
        if (next) setOpen(true);
        else if (details.event?.target === inputRef.current && details.reason !== "escape-key") details.cancel();
        else close();
      }}>
      <PopoverAnchor render={<CommandInput
          render={<Input />}
          ref={inputRef}
          aria-label="Timezone"
          aria-expanded={expanded}
          lit={expanded && !!activeZone}
          required
          onFocus={() => setOpen(true)}
          onBlur={close}
          onKeyDown={(event) => {
            if (open || !matches.length || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
            event.preventDefault();
            setOpen(true);
            setActive(event.key === "ArrowDown" ? 0 : matches.length - 1);
          }}
        />} />
      <PopoverContent
          sideOffset={4}
          collisionPadding={8}
          initialFocus="none"
          finalFocus="none"
          className="[--list-height:var(--available-height)] z-50 w-(--anchor-width) max-w-(--available-width) overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 backdrop-blur-xl"
        >
          <CommandList aria-label="Timezones" className="max-h-[min(15rem,var(--list-height))] overflow-y-auto p-1">
            {matches.map((zone, index) => (
              <CommandItem
                key={zone}
                value={zone}
                ref={active === index ? activeRow : undefined}
                aria-checked={zone === value}
                data-active={active === index || undefined}
                className="cursor-default rounded-md px-2 py-1 text-ui break-words select-none hover:bg-accent hover:text-accent-foreground data-active:bg-accent data-active:text-accent-foreground"
                onSelect={() => pick(zone)}
              >
                {zone}
              </CommandItem>
            ))}
          </CommandList>
        </PopoverContent>
    </Popover>
    </Command>
  );
}
