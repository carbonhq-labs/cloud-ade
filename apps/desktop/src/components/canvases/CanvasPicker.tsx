import { FolderPlus } from "lucide-react";

import { ChevronDownOutline12 } from "@/components/icons/nucleo";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTranslate } from "@/lib/i18n";

export default function CanvasPicker({ label, options, value, onChange, filter = false, onAttach }: {
  label: string;
  options: { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
  filter?: boolean;
  onAttach?: () => void;
}) {
  const tr = useTranslate();
  const selected = options.find((option) => option.value === value)?.label;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant={filter ? "ghost" : "secondary"} size="sm"
          aria-label={`${label}: ${selected ?? ""}`}
          className={filter
            ? "min-w-0 max-w-full justify-start gap-1 px-1.5 text-ui font-normal text-muted-foreground"
            : "w-full min-w-0 justify-between text-ui font-normal"}>
          <span className="truncate">{selected}</span>
          <ChevronDownOutline12 className="size-3 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label={label} className="min-w-52">
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value} textValue={option.label} className="text-ui">
              <span className="truncate">{option.label}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {onAttach && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onAttach} className="text-ui">
              <FolderPlus />{tr("Attach project…")}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
