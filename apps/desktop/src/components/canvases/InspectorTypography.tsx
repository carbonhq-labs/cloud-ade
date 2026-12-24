import { useState, type ReactNode } from "react";
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, ArrowUpDown, CaseSensitive, Italic, LetterSpacing, Minus, Strikethrough, Type, Underline } from "lucide-react";
import type { Change } from "./CanvasTheme";
import type { Document, Layer, TokenKind } from "./document";
import { Field } from "./EditorControls";
import { IconButton } from "./PaintRow";
import { editLayer, editLayers } from "./layerEdit";
import { editText, styleRange } from "./textRuns.js";

const rangeKeys = ["color", "fontSize", "fontWeight"];
const families = ["system-ui", "Carbon Sans Variable", "Arial", "Georgia", "Helvetica", "Times New Roman", "Courier New", "serif", "monospace"]
  .map(value => ({ value, label: value === "Carbon Sans Variable" ? "Carbon Sans" : value }));
const weights = ["Thin", "Extra light", "Light", "Regular", "Medium", "Semibold", "Bold", "Extra bold", "Black"]
  .map((label, i) => ({ value: String(100 * (i + 1)), label }));
const align = [
  ["left", "Align text left", <AlignLeft />], ["center", "Center text", <AlignCenter />],
  ["right", "Align text right", <AlignRight />], ["justify", "Justify text", <AlignJustify />],
] as const;
const decoration = [
  ["none", "No decoration", <Minus />], ["underline", "Underline", <Underline />],
  ["line-through", "Strikethrough", <Strikethrough />], ["overline", "Overline", <span className="overline">T</span>],
] as const;
const casing = [
  ["none", "Original case", "Aa"], ["uppercase", "Uppercase", "AA"],
  ["lowercase", "Lowercase", "aa"], ["capitalize", "Capitalize", "Ab"],
] as const;

export function TypographySection({ layers, doc, change }: { layers: Layer[]; doc: Document; change: Change }) {
  const [selection, setSelection] = useState<{ text: string; start: number; end: number }>();
  const [editing, setEditing] = useState(false);
  const layer = layers[0];
  const single = layers.length === 1;
  const update = (fn: (l: Layer) => Layer) => change(d => single ? editLayer(d, layer, fn) : editLayers(d, new Set(layers.map(l => l.id)), fn));
  const range = editing && selection?.text === layer.text && selection.start < selection.end ? selection : undefined;
  const selectedStyle = range ? layer.runs?.find(r => r.start <= range.start && r.end > range.start)?.style : undefined;
  const rangeFor = (key: string) => rangeKeys.includes(key) ? range : undefined;
  const read = (key: string, fallback = "") => {
    const first = layer.style[key] ?? fallback;
    if (rangeFor(key)) return selectedStyle?.[key] ?? first;
    return layers.every(l => (l.style[key] ?? fallback) === first) ? first : undefined;
  };
  const style = (key: string, value: string) => {
    const target = rangeFor(key);
    update(l => target ? { ...l, runs: styleRange(l, target.start, target.end, { [key]: value }) } : { ...l, style: { ...l.style, [key]: value } });
  };
  const field = (key: string, label: string, kind: TokenKind, icon: ReactNode, unit = "", presets?: typeof families) => {
    const value = read(key);
    const mixedBinding = value === undefined && layers.some(l => l.style[key]?.startsWith("@"));
    return <Field label={label} value={value ?? ""} placeholder={value === undefined ? "Mixed" : undefined}
      icon={icon} presets={presets} kinds={[kind]} unit={unit} tokens={rangeFor(key) ? [] : doc.tokens}
      valid={v => CSS.supports(key.replace(/[A-Z]/g, c => "-" + c.toLowerCase()), v)}
      onDetachMixed={mixedBinding ? () => update(l => {
        const token = doc.tokens.find(t => "@" + t.id === l.style[key]);
        return token ? { ...l, style: { ...l.style, [key]: token.value } } : l;
      }) : undefined}
      onChange={v => style(key, v)} />;
  };
  const choices = (key: string, label: string, items: readonly (readonly [string, string, ReactNode])[]) => {
    const value = read(key, items[0][0]);
    return <div className="cs-field">
      <span className="cs-label">{label}{value === undefined && " · Mixed"}</span>
      <div className="cia-seg" role="group" aria-label={label}>
        {items.map(([option, name, icon]) => (
          <IconButton key={option} label={name} aria-pressed={option === value} onClick={() => style(key, option)}>{icon}</IconButton>
        ))}
      </div>
    </div>;
  };
  const slant = read("fontStyle", "normal");
  return (
    <section className="ce-section ce-type">
      <div className="ce-heading">
        <h3>Typography</h3>
        <IconButton label="Italic" aria-pressed={slant === undefined ? "mixed" : slant === "italic"}
          onClick={() => style("fontStyle", slant === "italic" ? "normal" : "italic")}><Italic /></IconButton>
        <IconButton label="Oblique" aria-pressed={slant === "oblique"}
          onClick={() => style("fontStyle", slant === "oblique" ? "normal" : "oblique")}><span className="ce-oblique">A</span></IconButton>
        {single && <IconButton label="Edit text" aria-expanded={editing} aria-pressed={editing}
          onClick={() => { setEditing(!editing); setSelection(undefined); }}><Type /></IconButton>}
      </div>
      {single && editing && <textarea
        autoFocus
        aria-label="Text content"
        value={layer.text}
        onSelect={(e) => {
          const { selectionStart: start, selectionEnd: end } = e.currentTarget;
          setSelection({ text: layer.text, start, end });
        }}
        onChange={(e) => {
          const { value, selectionEnd: caret } = e.currentTarget;
          update(l => editText(l, value, caret, range));
        }}
      />}
      {range && <Field label="Selection color" kinds={["Color"]} value={selectedStyle?.color ?? ""}
        valid={v => CSS.supports("color", v)} onChange={v => style("color", v)} />}
      {field("fontFamily", "Family", "Font family", <Type />, "", families)}
      <div className="cs-pair">
        {field("fontWeight", "Weight", "Font weight", "W", "", weights)}
        {field("fontSize", "Size", "Font size", <CaseSensitive />, "px")}
        {field("lineHeight", "Line height", "Line height", <ArrowUpDown />)}
        {field("letterSpacing", "Tracking", "Letter spacing", <LetterSpacing />, "px")}
      </div>
      {choices("textAlign", "Alignment", align)}
      <div className="cs-pair">
        {choices("textDecoration", "Decoration", decoration)}
        {choices("textTransform", "Case", casing)}
      </div>
    </section>
  );
}
