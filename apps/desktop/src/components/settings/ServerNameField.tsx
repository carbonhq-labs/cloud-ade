import { useTranslate } from "@/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function ServerNameField({
  label,
  initial,
  action,
  placeholder,
  onCommit,
  onCancel,
}: {
  label: string;
  initial: string;
  action: string;
  placeholder: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const tr = useTranslate();
  const [value, setValue] = useState(initial);
  const field = useRef<HTMLInputElement>(null);

  // Wait for the dialog and its trigger to finish restoring focus.
  useEffect(() => {
    const frame = requestAnimationFrame(() => field.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div className="flex items-center gap-2">
      <Input
        ref={field}
        autoFocus
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
            return;
          }
          if (e.key !== "Enter") return;
          e.preventDefault();
          onCommit(value);
        }}
        className="flex-1 text-ui"
      />
      <Button variant="ghost" onClick={onCancel} className="text-ui">
        {tr("Cancel")}
      </Button>
      <Button onClick={() => onCommit(value)} className="text-ui">
        {action}
      </Button>
    </div>
  );
}
