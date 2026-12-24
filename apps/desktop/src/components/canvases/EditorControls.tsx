import { useRef, useState, type ReactNode } from "react";
import { ChevronDown, Link2 } from "lucide-react";
import { Kbd } from "@/components/ui/kbd";
import { SelectField } from "@/components/ui/select-field";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { localCssValue, resolve, type Token, type TokenKind } from "./document";
import { normalizeToken } from "./importTokens";

export function ToolButton({
  label,
  shortcut,
  children,
  onClick,
  active,
  disabled,
}: {
  label: string;
  shortcut?: string;
  children: ReactNode;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-keyshortcuts={shortcut}
          aria-pressed={active}
          disabled={disabled}
          className="ce-icon"
          onClick={onClick}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}{shortcut && <Kbd>{shortcut}</Kbd>}</TooltipContent>
    </Tooltip>
  );
}

export function Choice({
  label,
  value,
  options,
  mixed,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly string[];
  mixed?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <label className="ce-field">
      <span>{label}</span>
      <SelectField
        label={label}
        value={value}
        placeholder={mixed ? "Mixed" : undefined}
        options={options.map((option) => ({ value: option, label: option }))}
        onChange={onChange}
        size="xs"
        variant="ghost"
        className="flex-1"
      />
    </label>
  );
}

export function Field({
  label,
  value,
  onChange,
  tokens = [],
  kinds = [],
  unit = "",
  placeholder,
  icon,
  presets,
  onDetachMixed,
  allowEmpty = false,
  valid,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  tokens?: Token[];
  kinds?: TokenKind[];
  unit?: string;
  placeholder?: string;
  icon?: ReactNode;
  presets?: { value: string; label: string }[];
  onDetachMixed?: () => void;
  allowEmpty?: boolean;
  valid?: (value: string) => boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const bound = tokens.find((t) => "@" + t.id === value);
  const eligible = tokens.filter((t) => kinds.includes(t.kind));
  const color = kinds.includes("Color");
  const actual = resolve(value, tokens);
  const start = useRef<number | null>(null);
  const number = icon && !bound && !presets ? /^(-?(?:\d+\.?\d*|\.\d+))(px|%|deg)?$/.exec(value) : null;
  const opacity = kinds.includes("Opacity");
  function commit(text: string) {
    let v = text.trim();
    if (opacity) v = normalizeToken("Opacity", v);
    else if (unit && /^-?(?:\d+\.?\d*|\.\d+)$/.test(v)) v += unit;
    if (color && /^[0-9a-f]{3,4}$|^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(v)) v = "#" + v;
    if ((v || allowEmpty) && (!valid || (localCssValue(v) && valid(v)))) onChange(v);
  }
  function offset(delta: number) {
    if (!number) return value;
    const step = kinds.includes("Letter spacing") || (kinds.includes("Line height") && !number[2]) ? 0.1 : 1;
    const base = opacity && !number[2] ? Number(number[1]) * 100 : Number(number[1]);
    const n = Math.round((base + delta * step) * 100) / 100;
    return opacity ? Math.max(0, Math.min(100, n)) + "%" : n + (number[2] ?? "");
  }
  return (
    <div className="ce-field">
      {icon ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className={cn("ce-field-icon", number && "cursor-ew-resize touch-none select-none")} aria-hidden
              onPointerDown={e => {
                if (!number || e.button !== 0 || !e.isPrimary) return;
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                start.current = e.clientX;
              }}
              onPointerMove={e => {
                if (start.current !== null && e.isPrimary) setDraft(offset(e.clientX - start.current));
              }}
              onPointerUp={e => {
                if (start.current !== null && e.isPrimary && start.current !== e.clientX) commit(offset(e.clientX - start.current));
              }}
              onLostPointerCapture={() => { start.current = null; setDraft(null); }}
            >{icon}</span>
          </TooltipTrigger>
          <TooltipContent>{label}{number && " · Drag to adjust"}</TooltipContent>
        </Tooltip>
      ) : <span>{label}</span>}
      {color && (
        <label className="ce-swatch" style={{ backgroundColor: actual }}>
          <input
            type="color"
            aria-label={label + " picker"}
            value={/^#[\da-f]{6}$/i.test(actual) ? actual : "#000000"}
            onChange={(e) => onChange(e.target.value)}
          />
        </label>
      )}
      <input
        aria-label={label}
        placeholder={placeholder}
        value={draft ?? (bound ? bound.name : presets?.find(p => p.value === value)?.label ?? value)}
        onFocus={e => {
          if (presets && !bound) setDraft(value);
          e.currentTarget.select();
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft !== null && draft !== value) commit(draft);
          setDraft(null);
        }}
        onKeyDown={(e) => {
          if (number && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
            e.preventDefault();
            setDraft(null);
            commit(offset((e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1)));
          }
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            e.stopPropagation();
            setDraft(null);
            e.currentTarget.select();
          }
        }}
      />
      {presets && (
        <SelectField
          label={`Choose ${label.toLowerCase()}`}
          value={value}
          options={presets}
          onChange={onChange}
          variant="ghost"
          size="icon-xs"
          className="size-[18px] justify-center p-0"
          triggerContent={<ChevronDown aria-hidden className="size-3.5" />}
        />
      )}
      {!!eligible.length && (
        <SelectField
          label={`Bind ${label} to token`}
          value={onDetachMixed ? null : bound ? "@" + bound.id : ""}
          placeholder="Mixed bindings"
          options={[
            { value: "", label: "Literal value" },
            ...eligible.map((token) => ({ value: "@" + token.id, label: token.name })),
          ]}
          onChange={(next) => {
            setDraft(null);
            if (!next && onDetachMixed) onDetachMixed();
            else onChange(next || actual);
          }}
          variant="ghost"
          size="icon-xs"
          className={cn("size-[21px] justify-center p-0", (bound || onDetachMixed) && "text-accent-mention")}
          triggerContent={<Link2 aria-hidden className="size-3.5" />}
        />
      )}
    </div>
  );
}
