// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error The agent bundle's entry has no types.
import { render, run, runInChromium, runUnmeasured } from "./agentCommands.js";
import { canvasContent, newEffect, newLayer, type Document, type Layer } from "./document";
import { heldStart, withStartsHeld, type Sizes } from "./textStart";

const text = (style: Record<string, string> = {}, more: Partial<Layer> = {}): Layer => {
  const l = { ...newLayer("Text", "p", null, 100, 50), id: "text", text: "Hello", ...more };
  return { ...l, style: { ...l.style, width: "max-content", ...style } };
};
const make = (...elements: Layer[]): Document => ({ version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [], elements });
const edited = (doc: Document, patch: (l: Layer) => Partial<Layer>, id = "text"): Document =>
  ({ ...doc, elements: doc.elements.map((l) => (l.id === id ? { ...l, ...patch(l) } : l)) });

/** Ten wide and twenty high per character and line at 16px, or wrapped to a fixed width. */
function sizeOf(words: string, style: Record<string, string>) {
  const scale = parseFloat(style.fontSize || "16") / 16,
    lines = words.split("\n"),
    wide = Math.max(...lines.map((line) => line.length)) * 10 * scale,
    fixed = parseFloat(style.width);
  return fixed ? { width: fixed, height: Math.ceil(wide / fixed) * 20 * scale } : { width: wide, height: lines.length * 20 * scale };
}
const sizes: Sizes = (_, layers) => new Map(layers.map((l) => [l.id, sizeOf(l.text, l.style)]));
/** Where CSS draws a point of the box, `side` of the way along its top, turned about its center. */
function drawn(l: Layer, side: number) {
  const { width, height } = sizeOf(l.text, l.style),
    [sx, sy] = (l.style.scale ?? "1 1").split(" ").map(Number),
    a = (parseFloat(l.style.rotate) * Math.PI) / 180,
    x = (side - 0.5) * width * sx,
    y = (-height / 2) * sy;
  return [l.x + width / 2 + x * Math.cos(a) - y * Math.sin(a), l.y + height / 2 + x * Math.sin(a) + y * Math.cos(a)];
}
const near = (a: number[], b: number[]) => a.forEach((n, i) => expect(n).toBeCloseTo(b[i], 1));

const turned = { "30°": { rotate: "30deg" }, "90°": { rotate: "90deg" }, "180°": { rotate: "180deg" }, "flipped across": { scale: "-1 1" }, "flipped down": { scale: "1 -1" }, "flipped and turned": { scale: "-1 -1", rotate: "200deg" } };
const sides = { left: 0, justify: 0, center: 0.5, right: 1 };

describe.each(Object.entries(turned))("a text %s", (_, style) => {
  it.each(Object.entries(sides))("aligned %s grows from its own side", (textAlign, side) => {
    for (const width of ["max-content", "70px"]) {
      const doc = make(text({ ...style, textAlign, width }));
      for (const patch of [{ text: "Hello there\nand here" }, { text: "H" }, { style: { ...doc.elements[0].style, fontSize: "40px" } }]) {
        const [l] = withStartsHeld(doc, edited(doc, () => patch), sizes).elements;
        near(drawn(l, side), drawn(doc.elements[0], side));
        expect({ ...l, x: 100, y: 50 }).toEqual({ ...doc.elements[0], ...patch });
      }
    }
  });

  it("is drawn in place while it is typed in, by CSS that no key press has to update", () => {
    for (const [textAlign, side] of Object.entries(sides)) {
      const l = text({ ...style, textAlign }),
        { transformOrigin, translate } = heldStart(make(l), l, sizes)!,
        [, x, share, y] = /^calc\((.+)px - (.+)%\) (.+)px$/.exec(translate)!;
      expect([transformOrigin, share]).toEqual([`${side * 100}% 0`, `${side * 100}`]);
      // The point it turns about is `side` of its width along, less that same share of it: a fixed place, whatever the width.
      near([l.x + Number(x), l.y + Number(y)], drawn(l, side));
    }
  });
});

it("leaves alone a text that is level, placed by an auto layout, or put, turned or sized by hand", () => {
  const same = (doc: Document, patch: (l: Layer) => Partial<Layer>) => {
    const next = edited(doc, patch);
    expect(withStartsHeld(doc, next, () => { throw Error("measured"); })).toBe(next);
  };
  const longer = { text: "Hello there" };
  for (const rotate of ["0deg", "360deg"]) for (const textAlign of ["left", "center"]) same(make(text({ rotate, textAlign })), () => longer);
  const row = { ...newLayer("Frame", "p", null, 0, 0), id: "row" };
  row.style.display = "flex";
  same(make(row, text({ rotate: "30deg" }, { parent: "row" })), () => longer);
  const doc = make(text({ rotate: "30deg" }));
  same(doc, () => ({ ...longer, x: 7 }));
  same(doc, (l) => ({ ...longer, style: { ...l.style, rotate: "40deg" } }));
  same(doc, (l) => ({ ...longer, style: { ...l.style, width: "300px" } }));
  same(doc, (l) => ({ name: "Renamed", style: { ...l.style, opacity: "50%", textAlign: "right" } }));
  same(make(text({ rotate: "30deg", width: "80px", height: "40px" })), () => longer);
  expect(heldStart(make(text()), text(), sizes)).toBeUndefined();
});

it("measures beside a text only what can change its size", () => {
  const frame = { ...newLayer("Frame", "p", null, 0, 0), id: "frame" },
    beside = { ...newLayer("Rectangle", "p", "frame", 0, 0), id: "beside" };
  const seen = (width: string) => {
    const doc = make(frame, beside, text({ rotate: "30deg", width }, { parent: "frame" }));
    let ids: string[] = [];
    withStartsHeld(doc, edited(doc, () => ({ text: "Hello there" })), (d, layers) => ((ids = d.elements.map((l) => l.id)), sizes(d, layers)));
    return ids;
  };
  expect(seen("max-content")).toEqual(["frame", "text", "was:text"]);
  expect(seen("fit-content")).toContain("beside");
});

it("measures a text by a token the same edit removes", () => {
  const doc = { ...make(text({ rotate: "180deg", fontSize: "@size" })), tokens: [{ id: "size", kind: "Font size" as const, name: "Size", value: "32px" }] };
  const next = { ...edited(doc, (l) => ({ style: { ...l.style, fontSize: "32px" } })), tokens: [] };
  const resolved: Sizes = (d, layers) => new Map(layers.map((l) => {
    const { fontSize } = l.style, token = d.tokens.find((t) => "@" + t.id === fontSize);
    return [l.id, sizeOf(l.text, { ...l.style, fontSize: token?.value ?? fontSize })];
  }));
  expect(withStartsHeld(doc, next, resolved)).toBe(next);
});

describe("on a page that lays text out", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    Object.defineProperty(document, "fonts", { configurable: true, value: { load: async () => [] } });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const { width, height } = sizeOf(this.textContent ?? "", { fontSize: this.style.fontSize, width: this.style.width });
      return new DOMRect(0, 0, width, height);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const agent = (doc: Document, args: object, group = "layer") => [canvasContent(doc), JSON.stringify({ group, args }), "", [800, 600]] as const;
  const left = (reply: string) => (JSON.parse(JSON.parse(reply).content) as Document).elements.find((l) => l.id === "text")!;

  it("skips board setup for a rename in Chromium, but measures a final text edit in the same pass", async () => {
    const doc = make(text({ rotate: "180deg" }));
    const rename = { op: "rename", id: "text", name: "Title" };
    const before = document.body.childElementCount;
    expect(left(await runInChromium(...agent(doc, rename))).name).toBe("Title");
    expect(document.body.childElementCount).toBe(before);

    const edits = [rename, { op: "text", id: "text", text: "Hello there" }].map(args => ({ command: { group: "layer", args } }));
    const command = JSON.stringify({ group: "batch", args: { edits } });
    const now = left(await runInChromium(canvasContent(doc), command, '["",""]', [800, 600]));
    expect(now).toMatchObject({ name: "Title", text: "Hello there" });
    near(drawn(now, 0), drawn(doc.elements[0], 0));
  });

  it("measures a font size applied by a token in Chromium", async () => {
    const doc = make(text({ rotate: "180deg" }));
    doc.tokens.push({ id: "size", kind: "Font size", name: "Size", value: "32px" });
    const args = agent(doc, { op: "apply", id: "size", layer: "text", property: "fontSize" }, "token");
    expect(JSON.parse(run(...args)).measure).toBe(true);
    const now = left(await runInChromium(...args));
    expect(now.style.fontSize).toBe("@size");
    near(drawn({ ...now, style: { ...now.style, fontSize: "32px" } }, 0), drawn(doc.elements[0], 0));
  });

  it.each([
    ["text", { op: "text", id: "text", text: "Hello there" }],
    ["a styled range", { op: "text-range", id: "text", start: 0, end: 5, style: '{"fontSize":"20px"}' }],
    ["a style", { op: "style", id: "text", property: "fontSize", value: "32px" }],
  ])("holds the start through an agent's %s, and asks for a browser where there is none", async (_, args) => {
    const doc = make(text({ rotate: "180deg" }));
    expect(JSON.parse(run(...agent(doc, args)))).toEqual({ data: null, measure: true });
    const now = left(await runInChromium(...agent(doc, args)));
    if (args.op !== "text-range") near(drawn(now, 0), drawn(doc.elements[0], 0));
    // Level text never leaves the server's own engine.
    expect(JSON.parse(run(...agent(make(text()), args))).content).toBeTruthy();
  });

  it("notes a text it couldn't hold where there is no browser, and nothing else", async () => {
    const doc = make(text({ rotate: "180deg" }, { runs: [{ start: 0, end: 5, style: { fontSize: "20px" } }] }), { ...text(), id: "level" });
    const said = (reply: string) => (({ data, content }) => (expect(content).toBeTruthy(), data))(JSON.parse(reply));
    const alone = (args: object, group?: string, from = doc) => said(runUnmeasured(...agent(from, args, group)));
    const bigger = { op: "style", property: "fontSize", value: "32px" };
    const moves = [{ op: "text", id: "text", text: "Hello there" }, { op: "text-range", id: "text", start: 0, end: 2, style: '{"fontWeight":"700"}' }, { ...bigger, id: "level", also: ["text"] }];
    for (const args of moves) expect(alone(args).note).toMatch(/may have moved: text$/);
    for (const args of [
      { op: "text-range", id: "text", start: 0, end: 2, style: '{"color":"#abcdef"}' }, { op: "style", id: "text", property: "opacity", value: "50%" },
      { op: "style", id: "text", property: "rotate", value: "20deg" }, { ...bigger, id: "level" },
    ]) expect(alone(args), args.op).not.toHaveProperty("note");
    for (const args of moves) expect(said(await render(...agent(doc, args)))).not.toHaveProperty("note");
    const edits = [{ ...bigger, id: "level" }, moves[0]].map((args) => ({ command: { group: "layer", args } }));
    const { results } = said(runUnmeasured(canvasContent(doc), JSON.stringify({ group: "batch", args: { edits } }), '["",""]'));
    expect(results.map((r: object) => "note" in r)).toEqual([false, true]);
  });

  it("holds it through a batch, and leaves the layers beside it as they were", async () => {
    const border = newEffect("Border"),
      beside = { ...text({ rotate: "45deg" }), id: "beside", effects: [border] },
      doc = make(beside, text({ scale: "-1 1", textAlign: "center" }));
    const edits = [{ op: "text", id: "text", text: "One two" }, { op: "style", id: "text", property: "fontSize", value: "24px" }].map((args) => ({ command: { group: "layer", args } }));
    const reply = await render(canvasContent(doc), JSON.stringify({ group: "batch", args: { edits } }), '["",""]', [800, 600]);
    near(drawn(left(reply), 0.5), drawn(doc.elements[1], 0.5));
    expect((JSON.parse(JSON.parse(reply).content) as Document).elements[0]).toEqual(beside);
  });
});
