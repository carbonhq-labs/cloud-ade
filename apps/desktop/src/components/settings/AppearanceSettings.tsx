import { translate, useTranslate } from "@/lib/i18n";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useRovingGroup } from "../ThemeSwatches";
import { SelectField } from "../ui/select-field";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { useSyncStatus } from "@/hooks/useAppearanceSync";
import { setPalette, useTheme } from "@/hooks/useTheme";
import { colorFields, hex, palette, type ColorField, type Palette } from "@/lib/palettes";
import { hasLightMode, modeFor, resolvedModeFor, THEMES, type ResolvedMode, type ThemeMode } from "@/lib/theme";
import { categories, useChatSize, useDiffColors, useDiffMarkdown, useDiffView, useHiddenFiles, useMarkdownView } from "@/lib/viewPreferences";
import { DEFAULT_FONT_SIZES, FONT_MAX, FONT_MIN, setFontSize, useFontSizes } from "@/lib/fontSize";
import SettingRow from "./SettingRow";
import BackgroundSettings from "./BackgroundSettings";
import "./appearance.css";

const DiffView = lazy(() => import("../chat/DiffView"));
const sample = "export function add(a: number, b: number) {\n  return a - b;\n}\n";
const compact = sample.replace("a: number, b: number", "a, b");
const splitExample = { path: "example.ts", oldText: compact, newText: compact.replace(" - ", " + ") };
const example = { path: "example.ts", oldText: sample, newText: sample.replace(" - ", " + ") };
const modes: ThemeMode[] = ["system", "light", "dark"];

function Preview({ colors }: { colors: Palette }) {
  return <span aria-hidden className="palette-window" style={{ background: colors.background, color: colors.foreground }}>
    <span style={{ backgroundColor: colors.card }}>
      <i/><i/><i/><b><i style={{ background: colors.accent }}/></b>
    </span>
  </span>;
}

function Mode() {
  const tr = useTranslate();
  const { theme, mode, setMode, copies, custom } = useTheme();
  const index = modes.indexOf(modeFor(theme, mode));
  const { refs, onKeyDown } = useRovingGroup(3, index, i => setMode(modes[i]));
  const darkOnly = !hasLightMode(theme);
  const sync = useSyncStatus();
  return <div className="settings-card settings-rows" data-setting="Appearance">
    <SettingRow asGroup id="appearance-mode" label="Mode" description={darkOnly && tr("This theme is dark only.")}>
      <div className="appearance-modes" role="radiogroup" aria-labelledby="appearance-mode" onKeyDown={darkOnly ? undefined : onKeyDown}>
        {modes.map((item, i) => {
          const label = item[0].toUpperCase() + item.slice(1);
          return <Tooltip key={item}><TooltipTrigger asChild>
            <button type="button" ref={el => { refs.current[i] = el; }} role="radio" aria-label={label}
              disabled={darkOnly && item !== "dark"} aria-checked={i === index} tabIndex={i === index ? 0 : -1}
              onClick={() => setMode(item)}>
              <span className="palette-preview">
                {item !== "dark" && <Preview colors={palette(theme, "light", custom ? copies : undefined)} />}
                {item !== "light" && <Preview colors={palette(theme, "dark", custom ? copies : undefined)} />}
              </span>
            </button>
          </TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>;
        })}
      </div>
    </SettingRow>
    <SettingRow asGroup id="appearance-sync" label="Appearance sync"
      description={sync.error || (sync.enabled ? tr("Changes apply across your devices") : sync.owner ? tr("Changes apply only to this device") : tr("Sign in to sync changes across your devices"))}>
      <SelectField label={tr("Appearance sync")} disabled={!sync.owner} value={sync.enabled ? "synced" : "local"}
        options={[{ value: "synced", label: tr("Synced") }, { value: "local", label: tr("This device") }]}
        onChange={value => sync.enable(value === "synced")} />
    </SettingRow>
  </div>;
}

function Themes() {
  const tr = useTranslate();
  const { theme, mode, copies, custom } = useTheme();
  const choices = [...THEMES.map(t => ({ ...t, custom: false })),
    ...THEMES.filter(t => copies[t.id]).map(t => ({ ...t, label: t.label + " copy", custom: true }))];
  const index = choices.findIndex(t => t.id === theme && t.custom === custom);
  const pick = (i: number) => setPalette({ name: choices[i].id, custom: choices[i].custom });
  const { refs, onKeyDown } = useRovingGroup(choices.length, index, pick);
  const label = choices[index].label;
  function reset() {
    const next = { ...copies };
    delete next[theme];
    setPalette({ copies: next, custom: false });
  }
  return <section className="settings-section" data-setting="Theme">
    <header>
      <h2 id="theme-list">{tr("Theme")}</h2>
      <div className="flex items-center justify-between gap-2 text-muted-foreground">
        <p>{custom ? (tr("Editing") + " ") + label : copies[theme] ? (tr("Edits apply to your copy of") + " ") + label : (tr("Editing creates your own copy of") + " ") + label}</p>
        {custom && <button className="hover:text-foreground" onClick={reset}>{tr("Reset")}</button>}
      </div>
    </header>
    <div role="radiogroup" aria-labelledby="theme-list" className="settings-card appearance-themes" onKeyDown={onKeyDown}>
      {choices.map((t, i) => <button key={t.id + t.custom} type="button" role="radio"
        aria-checked={i === index} tabIndex={i === index ? 0 : -1} onClick={() => pick(i)}
        ref={el => { refs.current[i] = el; }}>
        <span className="palette-preview">
          <Preview colors={palette(t.id, resolvedModeFor(t.id, mode), t.custom ? copies : undefined)}/>
        </span>
        {t.label}
      </button>)}
    </div>
  </section>;
}

function ColorRow({ field, value, edit }: { field: ColorField; value: string; edit: (value: string) => void }) {
  const [draft, setDraft] = useState<string>();
  const label = colorFields[field];
  const id = "color-" + field;
  function commit() {
    if (draft && hex.test(draft) && draft.toLowerCase() !== value) edit(draft.toLowerCase());
    setDraft(undefined);
  }
  return <SettingRow id={id} label={label}>
    <label className="appearance-swatch">
      <span style={{ background: value }}/>
      <input type="color" aria-label={(translate("Pick") + " ") + label.toLowerCase()} value={value}
        onChange={event => edit(event.target.value)} />
    </label>
    <input id={id} className="appearance-hex" value={draft ?? value} spellCheck={false}
      aria-invalid={draft !== undefined && !hex.test(draft)}
      onChange={event => setDraft(event.target.value.trim())} onBlur={commit}
      onKeyDown={event => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") { event.stopPropagation(); setDraft(undefined); }
      }}/>
  </SettingRow>;
}

function Colors() {
  const tr = useTranslate();
  const { theme, resolvedMode, copies, custom } = useTheme();
  const [mode, setMode] = useState<ResolvedMode>(resolvedMode);
  const [expanded, setExpanded] = useState(false);
  const colors = palette(theme, mode, custom ? copies : undefined);
  function edit(field: ColorField, value: string) {
    const copy = copies[theme];
    setPalette({ custom: true, copies: { ...copies, [theme]: {
      ...copy, [mode]: { ...copy?.[mode], [field]: value },
    } } });
  }
  const rows = (Object.keys(colorFields) as ColorField[]).map(field =>
    <ColorRow key={mode + field} field={field} value={colors[field]} edit={value => edit(field, value)} />);
  return <section className="settings-section" data-setting="Colors">
    <header className="flex items-center justify-between">
      <h2>{tr("Colors")}</h2>
      <div className="appearance-toggle" role="group" aria-label={tr("Edit colors")}>
        {(["light", "dark"] as const).map(item => <button key={item} aria-pressed={mode === item}
          disabled={!hasLightMode(theme) && item === "light"} onClick={() => setMode(item)}>{item === "dark" ? tr("Dark") : tr("Light")}</button>)}
      </div>
    </header>
    <div className="settings-card settings-rows">{rows.slice(0, 3)}</div>
    <button className="appearance-advanced" data-setting="Advanced colors" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {tr("Advanced colors")} {expanded ? <ChevronDown/> : <ChevronRight/>}
    </button>
    {expanded && <div className="settings-card settings-rows">{rows.slice(3)}</div>}
  </section>;
}

export function Choice<T extends string | number>({ label, description, value, options, onChange }: {
  label: string; description?: string; value: T; options: [T, string][]; onChange: (value: T) => void;
}) {
  return <SettingRow asGroup id={label.toLowerCase().replaceAll(" ", "-")} label={label} description={description}>
    <SelectField label={label} value={value} onChange={onChange} options={options.map(([value, label]) => ({ value, label }))}/>
  </SettingRow>;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return <section className="settings-section" data-setting={title}>
    <h2>{translate(title)}</h2><div className="settings-card settings-rows">{children}</div>
  </section>;
}

function Display() {
  const tr = useTranslate();
  const [chat, setChat] = useChatSize();
  const { code } = useFontSizes();
  const [diff, setDiff] = useDiffView();
  const [colors, setColors] = useDiffColors();
  const [markdown, setMarkdown] = useDiffMarkdown();
  const [hidden, setHidden] = useHiddenFiles();
  return <>
    <Group title="Chat">
      <Choice label="Chat text size" value={chat} onChange={setChat}
        description={tr("Text size in conversations, their code blocks, and the message box")}
        options={[[-2, "Small"], [0, "Default"], [2, "Large"], [4, "Larger"], [6, "Largest"]]} />
    </Group>
    <div className="grid min-w-0 gap-3">
      <Group title="Code">
        <Choice label="Code font size" value={code} onChange={value => setFontSize("code", value)}
          description={tr("Text size in diffs, files, the terminal, and chat code at the default chat text size")}
          options={Array.from({ length: FONT_MAX - FONT_MIN + 1 }, (_, i) => {
            const size = FONT_MIN + i;
            return [size, size === DEFAULT_FONT_SIZES.code ? "Default" : size + " px"];
          })} />
        <Choice label="Diff view" description={tr("How code changes render in threads")} value={diff} onChange={setDiff}
          options={[["unified", "Unified"], ["split", "Split"]]} />
        <Choice label="Diff colors" description={tr("Blue/orange is the accessible alternative for red-green color blindness")}
          value={colors} onChange={setColors} options={[["standard", "Red/green"], ["accessible", "Blue/orange"]]} />
        <Choice label="Markdown view" description={tr("How markdown files open in pull requests and thread diffs")}
          value={markdown} onChange={setMarkdown} options={[["preview", "Preview"], ["source", "Source"]]} />
      </Group>
      <Suspense fallback={null}><DiffView sides={diff === "split" ? splitExample : example} className="appearance-diff" /></Suspense>
    </div>
    <Group title="Hidden files">
      <SettingRow asGroup id="hidden-files" label="Hidden in pull requests" description={tr("Greyed out and left out of the line count")}>
        <DropdownMenu>
          <DropdownMenuTrigger className="appearance-hidden" aria-labelledby="hidden-files">
            <span className="truncate">{hidden.join(", ") || tr("None")}</span><ChevronDown/>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {categories.map(category => <DropdownMenuCheckboxItem key={category} checked={hidden.includes(category)}
              onSelect={event => event.preventDefault()} onCheckedChange={checked =>
                setHidden(categories.filter(item => item === category ? checked : hidden.includes(item)))}>
              {category}
            </DropdownMenuCheckboxItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      </SettingRow>
    </Group>
  </>;
}

export default function AppearanceSettings() {
  const tr = useTranslate();
  const { theme, resolvedMode } = useTheme();
  const [page, setPage] = useMarkdownView();
  return <>
    <Mode />
    <Themes />
    <Colors key={theme + resolvedMode} />
    <BackgroundSettings />
    <Display />
    <Group title="Spaces">
      <Choice label="Markdown pages" description={tr("How Markdown pages open in Spaces")} value={page} onChange={setPage}
        options={[["rich", "Editor"], ["source", "Source"], ["preview", "Preview"]]} />
    </Group>
  </>;
}
