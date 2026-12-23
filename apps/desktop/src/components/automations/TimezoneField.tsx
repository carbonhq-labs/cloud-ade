import { useEffect, useId, useRef, useState } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";

const timezones = [...new Set(["UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? [])])];

export default function TimezoneField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const id = useId();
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
    <Popover open={expanded} onOpenChange={(next, details) => {
        if (next) setOpen(true);
        else if (details.event?.target === inputRef.current && details.reason !== "escape-key") details.cancel();
        else close();
      }}>
      <PopoverAnchor render={<Input
          ref={inputRef}
          role="combobox"
          aria-label="Timezone"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={expanded ? id : undefined}
          aria-activedescendant={expanded && activeZone ? `${id}-${active}` : undefined}
          required
          value={value}
          onFocus={() => setOpen(true)}
          onBlur={close}
          onChange={(event) => {
            onChange(event.target.value);
            setOpen(true);
            setActive(null);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            if (matches.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setOpen(true);
              setActive((index) => ((index ?? (step > 0 ? -1 : 0)) + step + matches.length) % matches.length);
            } else if (event.key === "Enter" && expanded && activeZone) {
              event.preventDefault();
              pick(activeZone);
            }
          }}
        />} />
      <PopoverContent
          sideOffset={4}
          collisionPadding={8}
          initialFocus="none"
          finalFocus="none"
          className="[--list-height:var(--available-height)] z-50 w-(--anchor-width) max-w-(--available-width) overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 backdrop-blur-xl"
        >
          <div id={id} role="listbox" aria-label="Timezones" className="max-h-[min(15rem,var(--list-height))] overflow-y-auto p-1">
            {matches.map((zone, index) => (
              <div
                key={zone}
                id={`${id}-${index}`}
                ref={active === index ? activeRow : undefined}
                role="option"
                aria-selected={zone === value}
                data-active={active === index || undefined}
                className="cursor-default rounded-md px-2 py-1 text-ui break-words select-none hover:bg-accent hover:text-accent-foreground data-active:bg-accent data-active:text-accent-foreground"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(zone)}
              >
                {zone}
              </div>
            ))}
          </div>
        </PopoverContent>
    </Popover>
  );
}
