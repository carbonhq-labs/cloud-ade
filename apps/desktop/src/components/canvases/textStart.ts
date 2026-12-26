import { degrees, pixels, resolve, usesFlow, type Document, type Layer } from "./document";
import { ancestorsOf, byId, type Point } from "./sdk/doc";
import { boardDelta, mirrorSigns, turns } from "./sdk/transform";

type Size = { width: number; height: number };
/** Lays out a document no board shows and answers the size of these layers, before any turn. */
export type Sizes = (doc: Document, layers: Layer[]) => ReadonlyMap<string, Size>;

const axes = ["width", "height"] as const;
const sizing = [...axes, "display", "padding", "fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "textTransform"];

/** The side a text grows from, as a share of its width. By its alignment alone, so right-to-left text aligned left grows from its left. */
const sideOf = (l: Layer, tokens: Document["tokens"]) =>
  ({ center: 0.5, right: 1, end: 1 })[resolve(l.style.textAlign, tokens) ?? ""] ?? 0;

const turnOf = ({ style }: Layer) => ({ ...mirrorSigns(style.scale), angle: degrees(style.rotate) });
export const isTurnedText = (l: Layer) => l.kind === "Text" && turns(turnOf(l));

/** Whether a text turns about a center that moves as it grows. An auto layout places its own children, so there it doesn't count. */
function turnsAsItGrows(doc: Document, l: Layer) {
  return isTurnedText(l) &&
    axes.some((axis) => !(pixels(resolve(l.style[axis], doc.tokens)) >= 0)) && !(l.parent && usesFlow(byId(doc).get(l.parent)));
}

/** Where the top of a text's own side is drawn, in its parent's coordinates. */
function startOf(l: Layer, { width, height }: Size, side: number): Point {
  const from = boardDelta(turnOf(l), (side - 0.5) * width, -height / 2);
  return { x: l.x + width / 2 + from.x, y: l.y + height / 2 + from.y };
}

/** The CSS that turns a text about its start instead, drawn where it is now, so the start stays put however the text grows. */
export function heldStart(doc: Document, l: Layer, sizes: Sizes) {
  if (!turnsAsItGrows(doc, l)) return;
  const size = sizes(alone(doc, [l]), [l]).get(l.id)!,
    side = sideOf(l, doc.tokens) * 100,
    start = startOf(l, size, side / 100);
  return { transformOrigin: `${side}% 0`, translate: `calc(${start.x - l.x}px - ${side}%) ${start.y - l.y}px` };
}

/** Whether a text's size depends on the room its frame gives it. */
function needsRoom(l: Layer, tokens: Document["tokens"]) {
  const [width, height, padding] = [...axes, "padding"].map((key) => resolve(l.style[key], tokens) ?? "");
  return !(width === "max-content" || pixels(width) >= 0) || (height + padding).includes("%");
}

/** The texts and the frames round them, without the layers beside them where those can't matter: there can be thousands. */
function alone(doc: Document, texts: Layer[]): Document {
  if (texts.some((l) => needsRoom(l, doc.tokens))) return doc;
  const kept = new Set(texts.flatMap((l) => [l.id, ...ancestorsOf(doc, l.id)]));
  return { ...doc, elements: doc.elements.filter((l) => kept.has(l.id)) };
}

const sizedBy = (l: Layer) =>
  JSON.stringify([l.text, l.runs, sizing.map((key) => l.style[key]), l.effects.filter((e) => e.kind === "Border" && e.enabled).map((e) => e.fields)]);

/** Whether an edit left a turned text to grow or shrink by itself, rather than placing, turning or sizing it by hand. */
function grew(before: Document, doc: Document, was: Layer | undefined, l: Layer): was is Layer {
  if (!was || was === l || !turnsAsItGrows(doc, l) || sizedBy(was) === sizedBy(l)) return false;
  return was.x === l.x && was.y === l.y && was.parent === l.parent && was.style.rotate === l.style.rotate && was.style.scale === l.style.scale &&
    axes.every((axis) => {
      const size = pixels(resolve(l.style[axis], doc.tokens));
      return !(size >= 0) || size === pixels(resolve(was.style[axis], before.tokens));
    });
}

/** The texts an edit from `before` left to grow or shrink by themselves, each with what it was. */
function grownTexts(before: Document, doc: Document) {
  if (before.elements === doc.elements) return [];
  // By position first, as `fitPaths` does: an index of the page per edit costs a walk of it.
  return doc.elements.flatMap((l, i) => {
    if (l.kind !== "Text" || l === before.elements[i]) return [];
    const was = before.elements[i]?.id === l.id ? before.elements[i] : byId(before).get(l.id);
    return grew(before, doc, was, l) ? [{ l, was }] : [];
  });
}

/** The size styles of each character, which runs of another colour don't change. */
const runSizes = ({ text, runs }: Layer) => {
  const out: string[] = Array(text.length).fill("");
  for (const { start, end, style } of runs ?? []) out.fill(sizing.map((key) => style[key] ?? "").join("|").replace(/^\|+$/, ""), start, end);
  return out.join();
};

/** The ids of turned texts whose start an edit moved unless it is put back, as far as the document alone can say. */
export const unheldTexts = (before: Document, doc: Document) =>
  grownTexts(before, doc).filter(({ l, was }) => sizedBy({ ...was, runs: undefined }) !== sizedBy({ ...l, runs: undefined }) || runSizes(was) !== runSizes(l)).map(({ l }) => l.id);

/** `doc`, edited from `before`, with each turned text whose size the edit changed put where its start stays still. */
export function withStartsHeld(before: Document, doc: Document, sizes: Sizes): Document {
  const texts = grownTexts(before, doc).map(({ l, was }) => ({ l, was: { ...was, id: "was:" + l.id } }));
  if (!texts.length) return doc;
  const old = texts.map(({ was }) => was);
  // A token the edit removed still says how large the text was.
  const tokens = before.tokens === doc.tokens ? doc.tokens : [...doc.tokens, ...before.tokens];
  // Room to wrap in depends on where a text sits, so one that takes its frame's is measured again where it lands.
  const rounds = texts.some(({ l }) => needsRoom(l, tokens)) ? 3 : 1;
  for (let round = 0; round < rounds; round++) {
    const now = texts.map(({ l }) => byId(doc).get(l.id)!),
      both = [...now, ...old],
      all = sizes(alone({ ...doc, tokens, elements: [...doc.elements, ...old] }, both), both);
    const shifted = new Map<string, Layer>();
    now.forEach((l, i) => {
      const side = sideOf(l, tokens),
        from = startOf(old[i], all.get(old[i].id)!, side),
        to = startOf(l, all.get(l.id)!, side),
        [x, y] = [moved(l.x, from.x - to.x), moved(l.y, from.y - to.y)];
      if (x !== l.x || y !== l.y) shifted.set(l.id, { ...l, x, y });
    });
    if (!shifted.size) break;
    doc = { ...doc, elements: doc.elements.map((l) => shifted.get(l.id) ?? l) };
  }
  return doc;
}

const moved = (at: number, by: number) => (Math.abs(by) < 0.005 ? at : Math.round((at + by) * 100) / 100);
