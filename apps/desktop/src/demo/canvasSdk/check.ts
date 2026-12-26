import { clearAnnotations, readAnnotations } from "@/hooks/useAnnotations";
import { settle } from "@ui-sdk/core/testing";
import { canvasContent, newEffect, newLayer, pixels, readDocument, type Document, type Layer } from "@/components/canvases/document";
import { runningSizes } from "@/components/canvases/layerSelection";
import { canvasBoardMetrics, measureExport, measureSvg } from "@/components/canvases/measureExport";
import { layerOrientation } from "@/components/canvases/canvasCamera";
import { exportSvg } from "@/components/canvases/svgExport.js";
import { exportCode } from "@/components/canvases/codeExport";
import { importHtml } from "@/components/canvases/htmlImport";
import { flushCanvasDocument, openCanvasDocument } from "@/components/canvases/useCanvasDocument";
import { byId, inFlow, rowsOf } from "@/components/canvases/sdk/doc";
import type { CanvasSdkApi } from "@/components/canvases/sdk/parts";
import { canvasWindowPart, type ViewAction } from "@/lib/canvasWindow";
import type { CanvasFile } from "@/lib/canvasFile";
import { agentBuildsPoster } from "./agentRun";
import { posterLayers } from "./poster";
import { normalizePath } from "@/components/canvases/vectorPath";
import { editablePaths } from "@/components/canvases/vectorEdit";
import { degrees as vertexDegrees, networkOf } from "@/components/canvases/vectorNetwork";

type At = { x: number; y: number };

function pointer(el: Element, type: string, x: number, y: number, extra: PointerEventInit = {}) {
  const Kind = type.startsWith("pointer") ? PointerEvent : MouseEvent;
  el.dispatchEvent(
    new Kind(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      button: 0,
      buttons: /up|click/.test(type) ? 0 : 1,
      ...extra,
    }),
  );
}

/** Presses and moves in ten steps without letting go, so a check can read the board mid-drag. */
async function hold(el: Element, from: At, dx: number, dy: number) {
  pointer(el, "pointerdown", from.x, from.y);
  pointer(el, "mousedown", from.x, from.y);
  await frame();
  for (let i = 1; i <= 10; i++) {
    pointer(el, "pointermove", from.x + (dx * i) / 10, from.y + (dy * i) / 10);
    pointer(el, "mousemove", from.x + (dx * i) / 10, from.y + (dy * i) / 10);
  }
  await frame();
  return async () => {
    pointer(el, "pointerup", from.x + dx, from.y + dy);
    pointer(el, "mouseup", from.x + dx, from.y + dy);
    await frame();
  };
}

/** A pointer drag, since `carbon browser` has no drag verb. */
async function drag(el: Element, from: At, dx: number, dy: number) {
  await (await hold(el, from, dx, dy))();
}

async function click(el: Element, extra: PointerEventInit = {}) {
  const { x, y } = center(el);
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) pointer(el, type, x, y, extra);
  await frame();
}

/** Two clicks and the `dblclick` a browser sends after them; the clicks are what select the layer. */
async function doubleClick(el: Element) {
  await click(el);
  await click(el);
  const { x, y } = center(el);
  pointer(el, "dblclick", x, y);
  await frame();
}

function key(el: EventTarget, k: string, init: KeyboardEventInit = {}, type = "keydown") {
  el.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true, cancelable: true, ...init }));
}

const center = (el: Element) => {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};

/** A frame, or 50ms where none comes: a browser pane that is not on screen runs no frames. */
const nextFrame = () =>
  new Promise<void>((done) => {
    const late = setTimeout(done, 50);
    requestAnimationFrame(() => {
      clearTimeout(late);
      done();
    });
  });

async function frame() {
  if (document.visibilityState === "visible") return settle();
  await nextFrame();
  await nextFrame();
}

const shown = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => el.style.display !== "none");

/** The demo's faked file, as the checks reach it: read what is saved, and edit it behind the editor's back. */
export type Disk = {
  read(): Document;
  saves(): number;
  /** How each draft was sent, oldest first: `whole`, or as `steps` onto the version the editor held. */
  sent: string[];
  threadCrop(): string;
  /** `seen` tells the session, as the server's `doc_changed` does; unseen, the next save conflicts. */
  edit(apply: (doc: Document) => Document, seen: boolean): Promise<void>;
  /** An agent's preview: `draft` edits it as one `carbon canvas preview layer …` does, `commit` saves it, `drop` cancels it. */
  draft(apply: (doc: Document) => Document, owner?: string): Promise<void>;
  commit(): Promise<void>;
  drop(): Promise<void>;
  /** Whether the server can put a draft onto a canvas that changed under it. Off, it is one from before #175. */
  merges: boolean;
  /** The agent's turn ends with its draft unsaved. */
  rest(): Promise<void>;
};

/**
 * Drives every SDK behavior the demo wires through real DOM events and reads the
 * document back, so a regression shows as a FAIL line rather than a feeling.
 */
export async function runChecks({
  doc,
  api,
  disk,
  reopen,
  file,
}: {
  doc: () => Document;
  api: () => CanvasSdkApi;
  disk: Disk;
  reopen: () => Promise<void>;
  file: CanvasFile;
}): Promise<string[]> {
  const out: string[] = [];
  const ok = (name: string, pass: boolean, detail = "") => out.push(`${pass ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
  const layer = (name: string) => doc().elements.find((l) => l.name === name)!;
  const elOf = (name: string) => document.querySelector(`[data-layer="${layer(name).id}"]`)!;
  const row = (name: string) => [...document.querySelectorAll(".cs-row")].find((r) => r.textContent === name)!;
  // Frames made after the editor opens start closed, as in the app, so a step reaching for
  // their rows opens everything first.
  const openAll = async () => {
    for (const id of new Set(doc().elements.flatMap((l) => (l.parent ? [l.parent] : [])))) api().fold(id, true);
    await frame();
  };
  const zoom = () => parseFloat(getComputedStyle(document.querySelector(".cs-overlays")!).getPropertyValue("--canvas-zoom"));
  const board = document.querySelector(".cs-board")!;
  const button = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
  // `?only=rich` runs the steps whose name holds it, for working on one part without the whole run.
  const only = new URLSearchParams(location.search).get("only");
  const step = async (name: string, run: () => Promise<void>) => {
    if (only && !only.split(",").some((part) => name.includes(part))) return;
    try {
      await run();
    } catch (e) {
      ok(name, false, String(e));
    }
  };
  const selectedNames = () =>
    [...document.querySelectorAll(".cs-layer[data-selected]")].map(
      (el) => doc().elements.find((l) => l.id === el.getAttribute("data-layer"))?.name,
    );
  // Snapping may pull a drop up to its threshold, so drags compare within it.
  const near = (a: number, b: number) => Math.abs(a - b) <= 6 / zoom() + 1;
  let w0 = 0,
    w1 = 0;

  await step("row selects layer", async () => {
    await click(row("Card"));
    ok("row selects layer", selectedNames().join() === "Card", selectedNames().join(", ") || "nothing selected");
  });

  await step("layer folds", async () => {
    const names = () => [...document.querySelectorAll(".cs-rows > .cs-row")].map((r) => r.textContent);
    const fold = (name: string) => row(name).querySelector(".cs-fold")!;
    api().collapseAll();
    await frame();
    ok("collapse all leaves the top level", !names().includes("Title") && names().includes("Home"), names().join(", "));
    await click(fold("Home"));
    ok("a chevron opens its layer without selecting it", names().includes("Title") && selectedNames().join() === "Card", selectedNames().join(", "));
    key(row("Home"), "ArrowLeft");
    await frame();
    ok("← on an open row closes it", !names().includes("Title"), names().join(", "));
    // A group inside Home gives ⌥-click a second level to open; undo takes it away again.
    await click(fold("Home"));
    await click(row("Row 1"));
    await click(row("Row 2"), { shiftKey: true });
    key(board, "g", { metaKey: true, code: "KeyG" });
    await frame();
    api().collapseAll();
    await frame();
    await click(fold("Home"), { altKey: true });
    ok("⌥-click opens everything inside", names().includes("Row 1") && row("Group")?.getAttribute("aria-expanded") === "true", names().join(", "));
    await click(fold("Home"), { altKey: true });
    await click(fold("Home"));
    ok("⌥-click closes everything inside", names().includes("Group") && !names().includes("Row 1"), names().join(", "));
    key(board, "z", { metaKey: true });
    await frame();
    await click(elOf("Title"));
    ok("a pick on the board opens its parent", names().includes("Title") && !!row("Title").hasAttribute("data-selected"), names().join(", "));
    await openAll();
    await click(row("Card"));
  });

  await step("size badge", async () => {
    const size = () => document.querySelector(".cs-selection")!.getAttribute("data-size") ?? "none";
    ok("size badge reads the box", size() === "342 × 180", size());
    await click(row("Icon variants"));
    ok("size badge says Hug", /^[\d.]+ Hug × [\d.]+ Hug$/.test(size()), size());
    await click(row("Card"));
  });

  await step("drag moves layer", async () => {
    const el = elOf("Card");
    const before = { ...layer("Card") };
    const z = zoom();
    await drag(el, center(el), 60, 30);
    const moved = layer("Card");
    ok("drag moves layer", near(moved.x - before.x, 60 / z) && near(moved.y - before.y, 30 / z), `x ${before.x}→${moved.x}, y ${before.y}→${moved.y} at zoom ${z.toFixed(2)}`);
    ok("drag keeps the nested pick", selectedNames().join() === "Card", selectedNames().join(", "));
    const s = document.querySelector(".cs-selection")!.getBoundingClientRect(),
      r = el.getBoundingClientRect();
    const off = Math.max(Math.abs(s.left - r.left), Math.abs(s.top - r.top));
    ok("selection box lands with the layer", off < 1.5, `off by ${off.toFixed(1)}px after the drop`);
  });

  await step("arrow nudges", async () => {
    const x = layer("Card").x;
    key(board, "ArrowRight", { shiftKey: true });
    await frame();
    ok("shift-arrow nudges 10", layer("Card").x === x + 10, `x ${x}→${layer("Card").x}`);
  });

  await step("handle resizes layer", async () => {
    const se = document.querySelector('.cs-handle[data-resize-handle="se"]');
    if (!se) throw Error(`no handle; selected ${selectedNames().join(", ")}`);
    w0 = parseFloat(layer("Card").style.width);
    await drag(se, center(se), 40, 0);
    w1 = parseFloat(layer("Card").style.width);
    ok("handle resizes layer", near(w1 - w0, 40 / zoom()), `width ${w0}→${w1}`);
    ok("resize leaves text content-sized", layer("Title").style.height === "fit-content", layer("Title").style.height);
  });

  await step("undo and redo", async () => {
    key(board, "z", { metaKey: true });
    await frame();
    ok("undo restores width", parseFloat(layer("Card").style.width) === w0, layer("Card").style.width);
    key(board, "z", { metaKey: true, shiftKey: true });
    await frame();
    ok("redo reapplies width", parseFloat(layer("Card").style.width) === w1, layer("Card").style.width);
  });

  await step("snapping", async () => {
    await click(row("Note"));
    const el = elOf("Note");
    const target = layer("Detail").y;
    // Aim 3 units short of Detail's top: inside the snap threshold at any zoom this demo fits to.
    const release = await hold(el, center(el), 0, (target - layer("Note").y + 3) * zoom());
    const guides = shown('.cs-guide[data-kind="snap"]').length;
    const s = document.querySelector(".cs-selection")!.getBoundingClientRect(),
      r = el.getBoundingClientRect();
    const follows = Math.abs(s.top - r.top) < 1.5 && Math.abs(s.left - r.left) < 1.5 && Math.abs(s.width - r.width) < 1.5;
    await release();
    ok("drag snaps to an edge", layer("Note").y === target, `y → ${layer("Note").y}, wanted ${target}`);
    ok("snap draws a guide", guides > 0, `${guides} guides mid-drag`);
    ok("selection box follows the drag", follows, `box ${s.top.toFixed(1)} vs layer ${r.top.toFixed(1)}`);
    ok("guides clear on drop", shown(".cs-guide").length === 0);
  });

  await step("alt measures", async () => {
    await click(row("Row 2"));
    key(window, "Alt");
    pointer(elOf("Home"), "pointerover", 0, 0);
    await frame();
    const labels = shown('.cs-guide[data-kind="measure"]').map((g) => g.dataset.label).join(",");
    const r = layer("Row 2");
    const want = [r.x, 390 - r.x - 342, r.y, 720 - r.y - 64].join(",");
    key(window, "Alt", {}, "keyup");
    await frame();
    ok("⌥ shows distances to the frame", labels === want, `${labels} (want ${want})`);
    ok("letting go of ⌥ hides them", shown('.cs-guide[data-kind="measure"]').length === 0);
  });

  await step("frame name", async () => {
    const names = () => [...document.querySelectorAll<HTMLElement>(".cs-frame-name > span")];
    const name = () => names().find((n) => n.textContent === "Detail")!;
    // Culled frames draw no name, so only those on the board count.
    const tops = doc().elements.filter((l) => l.page === layer("Detail").page && !l.parent && l.kind === "Frame" && !l.group && document.querySelector(`[data-layer="${l.id}"]`));
    ok("every top-level frame has a name", names().length === tops.length, `${names().length} names, ${tops.length} frames`);
    const at = () => {
      const n = name().getBoundingClientRect(),
        f = elOf("Detail").getBoundingClientRect();
      return Math.max(Math.abs(n.left - f.left), Math.abs(n.bottom - f.top));
    };
    ok("the name sits on the frame's top-left corner", at() < 1.5, `off by ${at().toFixed(1)}px`);
    const size = parseFloat(getComputedStyle(name()).fontSize) * zoom();
    ok("the name is 11px on screen at any zoom", near(size, 11), `${size.toFixed(2)}px at zoom ${zoom().toFixed(2)}`);
    const before = { ...layer("Detail") },
      z = zoom();
    await drag(name(), center(name()), 40, 24);
    ok("pressing the name selects the frame", selectedNames().join() === "Detail", selectedNames().join(", "));
    ok("the selected frame's name turns blue", name().parentElement!.hasAttribute("data-selected"));
    const moved = layer("Detail");
    ok("dragging the name moves the frame", near(moved.x - before.x, 40 / z) && near(moved.y - before.y, 24 / z), `x ${before.x}→${moved.x}, y ${before.y}→${moved.y}`);
    ok("the name moves with the frame", at() < 1.5, `off by ${at().toFixed(1)}px`);
    key(board, "z", { metaKey: true });
    await frame();
    ok("undo puts the frame back", layer("Detail").x === before.x && layer("Detail").y === before.y);
    api().agent.start({ name: "Claude", color: "#d97757" });
    api().agent.target(layer("Detail").id);
    await frame();
    const hidden = getComputedStyle(name().parentElement!).display === "none";
    api().agent.stop();
    await frame();
    ok("the agent's chip takes the name's place while it works on the frame", hidden && getComputedStyle(name().parentElement!).display !== "none");
  });

  await step("align", async () => {
    await click(row("Row 1"));
    button("Align right").click();
    await frame();
    ok("align right inside the frame", layer("Row 1").x === 390 - 342, `x → ${layer("Row 1").x}`);
    await click(row("Row 2"), { shiftKey: true });
    button("Align left").click();
    await frame();
    ok("align several to each other", layer("Row 1").x === layer("Row 2").x, `Row 1 ${layer("Row 1").x}, Row 2 ${layer("Row 2").x}`);
  });

  await step("flow", async () => {
    await click(row("Home"));
    button("Vertical").click();
    await frame();
    const home = layer("Home").style;
    ok("flow writes a vertical auto layout", home.display === "flex" && home.flexDirection === "column", `${home.display} ${home.flexDirection}`);
    const t = elOf("Title").getBoundingClientRect(),
      s = elOf("Subtitle").getBoundingClientRect();
    ok("children stack in order", t.bottom <= s.top + 0.5, `Title ends ${t.bottom.toFixed(0)}, Subtitle starts ${s.top.toFixed(0)}`);
    ok("section reads Auto layout", [...document.querySelectorAll(".cs-section h2")].some((h) => h.textContent === "Auto layout"));
    key(board, "z", { metaKey: true });
    await frame();
    ok("undo puts it back to freeform", layer("Home").style.display === "block", layer("Home").style.display);
  });

  await step("auto layout reorder", async () => {
    await click(row("Standard"));
    const el = elOf("Standard"),
      dark = elOf("Dark").getBoundingClientRect();
    const from = center(el);
    const release = await hold(el, from, dark.left + dark.width * 0.75 - from.x, 0);
    const insert = shown('.cs-guide[data-kind="insert"]').length;
    await release();
    const order = doc().elements.filter((l) => l.parent === layer("Icon variants").id).map((l) => l.name).join(",");
    ok("drag shows the insertion line", insert === 1, `${insert} lines`);
    ok("drop reorders the auto layout", order === "Dark,Standard,Development", order);
  });

  await step("picking", async () => {
    const picked = () => selectedNames().join();
    const hovers = (name: string) => {
      const [h] = shown(".cs-hover");
      if (!h) return false;
      const a = h.getBoundingClientRect(),
        b = elOf(name).getBoundingClientRect();
      return Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top), Math.abs(a.width - b.width), Math.abs(a.height - b.height)) < 1.5;
    };
    const escape = async () => {
      key(board, "Escape");
      await frame();
    };
    // A card with its label two groups down inside Home, undone at the end.
    await click(row("Card"));
    await click(row("Card label"), { shiftKey: true });
    key(board, "g", { metaKey: true, code: "KeyG" });
    await frame();
    api().write((d) => ({ ...d, elements: d.elements.map((l) => (l.id === api().view().selected[0] ? { ...l, name: "Inner" } : l)) }));
    await frame();
    await openAll();
    await click(row("Inner"));
    await click(row("Row 1"), { shiftKey: true });
    key(board, "g", { metaKey: true, code: "KeyG" });
    await frame();
    api().write((d) => ({ ...d, elements: d.elements.map((l) => (l.id === api().view().selected[0] ? { ...l, name: "Outer" } : l)) }));
    await frame();
    await openAll();
    const label = elOf("Card label");
    await click(board);

    pointer(label, "pointerover", 0, 0);
    await frame();
    ok("hover outlines the outer layer", hovers("Outer"));
    key(window, "Meta");
    await frame();
    ok("holding ⌘ outlines the deepest", hovers("Card label"));
    key(window, "Meta", {}, "keyup");
    await click(label);
    ok("a click selects the outermost layer in the frame", picked() === "Outer", picked());
    const start = { ...layer("Outer") },
      text = { ...layer("Card label") };
    await drag(label, center(label), 30, 90);
    ok("dragging by the text moves the outer layer", layer("Outer").y !== start.y && layer("Card label").y === text.y && picked() === "Outer", `Outer y ${start.y}→${layer("Outer").y}, label y ${layer("Card label").y}`);
    key(board, "z", { metaKey: true });
    await frame();
    await doubleClick(label);
    ok("a double-click goes one level deeper", picked() === "Inner", picked());
    ok("hover follows it down", !hovers("Outer"));
    await doubleClick(label);
    const typing = !!label.querySelector("[contenteditable]");
    ok("the next selects the text without editing it", picked() === "Card label" && !typing, picked());
    await doubleClick(label);
    ok("a double-click on the selected text edits it", !!label.querySelector("[contenteditable]"));
    await click(board);
    await click(label, { metaKey: true });
    ok("⌘-click selects the deepest", picked() === "Card label", picked());
    pointer(elOf("Card"), "pointerover", 0, 0);
    key(window, "Alt");
    await frame();
    const [c, l] = [elOf("Card"), label].map((el) => el.getBoundingClientRect());
    const gaps = shown('.cs-guide[data-kind="measure"]').map((g) => Number(g.dataset.label));
    const want = [l.left - c.left, c.right - l.right, l.top - c.top, c.bottom - l.bottom].map((n) => n / zoom());
    ok("⌥ measures to the layer beside a nested one", hovers("Card") && gaps.length === 4 && gaps.every((g, i) => Math.abs(g - want[i]) <= 1), `${gaps} (want ${want.map(Math.round)})`);
    key(window, "Alt", {}, "keyup");
    const [cardX, labelX, innerX] = [layer("Card").x, layer("Card label").x, layer("Inner").x];
    await drag(elOf("Card"), { x: c.right - 12, y: c.bottom - 12 }, 60, 0);
    ok("once stepped in, a sibling is picked and dragged alone", picked() === "Card" && layer("Card").x !== cardX && layer("Card label").x === labelX && layer("Inner").x === innerX, `${picked()}, x ${cardX}→${layer("Card").x}`);
    key(board, "z", { metaKey: true });
    await frame();
    await click(elOf("Row 1"));
    ok("a layer beside the group around it is picked too", picked() === "Row 1", picked());
    await click(label);
    ok("a click from there picks the group beside it", picked() === "Inner", picked());
    await click(label, { metaKey: true });
    const climb: string[] = [];
    for (let i = 0; i < 4; i++) {
      await escape();
      climb.push(picked());
    }
    ok("Escape climbs to the parent, then clears", climb.join(">") === "Inner>Outer>Home>", climb.join(">"));
    await click(label);
    await escape();
    const [homeX, outerX] = [layer("Home").x, layer("Outer").x];
    key(label, "ArrowRight", { altKey: true });
    await frame();
    ok("⌥→ from a focused text moves the selected frame around it", layer("Home").x === homeX + 1 && layer("Outer").x === outerX, `Home x ${homeX}→${layer("Home").x}, Outer x ${outerX}→${layer("Outer").x}`);
    key(board, "z", { metaKey: true });
    await frame();
    await click(elOf("Title"));
    await click(label, { shiftKey: true });
    ok("shift-click adds the outer layer", api().view().selected.join() === [layer("Title").id, layer("Outer").id].join(), picked());
    await click(row("Title"));
    await click(row("Card label"), { metaKey: true });
    ok("⌘-click in the layers list still takes a range", api().view().selected.length > 3, picked());
    // The two names and the two groups, one undo each.
    for (let i = 0; i < 4; i++) key(board, "z", { metaKey: true });
    await frame();
    ok("undo takes the groups away", !layer("Outer") && !layer("Inner") && !layer("Group"));
  });

  await step("lasso", async () => {
    const b = board.getBoundingClientRect();
    const box = { left: b.left + 4, top: b.top + 60, right: b.right - 4, bottom: b.bottom - 10 };
    // What the rectangle should touch: every page-level layer drawn inside it.
    const want = doc()
      .elements.filter((l) => !l.parent && l.page === "page-1")
      .filter((l) => {
        const r = elOf(l.name).getBoundingClientRect();
        return r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom;
      })
      .map((l) => l.name)
      .sort()
      .join(",");
    await drag(board, { x: box.left, y: box.top }, box.right - box.left, box.bottom - box.top);
    const names = selectedNames().sort().join(",");
    ok("lasso picks page-level layers", names === want, names || "nothing selected");
  });

  await step("tree keyboard reorder", async () => {
    const top = () => doc().elements.filter((l) => !l.parent && l.page === "page-1").map((l) => l.name).join(",");
    const order = top();
    const r = row("Note text") as HTMLElement;
    r.focus();
    for (const k of [" ", "ArrowUp", " "]) {
      key(r, k);
      await frame();
    }
    ok("tree keyboard reorder", top() !== order, `${order} → ${top()}`);
  });

  await step("duplicate and delete", async () => {
    const count = doc().elements.length;
    await click(row("Blob"));
    key(board, "d", { metaKey: true });
    await frame();
    ok("duplicate adds a layer", doc().elements.length === count + 1 && !!layer("Blob copy"), selectedNames().join(", "));
    key(board, "Backspace");
    await frame();
    ok("delete removes it", doc().elements.length === count);
  });

  await step("ctrl-wheel zooms", async () => {
    const b = board.getBoundingClientRect();
    const z0 = zoom();
    board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -200, ctrlKey: true, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 }));
    await frame();
    ok("ctrl-wheel zooms", zoom() > z0, `${z0.toFixed(2)} → ${zoom().toFixed(2)}`);
  });

  await step("selection follows zoom and pan", async () => {
    await click(row("Wordmark"));
    const b = board.getBoundingClientRect();
    board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -300, ctrlKey: true, clientX: b.left + 40, clientY: b.top + 40 }));
    await frame();
    board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: 80, deltaY: 60, clientX: b.left + 40, clientY: b.top + 40 }));
    await frame();
    const s = document.querySelector(".cs-selection")!.getBoundingClientRect(),
      r = elOf("Wordmark").getBoundingClientRect();
    const off = Math.max(Math.abs(s.left - r.left), Math.abs(s.top - r.top), Math.abs(s.width - r.width), Math.abs(s.height - r.height));
    ok("selection box stays on the layer", off < 1.5, `off by ${off.toFixed(1)}px`);
  });

  await step("overlays hold still while the view moves", async () => {
    await click(row("Home"));
    const b = board.getBoundingClientRect();
    const box = () => {
      const s = document.querySelector(".cs-selection")!.getBoundingClientRect(),
        r = elOf("Home").getBoundingClientRect();
      return Math.max(Math.abs(s.left - r.left), Math.abs(s.top - r.top), Math.abs(s.width - r.width));
    };
    const name = () => {
      const n = [...document.querySelectorAll(".cs-frame-name > span")].find((e) => e.textContent === "Home")!.getBoundingClientRect(),
        r = elOf("Home").getBoundingClientRect();
      return Math.max(Math.abs(n.left - r.left), Math.abs(n.bottom - r.top));
    };
    const worst = { zoom: [0, 0], pan: [0, 0] };
    const read = (w: number[]) => {
      w[0] = Math.max(w[0], box());
      w[1] = Math.max(w[1], name());
    };
    // Read straight after each event, with no frame between: what the screen paints next.
    for (let i = 0; i < 12; i++) {
      board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: i < 6 ? -40 : 40, ctrlKey: true, clientX: b.left + 200, clientY: b.top + 200 }));
      read(worst.zoom);
    }
    for (let i = 0; i < 12; i++) {
      board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: 15, deltaY: -10, clientX: b.left + 200, clientY: b.top + 200 }));
      read(worst.pan);
    }
    await frame();
    const px = (n: number) => n.toFixed(1) + "px";
    ok("selection stays on the frame while zooming", worst.zoom[0] < 1.5, px(worst.zoom[0]));
    ok("frame name stays on the frame while zooming", worst.zoom[1] < 1.5, px(worst.zoom[1]));
    ok("selection stays on the frame while panning", worst.pan[0] < 1.5, px(worst.pan[0]));
    ok("frame name stays on the frame while panning", worst.pan[1] < 1.5, px(worst.pan[1]));
  });

  // The file behind the editor. These go through the app's own CanvasSession; only the
  // commands under it are faked.
  const until = async (test: () => boolean, ms = 4000) => {
    for (const end = Date.now() + ms; !test() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 25));
    return test();
  };
  /** What `read` answers once it has held for a fifth of a second, as after a page switch, when the board still settles. */
  const steady = async (read: () => string, ms = 4000) => {
    let last = read(), since = Date.now();
    for (const end = since + ms; Date.now() - since < 200 && Date.now() < end; ) {
      await nextFrame();
      const now = read();
      if (now !== last) [last, since] = [now, Date.now()];
    }
    return last;
  };
  const onDisk = (name: string) => disk.read().elements.find((l) => l.name === name)!;
  const moved = (name: string, dx: number) => (d: Document): Document => ({ ...d, elements: d.elements.map((l) => (l.name === name ? { ...l, x: l.x + dx } : l)) });
  const notice = (label: string) => [...document.querySelectorAll<HTMLElement>(".cs-notice button")].find((b) => b.textContent === label);
  const off = (el: Element) => el.matches(":disabled, [aria-disabled='true']");

  await step("saving", async () => {
    await click(row("Hero"));
    const x = layer("Hero").x;
    key(board, "ArrowRight");
    await frame();
    const saved = await until(() => onDisk("Hero").x === x + 1);
    ok("an edit reaches the file", saved, `file x ${onDisk("Hero").x}, editor x ${layer("Hero").x}`);
  });

  await step("outside edit", async () => {
    const x = layer("Back").x;
    await disk.edit(moved("Back", 40), true);
    await frame();
    const left = parseFloat(getComputedStyle(elOf("Back")).left);
    ok("an outside edit shows on the board", layer("Back").x === x + 40 && left === x + 40, `document x ${layer("Back").x}, drawn at ${left}`);
    ok("the selection survives it", selectedNames().join() === "Hero", selectedNames().join(", "));
  });

  await step("editor regressions", async () => {
    const original = disk.read();
    const title = layer("Title").id;
    const homeName = [...document.querySelectorAll(".cs-frame-name > span")].find((n) => n.textContent === "Home")!;
    for (const [target, text] of [[elOf("Hero"), "Click another layer"], [board, "Click empty board"], [homeName, "Click a frame name"]] as const) {
      await doubleClick(elOf("Title"));
      document.execCommand("insertText", false, text);
      await click(target);
      ok(text + " saves the inline draft", await until(() => onDisk("Title").text === text), onDisk("Title").text);
    }

    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8"/></svg>';
    await doubleClick(elOf("Title"));
    const editor = elOf("Title").querySelector<HTMLElement>("[contenteditable]")!;
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", svg);
    const nativePaste = editor.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
    if (nativePaste) document.execCommand("insertText", false, svg);
    await click(board);
    ok("SVG pasted into text remains text", nativePaste && await until(() => onDisk("Title").text === svg)
      && doc().elements.length === original.elements.length);

    api().select([layer("Home").id]);
    await frame();
    const se = document.querySelector('.cs-handle[data-resize-handle="se"]')!;
    const childBox = () => {
      const { left, top, width, height } = getComputedStyle(elOf("Card"));
      return [left, top, width, height].join(" ");
    };
    const before = childBox();
    const release = await hold(se, center(se), 50, 25);
    ok("resizing a frame leaves its child's draft box alone", before === childBox(), before + " → " + childBox());
    await release();
    await flushCanvasDocument(file);

    api().select([title]);
    elOf("Title").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    pointer(elOf("Title"), "pointerover", 0, 0);
    await frame();
    await disk.edit(d => ({ ...d, elements: d.elements.map(l => l.id === title ? { ...l, page: "page-2", parent: null } : l) }), true);
    ok("moving a layer to another page clears its editor state", await until(() => {
      const state = api().view();
      const surface = document.querySelector(".cs-board")!;
      return state.page === "page-1" && !state.selected.length && !surface.querySelector("[contenteditable]") && !shown(".cs-hover").length;
    }));
    await disk.edit(() => original, true);
    await frame();
  });

  await step("culling and pending import", async () => {
    await flushCanvasDocument(file);
    const original = disk.read();
    const far = Math.max(5000, window.innerWidth * 2);
    const outside = newLayer("Frame", "page-1", null, far, 40);
    outside.style.overflow = "visible";
    const inside = newLayer("Rectangle", outside.page, outside.id, 60 - far, 20);
    const mirrored = newLayer("Frame", "page-1", null, far, 200);
    mirrored.style.overflow = "visible";
    mirrored.style.width = "100px";
    const overhang = newLayer("Rectangle", mirrored.page, mirrored.id, far - 20, 20);
    overhang.style.width = "60px";
    const clipped = newLayer("Frame", "page-1", null, far, 440);
    const clippedChild = newLayer("Rectangle", clipped.page, clipped.id, 0, 0);
    await disk.edit(d => ({ ...d, elements: [...d.elements, outside, inside, mirrored, overhang, clipped, clippedChild] }), true);
    api().viewport.setViewport({ x: 0, y: 0, zoom: 1 });
    const node = (l: Layer) => document.querySelector<HTMLElement>(`[data-layer="${l.id}"]`);
    ok("overflow artwork draws even when its frame is off screen", await until(() => !!node(inside) &&
      Math.abs(node(inside)!.getBoundingClientRect().left - board.getBoundingClientRect().left - 60) < 1));
    ok("a wholly off-screen clipped frame is culled", !node(clipped));
    api().select([mirrored.id]);
    await frame();
    button("Flip horizontal").click();
    await frame();
    await flushCanvasDocument(file);
    api().select([]);
    await frame();
    ok("flipped overflow stays visible after deselecting its off-screen frame", !!node(overhang) &&
      Math.abs(node(overhang)!.getBoundingClientRect().left - board.getBoundingClientRect().left - 60) < 1);
    api().select([clippedChild.id]);
    ok("a selected descendant keeps its off-screen ancestor mounted", await until(() => !!node(clipped) && !!node(clippedChild)));

    const session = openCanvasDocument(file);
    const pending = newLayer("Text", "page-1", null, 0, 0);
    pending.text = "Pending import ".repeat(120_000);
    const stream = Blob.prototype.stream;
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    let held = false;
    // At this size the real import validator must read the compressed document.
    Blob.prototype.stream = function () {
      const source = stream.call(this);
      if (held || this.size < 1 << 20) return source;
      held = true;
      return source.pipeThrough(new TransformStream({ async transform(chunk, controller) {
        await gate;
        controller.enqueue(chunk);
      } }));
    };
    const importResult = session.importLayers("page-1", null, [pending]).then(() => "", String);
    try {
      if (!held) throw Error("The import did not wait for size validation.");
      disk.merges = false;
      await disk.draft(d => ({ ...d, pages: d.pages.map(p => ({ ...p, name: p.name + " preview" })) }));
      if (!await until(() => !!session.get().preview)) throw Error("The preview did not open.");
      release();
      const refusal = await importResult;
      ok("a preview that starts during import validation keeps both the lock and saved layers",
        refusal.includes("preview") && !!session.get().preview && !doc().elements.some(l => l.id === pending.id) &&
        !disk.read().elements.some(l => l.id === pending.id), refusal);
    } finally {
      Blob.prototype.stream = stream;
      release();
      await importResult;
      await disk.drop();
      disk.merges = true;
      await disk.edit(() => original, true);
      api().fit();
    }
  });

  await step("conflict", async () => {
    await disk.edit(moved("Back", 5), false);
    const lost = onDisk("Back").x;
    let x = layer("Hero").x;
    key(board, "ArrowRight");
    await frame();
    ok("a save over a changed file asks", await until(() => !!notice("Keep my edits") && !!notice("Reload from disk")));
    notice("Keep my edits")?.click();
    const kept = await until(() => onDisk("Hero").x === x + 1 && !notice("Keep my edits"));
    ok("keeping my edits writes them over the file", kept && onDisk("Back").x !== lost, `file Hero x ${onDisk("Hero").x}, Back x ${onDisk("Back").x}`);

    await disk.edit(moved("Back", 7), false);
    const theirs = onDisk("Back").x;
    x = layer("Hero").x;
    key(board, "ArrowRight");
    await frame();
    await until(() => !!notice("Reload from disk"));
    const confirm = window.confirm;
    window.confirm = () => true;
    notice("Reload from disk")?.click();
    window.confirm = confirm;
    const reloaded = await until(() => layer("Back").x === theirs && !notice("Reload from disk"));
    ok("reloading takes the file's version", reloaded && layer("Hero").x === x, `Back x ${layer("Back").x}, Hero x ${layer("Hero").x}`);
  });

  await step("reopen", async () => {
    await click(row("Hero"));
    button("Align left").click();
    await frame();
    ok("undo has a step after an edit", !off(button("Undo")));
    await until(() => onDisk("Hero").x === layer("Hero").x);
    const before = doc(),
      x = layer("Hero").x;
    await reopen();
    await until(() => !!document.querySelector(".cs-board"));
    await frame();
    ok("reopening reads the file again", doc() !== before && layer("Hero").x === x && x === 0, `Hero x ${layer("Hero").x}`);
    ok("a fresh file has nothing to undo", off(button("Undo")));
  });

  // Styled text (CBN-273). The demo's Card label carries one run, over "2:30 pm".
  await step("rich text", async () => {
    const label = () => layer("Card label");
    const styled = () => {
      const l = label();
      return (l.runs ?? []).map((r) => l.text.slice(r.start, r.end)).join("|");
    };
    const box = () => elOf("Card label").querySelector<HTMLElement>(".cs-text")!;
    const span = [...box().querySelectorAll<HTMLElement>("span")].find((s) => s.textContent === "2:30 pm");
    ok("the board draws a styled run", span?.textContent === "2:30 pm" && getComputedStyle(span).color === "rgb(90, 31, 6)", span ? `${span.textContent} in ${getComputedStyle(span).color}` : "no span");

    let typedHtml = "";
    // Edits the label in place: places the selection by text offsets, types, then leaves the box.
    const type = async (pick: (text: string) => [number, number], insert: string, then?: () => void) => {
      await doubleClick(elOf("Card label"));
      const el = box();
      const [start, end] = pick(label().text);
      const at = (offset: number): [Node, number] => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const length = (n as Text).data.length;
          if (offset <= length) return [n, offset];
          offset -= length;
        }
        return [el, el.childNodes.length];
      };
      const range = document.createRange();
      range.setStart(...at(start));
      range.setEnd(...at(end));
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      document.execCommand("insertText", false, insert);
      then?.();
      typedHtml = el.innerHTML;
      el.blur();
      await frame();
    };
    await type(() => [0, 0], "New ");
    ok("typing before a run moves it", styled() === "2:30 pm", `${JSON.stringify(label().text)} styles ${JSON.stringify(styled())}`);
    await type((t) => [t.indexOf("2:3") + 3, t.indexOf("2:3") + 3], "X");
    ok("typing inside a run grows it", styled() === "2:3X0 pm", `styles ${JSON.stringify(styled())}`);
    await type((t) => [t.indexOf("review"), t.indexOf("review") + 6], "notes");
    ok("replacing text before a run keeps it on its words", label().text === "New Design notes\n2:3X0 pm" && styled() === "2:3X0 pm", `${JSON.stringify(label().text)} styles ${JSON.stringify(styled())}`);
    // A box hides a trailing newline, so browsers pad the last empty line with a filler: a doubled
    // newline or a `<br>`. Neither is text. The box HTML rides in the detail for when this breaks.
    await type((t) => [t.length, t.length], "\n");
    ok("a line break at the end adds one line", label().text === "New Design notes\n2:3X0 pm\n", JSON.stringify(label().text) + " from " + JSON.stringify(typedHtml));
    await type((t) => [t.length, t.length], "\n", () => document.execCommand("delete"));
    ok("Enter then Backspace at the end leaves the text as it was", label().text === "New Design notes\n2:3X0 pm\n", JSON.stringify(label().text) + " from " + JSON.stringify(typedHtml));
    await type((t) => [t.length, t.length], "Room 4");
    ok("typing on a new line leaves the run where it was", label().text === "New Design notes\n2:3X0 pm\nRoom 4" && styled() === "2:3X0 pm", `${JSON.stringify(label().text)} styles ${JSON.stringify(styled())}`);

    // A range picked in the Typography box styles that range alone.
    await click(row("Card label"));
    button("Edit text").click();
    await frame();
    const text = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Text content"]')!;
    text.focus();
    text.setSelectionRange(0, 3);
    // React reads a text box's selection on the key or pointer release that made it, not on the call.
    key(text, "Shift", { shiftKey: true }, "keyup");
    await until(() => !!document.querySelector('input[aria-label="Selection color"]'), 2000);
    const color = document.querySelector<HTMLInputElement>('input[aria-label="Selection color"]');
    if (color) {
      color.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(color, "#2393f1");
      color.dispatchEvent(new Event("input", { bubbles: true }));
      color.blur();
      await frame();
    }
    ok("a selection in the text box styles that range alone", !!color && styled() === "New|2:3X0 pm" && !label().style.color, color ? `styles ${JSON.stringify(styled())}` : "no Selection color field");
    const runs = JSON.stringify(label().runs);
    ok("styled runs reach the file", await until(() => JSON.stringify(disk.read().elements.find((l) => l.name === "Card label")?.runs) === runs), runs);
    await reopen();
    await frame();
    const drawn = [...elOf("Card label").querySelectorAll<HTMLElement>(".cs-text span[style]")].map((span) => span.style.color).filter(Boolean);
    ok("styled runs draw on the board after reopen", drawn.length > 0 && JSON.stringify(layer("Card label").runs) === runs, drawn.join(", ") || "no styled span");
  });

  // `carbon canvas view …`, through the same entry the app's dispatcher calls.
  const view = (args: ViewAction) =>
    canvasWindowPart("editor", { project: file.project, folder: file.folder, canvas: file.name, command: { group: "view", args } }) as Promise<Record<string, unknown> | undefined>;
  const refused = async (args: ViewAction) => {
    try {
      await view(args);
      return "";
    } catch (e) {
      return String(e);
    }
  };
  await step("view commands", async () => {
    const state = async () => (await view({ op: "state" }))!;
    const first = await state();
    ok("view state describes the editor", first.ready === true && first.page === "page-1" && first.tool === "Select" && Array.isArray(first.boardSize), JSON.stringify({ page: first.page, tool: first.tool, layers: first.layers }));

    await view({ op: "select", id: layer("Card").id });
    await frame();
    ok("view select picks the layer", selectedNames().join() === "Card" && (await state()).layer === layer("Card").id, selectedNames().join(", "));
    await view({ op: "tool", tool: "Hand" });
    await frame();
    const hand = document.querySelector(".cs-board")!.getAttribute("data-tool");
    await view({ op: "tool", tool: "Select" });
    ok("view tool switches tools", hand === "hand" && (await state()).tool === "Select", String(hand));
    await view({ op: "zoom", factor: 2 });
    const zoomed = ((await state()).view as { zoom: number }).zoom;
    await view({ op: "fit" });
    const fitted = ((await state()).view as { zoom: number }).zoom;
    ok("view zoom and fit move the view", zoomed === 2 && fitted > 0 && fitted <= 1, `zoom ${zoomed} → ${fitted}`);
    await view({ op: "page", id: "page-2" });
    await frame();
    const paged = (await state()).page;
    await view({ op: "page", id: "page-1" });
    await frame();
    ok("view page changes page", paged === "page-2" && !!row("Home"), String(paged));
    const pen = await refused({ op: "tool", tool: "Pen" });
    ok("view tool takes the vector tools", !pen && api().view().tool === "Pen", pen);
    await view({ op: "tool", tool: "Select" });
    const fold = await refused({ op: "tree", id: layer("Card").id, visibility: "hide" });
    ok("what is not rebuilt is refused in words", fold.endsWith("is not in the new canvas editor yet."), fold);
    ok("an unknown layer is refused", (await refused({ op: "select", id: "nope" })).includes("Unknown layer"));

    await view({ op: "select", id: layer("Hero").id });
    const x = layer("Hero").x;
    key(document.querySelector(".cs-board")!, "ArrowRight");
    await view({ op: "save" });
    const saved = onDisk("Hero").x === x + 1;
    await view({ op: "undo" });
    const undone = onDisk("Hero").x === x;
    await view({ op: "redo" });
    ok("view save, undo and redo write session history to disk", saved && undone && onDisk("Hero").x === x + 1);
    await disk.edit(moved("Hero", 20), false);
    key(document.querySelector(".cs-board")!, "ArrowRight");
    const conflict = await refused({ op: "save" });
    await view({ op: "keep-mine" });
    ok("view keep-mine resolves a conflicting save", conflict.includes("Canvas changed on disk") && onDisk("Hero").x === x + 2);
    await disk.edit(moved("Hero", 7), false);
    await view({ op: "reload" });
    ok("view reload reads the latest file", layer("Hero").x === x + 9);
  });

  // `export-jsx`, `layer html --replace` and `view selection`, on the modules the server runs, in a real browser.
  await step("code round trip", async () => {
    await view({ op: "select", id: layer("Home").id });
    const picked = (await view({ op: "selection" })) as { page: string; layers: { id: string; name: string; kind: string; parent: string | null }[] };
    ok("view selection names the selected layers", picked.page === "page-1" && picked.layers.length === 1 &&
      picked.layers[0].name === "Home" && picked.layers[0].kind === "Frame" && picked.layers[0].parent === null, JSON.stringify(picked));

    const saved = disk.read();
    const home = saved.elements.find((l) => l.name === "Home")!;
    const { jsx } = exportCode(saved, home, {});
    const subtree = (d: Document) => {
      const ids = new Set([home.id]);
      for (let size = 0; size !== ids.size; ) {
        size = ids.size;
        for (const l of d.elements) if (l.parent && ids.has(l.parent)) ids.add(l.id);
      }
      return d.elements.filter((l) => ids.has(l.id));
    };
    const canonical = (value: unknown): string => JSON.stringify(value, (_, v) =>
      v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v) ?? "undefined";
    const differences = (before: Layer[], after: Document) => {
      const byId = new Map(after.elements.map((l) => [l.id, l]));
      return before.flatMap((l) => {
        const next = byId.get(l.id);
        if (!next) return [l.name + " lost its id"];
        const flat = (x: Layer) => {
          const { style, ...rest } = x;
          return { ...rest, ...Object.fromEntries(Object.entries(style).map(([k, v]) => ["style." + k, v])) } as Record<string, unknown>;
        };
        const a = flat(l), b = flat(next);
        return [...new Set([...Object.keys(a), ...Object.keys(b)])]
          .filter((k) => canonical(a[k]) !== canonical(b[k]))
          .map((k) => `${l.name}.${k}: ${canonical(a[k]).slice(0, 80)} → ${canonical(b[k]).slice(0, 80)}`);
      });
    };
    const same = structuredClone(saved);
    importHtml(same, { markup: jsx, replace: home.id });
    const unchanged = differences(subtree(saved), same);
    ok("export-jsx written back with --replace changes nothing", unchanged.length === 0 && subtree(same).map((l) => l.id).join() === subtree(saved).map((l) => l.id).join(), unchanged.slice(0, 4).join("; "));
    ok("the replaced group keeps its place among its siblings", same.elements.indexOf(same.elements.find((l) => l.id === home.id)!) === saved.elements.indexOf(home));
    // Hugging and auto-layout frames, vectors in a flow and loose layers, each written back over itself.
    const others = saved.elements.filter((l) => !l.parent && l !== home).flatMap((root) => {
      const copy = structuredClone(saved);
      try {
        importHtml(copy, { markup: exportCode(saved, root, {}).jsx, replace: root.id });
      } catch (e) {
        return [root.name + ": " + String(e)];
      }
      const ids = new Set([root.id]);
      for (const l of saved.elements) if (l.parent && ids.has(l.parent)) ids.add(l.id);
      return differences(saved.elements.filter((l) => ids.has(l.id)), copy);
    });
    ok("every top-level layer in the demo round-trips", others.length === 0, others.slice(0, 4).join("; "));

    const responsive = newLayer("Frame", home.page, home.id, 12, 15);
    Object.assign(responsive.style, { width: "50%", height: "auto" });
    const react = newLayer("React", home.page, responsive.id, 0, 0);
    react.code = 'export default function Message() { return <div><p>Hello</p></div>; }';
    react.css = "p { color: red }";
    react.style.height = "fit-content";
    const paint = newLayer("Rectangle", home.page, responsive.id, 0, 48);
    const shadow = newEffect("Shadow");
    shadow.enabled = false;
    paint.effects.unshift(shadow);
    const gradient = paint.effects[1];
    Object.assign(gradient.fields, { type: "Radial", color: "@brand", opacity: "@fade", end: "#fafafa", angle: "75deg" });
    gradient.stops = [{ id: "mid", color: "@named-color", at: "40%" }];
    paint.style.borderRadius = "@named-radius";
    const fixtures: Document = { ...saved, elements: [...saved.elements, responsive, react, paint], tokens: [
      { id: "brand", name: "Brand primary", kind: "Color", value: "#123456" },
      { id: "fade", name: "Shared token", kind: "Opacity", value: "40%" },
      { id: "named-color", name: "Shared token", kind: "Color", value: "#dd5544" },
      { id: "named-radius", name: "Shared token", kind: "Radius", value: "6px" },
    ] };
    const roundTrip = (root: Layer) => {
      const exported = exportCode(fixtures, root, {});
      const copy = structuredClone(fixtures);
      importHtml(copy, { markup: exported.jsx, replace: root.id });
      return { copy, ...exported };
    };
    const nested = roundTrip(responsive);
    const rootReact = roundTrip(react);
    const reactDiff = [...differences([react], nested.copy), ...differences([react], rootReact.copy)];
    ok("React source, CSS and layer survive nested and root exports", !reactDiff.length &&
      nested.files["CanvasLayer1.tsx"] === react.code && rootReact.files["CanvasLayer0.tsx"] === react.code &&
      rootReact.files["CanvasLayer0.css"] === react.css, reactDiff.join("; "));
    const responsiveDiff = differences([responsive], nested.copy);
    ok("authored percentage and auto sizes survive a selected child export", !responsiveDiff.length, responsiveDiff.join("; "));
    const paintDiff = differences([paint], nested.copy);
    ok("token-bound paint, opacity and radius round-trip with all effect and stop IDs", !paintDiff.length, paintDiff.join("; "));
    const painted = structuredClone(fixtures);
    importHtml(painted, { markup: nested.jsx.replace(' 40%,', ' 45%,'), replace: responsive.id });
    const changedGradient = painted.elements.find(l => l.id === paint.id)?.effects[1];
    ok("editing a gradient stop in CSS keeps its id and the hidden effect fields", changedGradient?.id === gradient.id &&
      changedGradient.fields.angle === "75deg" && changedGradient.stops?.[0].id === "mid" && changedGradient.stops[0].at === "45%");

    const edited = jsx.replace('{"Good morning"}', '{"Good evening"}').replace('"background":"#ff7a45"', '"background":"linear-gradient(90deg, #ff7a45, #2f6bff)"');
    const next = structuredClone(saved);
    importHtml(next, { markup: edited, replace: home.id });
    const changed = differences(subtree(saved), next);
    const fill = next.elements.find((l) => l.name === "Card")!.effects[0];
    ok("an edit to the code changes that and nothing else", changed.length === 2 && changed.every((d) => d.startsWith("Title.text") || d.startsWith("Card.effects")) &&
      fill.fields.type === "Linear" && fill.fields.end === "#2f6bff", changed.join("; "));
    await disk.edit(() => next, true);
    ok("the edited code draws on the board", await until(() => elOf("Title").textContent === "Good evening"));

    const added = structuredClone(disk.read());
    const ids = importHtml(added, { page: "page-1", parent: home.id, markup: '<div style={{display: "flex", gap: 8}}>\n  <span style={{color: "#123456"}}>{"Inbox"}</span>\n</div>' });
    const [row, text] = ids.map((id: string) => added.elements.find((l) => l.id === id)!);
    ok("layer html takes new JSX", ids.length === 2 && row.style.gap === "8px" && row.style.flexDirection === "row" && text.text === "Inbox" && text.effects[0].fields.color === "#123456",
      canonical({ gap: row.style.gap, text: text.text }));
    let refusal = "";
    try {
      importHtml(structuredClone(saved), { markup: "<div>{items.map(i => i)}</div>", replace: home.id });
    } catch (e) {
      refusal = String(e);
    }
    ok("JSX that would need running is refused", refusal.includes("literal"), refusal);

    // A kept vector resized in code scales its path to match, as `layer style` does.
    const vector = saved.elements.find((l) => l.kind === "Vector" && l.path);
    if (vector?.path) {
      const resized = structuredClone(saved);
      const wider = vector.path.width * 2;
      const code = exportCode(saved, vector, {}).jsx.replace(/"width":"[\d.]+px"/, `"width":"${wider}px"`);
      importHtml(resized, { markup: code, replace: vector.id });
      const after = resized.elements.find((l) => l.id === vector.id)!;
      ok("a vector resized in code scales its path", after.path?.width === wider && after.style.width === wider + "px" && after.path.d !== vector.path.d,
        canonical({ width: after.style.width, path: after.path?.width }));
    } else ok("a vector resized in code scales its path", false, "no vector in the demo");

    // Hand-written markup with no id on its root keeps the replaced layer's id, and only that.
    const fresh = structuredClone(saved);
    const [rootId, ...rest] = importHtml(fresh, { markup: '<div style="display:flex;gap:4px"><span>New</span></div>', replace: home.id });
    const root = fresh.elements.find((l) => l.id === rootId)!;
    const kids = fresh.elements.filter((l) => l.parent === home.id);
    ok("a root with no id keeps the replaced layer's id alone", rootId === home.id && root.name !== "Home" && kids.length === 1 && kids[0].id === rest[0] &&
      !subtree(saved).some((l) => l !== home && fresh.elements.some((f) => f.id === l.id)),
      canonical({ rootId, name: root.name, kids: kids.length }));
    const card = saved.elements.find((l) => l.name === "Card")!;
    const drawn = structuredClone(saved);
    const [svgId, ...parts] = importHtml(drawn, { markup: '<svg width="20" height="20" viewBox="0 0 20 20"><path d="M0 0L20 20" stroke="red"/></svg>', replace: card.id });
    // An imported svg is a frame of vectors, so its parts must follow the frame onto the kept id.
    const orphans = drawn.elements.filter((l) => l.parent && !drawn.elements.some((p) => p.id === l.parent));
    const under = parts.filter((id) => drawn.elements.find((l) => l.id === id)?.parent === card.id);
    ok("an svg root with no id keeps it too, with its parts under it", svgId === card.id && under.length > 0 && orphans.length === 0,
      canonical({ svgId, card: card.id, under: under.length, orphans: orphans.length }));

    // An agent command saves the reader's last edit at once, before the editor's own debounce would.
    await view({ op: "select", id: layer("Hero").id });
    const x = onDisk("Hero").x;
    key(document.querySelector(".cs-board")!, "ArrowRight");
    const receipt = await flushCanvasDocument(file);
    ok("an agent command saves the editor's pending edit first", receipt.status === "saved" && onDisk("Hero").x === x + 1, `${x} → ${onDisk("Hero").x}`);
    ok("a clean editor confirms the current revision", (await flushCanvasDocument(file)).status === "clean");
    await disk.edit(moved("Hero", 20), false);
    key(document.querySelector(".cs-board")!, "ArrowRight");
    const rejected = await flushCanvasDocument(file).then(() => "", String);
    ok("agent flush refuses a save conflict", rejected.includes("conflict") && onDisk("Hero").x === x + 21, rejected);
    await view({ op: "reload" });
  });

  // Last, since it leaves the board on the Poster page. An agent's preview, on the real session path.
  await step("agent preview", async () => {
    let finished = false;
    const saves = disk.saves();
    const sentBefore = disk.sent.length;
    const known = new Set(doc().elements.map((l) => l.id));
    const firstAppearance = new Map<string, boolean>();
    const board = document.querySelector(".cs-board")!;
    const observer = new MutationObserver(() => {
      for (const el of board.querySelectorAll<HTMLElement>(".cs-layer")) {
        const id = el.dataset.layer!;
        if (known.has(id) || firstAppearance.has(id)) continue;
        const body = el.querySelector(":scope > .cs-text, :scope > .cs-vector, :scope > .cs-video, :scope > .cs-placeholder");
        firstAppearance.set(id, el.hasAttribute("data-building") && (!body || getComputedStyle(body).visibility === "hidden"));
      }
    });
    observer.observe(board, { childList: true, subtree: true });
    const run = agentBuildsPoster(api(), disk, { pause: 160 }).finally(() => (finished = true));
    // Sample the whole run: one moment can land between drafts, a run of them cannot.
    let skeletons = 0,
      withCursor = 0,
      boxed = 0;
    let name = "", note = "";
    while (!finished) {
      await new Promise((r) => setTimeout(r, 25));
      skeletons = Math.max(skeletons, document.querySelectorAll(".cs-layer[data-building]").length);
      if (shown(".cs-agent-cursor").length) {
        withCursor++;
        name ||= document.querySelector<HTMLElement>(".cs-agent-cursor")?.dataset.name ?? "";
        const box = document.querySelector<HTMLElement>(".cs-agent-selection");
        if (box && box.style.display !== "none") boxed++;
      }
      // The name arrives with the session lookup, so the notice is read once it has settled.
      note = document.querySelector("[data-testid=canvas-agent-notice]")?.textContent || note;
    }
    await run;
    observer.disconnect();
    const expected = posterLayers("page-poster").length;
    ok("each new poster layer first appears as a skeleton", firstAppearance.size === expected && [...firstAppearance.values()].every(Boolean),
      `${[...firstAppearance.values()].filter(Boolean).length} of ${expected} layers`);
    await new Promise((r) => setTimeout(r, 700));
    ok("a draft's layers arrive as skeletons", skeletons > 0, `up to ${skeletons} at once`);
    ok("the agent's cursor carries its name", name === "Claude", name || "no cursor seen");
    // The cursor is up a beat before its first visit, and between drafts it rests where it was.
    ok("its selection holds while it works", withCursor > 0 && boxed / withCursor > 0.8, `${boxed} of ${withCursor} samples`);
    ok("a notice says who is editing", note.startsWith("Claude is editing"), note);
    ok("the preview ends clean", !document.querySelector(".cs-layer[data-building]") && !shown(".cs-agent-cursor").length && !document.querySelector("[data-testid=canvas-agent-notice]"));
    const built = (d: Document) => d.elements.filter((l) => l.page === "page-poster").length;
    ok("saving the preview writes the file", built(disk.read()) === expected && built(doc()) === expected, `${built(disk.read())} layers on disk`);
    ok("the preview did not go through the editor's save", disk.saves() === saves, `${disk.saves() - saves} editor saves`);
    const whole = disk.sent.slice(sentBefore).filter((how) => how === "whole").length;
    ok("each draft came as what changed, never whole", disk.sent.length > sentBefore && !whole, `${whole} of ${disk.sent.length - sentBefore} whole`);

    const posterLayer = (d: Document, name: string) => d.elements.find((l) => l.page === "page-poster" && l.name === name)!;
    const title = posterLayer(doc(), "Title");
    await openAll();
    await click(row("Title"));
    key(board, "ArrowRight");
    ok("the board takes edits again after save", await until(() => posterLayer(disk.read(), "Title").x === title.x + 1));

    const subtitle = posterLayer(doc(), "Subtitle");
    await view({ op: "tool", tool: "Text" });
    await disk.draft((d) => ({ ...d, elements: d.elements.filter((l) => l.id !== subtitle.id) }));
    if (!await until(() => !!document.querySelector("[data-testid=canvas-agent-notice]") && !row("Subtitle")))
      throw Error("The subtitle preview did not open.");
    await click(row("Title"));
    const picked = api().view().selected.includes(title.id);
    key(board, "Backspace");
    key(board, "f");
    const undo = await refused({ op: "undo" });
    ok("the board selects in a drafted frame and refuses to change it",
      picked && api().view().doc.elements.some((l) => l.id === title.id) && undo.includes("locked"), undo);
    ok("the drawing tools stay for the rest of the canvas", !off(button("Frame")) && api().view().tool === "Frame");
    api().setTool("select");

    await view({ op: "pan", x: 17, y: 29 });
    const pan = api().view().viewport;
    await view({ op: "zoom", factor: 0.75 });
    ok("pan and zoom work during a preview", pan.x === 17 && pan.y === 29 && api().view().viewport.zoom === 0.75);
    const marker = newLayer("Rectangle", "page-poster", null, 30, 30);
    const addMarker = (d: Document) => ({ ...d, elements: [...d.elements.filter((l) => l.id !== subtitle.id), marker] });
    await disk.draft(addMarker);
    const markerOnBoard = () => board.querySelector(`[data-layer="${marker.id}"]`);
    const revealed = await until(() => !!markerOnBoard() && !markerOnBoard()!.hasAttribute("data-building") && shown(".cs-agent-cursor").length > 0);
    await view({ op: "page", id: "page-2" });
    await frame();
    ok("switching pages hides the other page's cursor and selection", revealed && !shown(".cs-agent-cursor").length && !shown(".cs-agent-selection").length);
    await view({ op: "page", id: "page-poster" });
    await frame();
    await disk.draft(addMarker, "demo-codex");
    ok("a new owner starts its own preview even when the draft content matches", await until(() =>
      markerOnBoard()?.hasAttribute("data-building") === true && document.querySelector("[data-testid=canvas-agent-notice]")?.textContent?.startsWith("Codex is editing") === true));
    await disk.drop();
    await frame();
    ok("a dropped preview restores the saved layer", !!row("Subtitle") && !document.querySelector("[data-testid=canvas-agent-notice]"));
    await view({ op: "undo" });
    ok("the board takes edits again after cancel", posterLayer(disk.read(), "Title").x === title.x);
  });
  await step("unfinished draft", async () => {
    const notice = () => document.querySelector<HTMLElement>("[data-testid=canvas-agent-notice]");
    const says = (text: string) => until(() => !!notice()?.textContent?.includes(text));
    const choose = async (label: string) => click([...notice()!.querySelectorAll("button")].find((b) => b.textContent === label)!);
    const choices = () => [...(notice()?.querySelectorAll("button") ?? [])].map((b) => b.textContent).join();
    const pages = () => [...document.querySelectorAll(".ce-page-name")].map((l) => l.textContent).join();
    const before = disk.read();
    const extend = (name: string) => (d: Document): Document => ({
      ...d,
      pages: [...d.pages, { id: "draft-" + name, name, background: "#ffffff" }],
      tokens: [...d.tokens, { id: "token-" + name, kind: "Color", name, value: "#ff3366" }],
    });
    const added = newLayer("Rectangle", api().view().page, null, 60, 60);

    await disk.draft(extend("Kept"));
    await disk.draft((d) => ({ ...d, elements: [...d.elements, added] }));
    ok("a draft being edited offers only Stop", await says("Claude is editing") && choices() === "Stop");
    await until(() => shown(".cs-agent-cursor").length > 0);
    await disk.rest();
    ok("a draft left unfinished offers Keep and Discard", await says("Claude left an unfinished draft") && choices() === "Keep,Discard", notice()?.textContent ?? "");
    ok("the agent leaves the board and its layers finish", await until(() => !shown(".cs-agent-cursor").length && !document.querySelector(".cs-layer[data-building]")));
    ok("the draft stays on the board, locked and unsaved", pages().includes("Kept") && api().holds([added.id]) && JSON.stringify(disk.read()) === JSON.stringify(before));
    await reopen();
    ok("reopening the canvas finds the draft waiting", await says("unfinished draft") && pages().includes("Kept"));

    await disk.draft(extend("More"));
    ok("the agent can pick its draft up again", await says("Claude is editing") && choices() === "Stop" && pages().includes("Kept") && pages().includes("More"));
    await disk.rest();
    await says("unfinished draft");
    await choose("Keep");
    ok("Keep saves the draft", await until(() => !notice()) && disk.read().tokens.some((t) => t.name === "More") && disk.read().elements.some((l) => l.id === added.id));
    ok("the board takes edits after Keep", !off(button("Frame")) && pages().includes("More"));

    await view({ op: "undo" });
    ok("one undo takes the Keep back", await until(() => !pages().includes("Kept") && !pages().includes("More") && !disk.read().elements.some((l) => l.id === added.id)));
    await view({ op: "redo" });
    ok("and redo brings it back", await until(() => pages().includes("Kept") && pages().includes("More") && disk.read().elements.some((l) => l.id === added.id)));

    const kept = JSON.stringify(disk.read());
    await disk.draft(extend("Dropped"));
    await disk.rest();
    await says("unfinished draft");
    await choose("Discard");
    ok("Discard puts the saved canvas back", await until(() => !notice()) && !pages().includes("Dropped") && JSON.stringify(disk.read()) === kept);

    disk.merges = false;
    await disk.draft(extend("Late"));
    await disk.rest();
    await says("unfinished draft");
    ok("a server that can't merge has the whole canvas locked, and says what unlocks it",
      off(button("Frame")) && (await refused({ op: "undo" })).includes("Keep or discard"));
    await disk.edit((d) => ({ ...d, tokens: d.tokens.map((t) => ({ ...t, value: "#112233" })) }), true);
    ok("a canvas changed since can only discard the draft", await says("can't be kept") && choices() === "Discard" && !pages().includes("Late") && !off(button("Frame")));
    await choose("Discard");
    await until(() => !notice());
    disk.merges = true;
    await disk.edit(() => before, true);
  });
  await step("edits beside a draft", async () => {
    const notice = () => document.querySelector<HTMLElement>("[data-testid=canvas-agent-notice]");
    const says = (text: string) => until(() => !!notice()?.textContent?.includes(text));
    const choose = async (label: string) => click([...notice()!.querySelectorAll("button")].find((b) => b.textContent === label)!);
    const board = document.querySelector(".cs-board")!;
    const on = (name: string) => api().view().doc.elements.find((l) => l.name === name)!;
    // The poster page has a Title too.
    const titleId = layer("Title").id;
    const retitle = (text: string) => (d: Document): Document => ({ ...d, elements: d.elements.map((l) => (l.id === titleId ? { ...l, text } : l)) });
    const settled = () => until(() => openCanvasDocument(file).get().doc !== null && !openCanvasDocument(file).get().saving);
    api().setPage("page-1");
    await frame();
    await view({ op: "save" });
    const before = disk.read();
    const title = onDisk("Title").text;
    try {
      await disk.draft(retitle("Drafted"));
      ok("the notice names the frame and offers Stop", await says("Claude is editing “Home”") && !!notice()!.querySelector("button"), notice()?.textContent ?? "");

      const card = on("Card");
      await drag(elOf("Card"), center(elOf("Card")), 40, 0);
      await click(row("Card"));
      const inert = !!document.querySelector(".cs-inspector-body[inert]");
      key(board, "Backspace");
      await frame();
      ok("the drafted frame takes no drag or delete", on("Card")?.x === card.x && inert && document.querySelector(".cs-inspector")!.textContent!.includes("locked until"));
      const held = JSON.stringify(on("Card"));
      api().toggleHidden();
      api().flip(true);
      api().reorder("front");
      ok("nor a hide, flip or restack", JSON.stringify(on("Card")) === held && api().view().doc.elements.filter((l) => l.parent === on("Home").id).at(-1)!.name !== "Card");
      const menu = async (name: string) => {
        const at = center(row(name));
        pointer(row(name), "contextmenu", at.x, at.y, { button: 2, buttons: 2 });
        await until(() => !!document.querySelector('[role="menuitem"]'));
        const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
        const on = items.filter((i) => !i.hasAttribute("data-disabled")).map((i) => i.childNodes[1].textContent).join();
        key(items[0], "Escape");
        await until(() => !document.querySelector('[role="menuitem"]'));
        return on;
      };
      await click(row("Card"));
      const alone = await menu("Card");
      await click(row("Note"), { shiftKey: true });
      const beside = await menu("Note");
      ok("its menu offers a copy alone, and with a layer beside it what that one can take", alone === "Copy" && beside === "Copy,Duplicate,Hide,Lock,Delete", `${alone} / ${beside}`);
      const both = () => JSON.stringify([on("Card"), on("Note")]);
      const were = both(), corner = document.querySelector('.cs-handle[data-resize-handle="se"]')!;
      await drag(corner, center(corner), 40, 40);
      ok("the two don't resize together, and the notice says why", both() === were && [...document.querySelectorAll(".cs-notice")].some((n) => n.textContent!.includes("locked until")));
      ok("its row has no lock to press", !!row("Card").querySelector("[data-lock]:disabled") && !row("Note").querySelector("[data-lock]:disabled"));
      await doubleClick(row("Card").querySelector("[data-name]")!);
      ok("nor a name to type", !document.querySelector(".cs-row-name"));
      api().select([]);
      await click(row("Card"));
      key(board, "Enter");
      api().edit(on("Card label").id);
      ok("and opens no text", api().view().editing === null);

      const x = on("Note").x;
      await drag(elOf("Note"), center(elOf("Note")), 60, 0);
      ok("a layer outside it drags as ever", on("Note").x > x && !document.querySelector(".cs-inspector-body[inert]") && !document.querySelector(".cs-inspector")!.textContent!.includes("locked until"), `x ${x} → ${on("Note").x}`);
      ok("the file gets the edit and not the draft", await until(() => onDisk("Note").x === on("Note").x) && onDisk("Title").text === title && on("Title").text === "Drafted");

      await disk.draft(retitle("Drafted more"));
      const drew = () => api().view().doc.elements.length, layersThen = drew(), spot = center(elOf("Card"));
      key(board, "r");
      await until(() => board.getAttribute("data-tool") === "Rectangle");
      await drag(document.elementFromPoint(spot.x, spot.y)!, spot, 30, 20);
      ok("a shape drawn over the drafted frame is refused, and the notice says why", drew() === layersThen && [...document.querySelectorAll(".cs-notice")].some((n) => n.textContent!.includes("locked until")));
      api().setTool("select");
      await frame();
      const dropped = new DataTransfer();
      dropped.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>'], "a.svg", { type: "image/svg+xml" }));
      document.elementFromPoint(spot.x, spot.y)!.dispatchEvent(new DragEvent("drop", { dataTransfer: dropped, clientX: spot.x, clientY: spot.y, bubbles: true, cancelable: true }));
      const lands = await until(() => drew() > layersThen), landed = api().view().doc.elements.find((l) => l.id === api().view().selected[0]);
      ok("a file dropped on it lands on the page beside it", lands && landed?.parent === null, landed?.name);
      api().undo();
      ok("and undo takes the file away", await until(() => drew() === layersThen));
      ok("the agent drafts on over the edit", await until(() => on("Title").text === "Drafted more") && on("Note").x > x && onDisk("Note").x > x);
      const edited = on("Note").x;

      await view({ op: "page", id: "page-2" });
      await frame();
      const count = disk.read().elements.length;
      key(board, "r");
      const r = board.getBoundingClientRect();
      await drag(board, { x: r.left + 260, y: r.top + 260 }, 90, 60);
      ok("another page takes a new layer", await until(() => disk.read().elements.length === count + 1) && disk.read().elements.at(-1)!.page === "page-2");
      await view({ op: "undo" });
      ok("undo takes it back and leaves the draft", await until(() => disk.read().elements.length === count) && on("Title").text === "Drafted more");
      await view({ op: "page", id: "page-1" });
      await frame();

      // The agent saves while an edit is still on its way to the file.
      await click(elOf("Note"));
      key(board, "ArrowRight");
      await disk.commit();
      ok("the agent's save and an edit in flight go together",
        await until(() => !notice() && onDisk("Note").x === edited + 1 && onDisk("Title").text === "Drafted more") && !openCanvasDocument(file).get().conflict,
        `Note ${onDisk("Note").x} (want ${edited + 1}), Title ${onDisk("Title").text}`);
      await settled();

      await disk.draft(retitle("Halfway"));
      await says("Claude is editing");
      await choose("Stop");
      ok("Stop ends the drafting and offers Keep and Discard", await says("left an unfinished draft") && await until(() => !shown(".cs-agent-cursor").length));
      ok("the agent can't draft on", (await disk.draft(retitle("Again")).then(() => "", String)).includes("stopped"));
      await click(elOf("Note"));
      key(board, "ArrowRight");
      await frame();
      await choose("Keep");
      ok("Keep saves the draft with an edit made beside it", await until(() => !notice() && onDisk("Title").text === "Halfway" && onDisk("Note").x === edited + 2),
        `Note ${onDisk("Note").x} (want ${edited + 2}), Title ${onDisk("Title").text}`);
      await disk.rest();

      await disk.draft(retitle("Dropped"));
      await says("Claude is editing");
      await choose("Stop");
      await says("left an unfinished draft");
      await choose("Discard");
      ok("Stop then Discard brings the frame back, unlocked", await until(() => !notice() && on("Title").text === "Halfway") && !api().holds([on("Card").id]));
    } finally {
      await disk.rest();
      await disk.drop();
      await settled();
      await disk.edit(() => before, true);
      await frame();
    }
  });
  await step("typing beside a draft", async () => {
    const notice = () => document.querySelector<HTMLElement>("[data-testid=canvas-agent-notice]");
    const board = document.querySelector(".cs-board")!;
    const session = openCanvasDocument(file);
    const change = (name: string, patch: Partial<Layer>) => (d: Document): Document => ({ ...d, elements: d.elements.map((l) => (l.id === layer(name).id ? { ...l, ...patch } : l)) });
    const type = async (name: string, text: string) => {
      api().select([layer(name).id]);
      api().edit(layer(name).id);
      await until(() => (document.activeElement as HTMLElement | null)?.isContentEditable === true);
      document.execCommand("insertText", false, text);
    };
    // What a reader typing on would press next, wherever the focus is by then.
    const typeOn = async () => {
      for (let i = 0; i < 3; i++) {
        key(document.activeElement ?? document.body, "Backspace");
        await frame();
      }
    };
    const choose = async (label: string) => {
      const button = [...notice()!.querySelectorAll("button")].find((b) => b.textContent === label)!;
      pointer(button, "pointerdown", center(button).x, center(button).y);
      (document.activeElement as HTMLElement).blur();
      button.focus();
      button.click();
      await until(() => ![...(notice()?.querySelectorAll("button") ?? [])].some((b) => b.textContent === label));
    };
    api().setPage("page-1");
    await frame();
    await view({ op: "save" });
    const before = disk.read();
    const count = before.elements.length;
    try {
      await type("Card label", "Typed over");
      await disk.draft(change("Card", { x: 60 }));
      await typeOn();
      ok("typing cut short by a draft is saved", await until(() => onDisk("Card label").text === "Typed over") && await until(() => !!session.lock()?.roots.has(layer("Home").id)), onDisk("Card label").text);
      ok("and the next Backspace deletes no layer", doc().elements.length === count && !board.hasAttribute("data-focus-given") && api().view().editing === null);
      for (const answer of ["Stop", "Keep"]) {
        await type("Note text", "Before " + answer);
        await choose(answer);
        await typeOn();
        ok(`typing cut short by ${answer} is saved, and Backspace deletes no layer`, await until(() => onDisk("Note text").text === "Before " + answer) && doc().elements.length === count && !session.get().conflict, onDisk("Note text").text);
      }
      await disk.rest();
      await disk.draft(change("Card", { x: 70 }));
      await disk.rest();
      await until(() => !!notice()?.textContent?.includes("unfinished"));
      await type("Note text", "Before Discard");
      await choose("Discard");
      await typeOn();
      ok("typing cut short by Discard is saved, and Backspace deletes no layer", await until(() => onDisk("Note text").text === "Before Discard") && doc().elements.length === count && onDisk("Card").x === 60, `${onDisk("Note text").text}, Card ${onDisk("Card").x}`);
    } finally {
      await disk.rest();
      await disk.drop();
      await until(() => !session.get().saving);
      await disk.edit(() => before, true);
      await frame();
    }
  });
  await step("Ask and comments", async () => {
    await view({ op: "page", id: "page-2" });
    await frame();
    await view({ op: "zoom", factor: 1.25 });
    await view({ op: "pan", x: 16, y: 22 });
    await frame();
    const board = document.querySelector<HTMLElement>(".cs-board")!;
    const pin = () => board.querySelector<HTMLButtonElement>(".ce-comment-pin");
    const findButton = (text: string) => [...board.querySelectorAll("button")].find(b => b.textContent === text)!;
    const origin = board.getBoundingClientRect();
    const savedPin = () => disk.read().pages.find(p => p.id === "page-2")!.comments![0];
    const savedCount = savedPin().replies?.length ?? 0;
    const at = pin()!.getBoundingClientRect();
    ok("saved pin follows the viewport", Math.abs(at.left - origin.left - (16 + 65 * 1.25)) < 1 &&
      Math.abs(at.bottom - origin.top - (22 + 65 * 1.25)) < 1);
    pin()!.click();
    await frame();
    const reply = board.querySelector<HTMLInputElement>('[aria-label="Reply to thread"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(reply, "Keep this corner.");
    reply.dispatchEvent(new Event("input", { bubbles: true }));
    await frame();
    findButton("Reply").click();
    await view({ op: "save" });
    ok("thread reply is saved through the session", savedPin().replies?.length === savedCount + 1 &&
      savedPin().replies?.at(-1)?.text === "Keep this corner.");
    findButton("Resolve").click();
    await frame();
    ok("resolving hides the saved pin", !pin());
    findButton("Show resolved").click();
    await frame();
    if (!board.querySelector(".ce-comment-box")) {
      pin()!.click();
      await frame();
    }
    findButton("Reopen").click();
    await view({ op: "save" });
    ok("resolved threads can be shown and reopened", savedPin().status === "open");
    findButton("Send thread to chat").click();
    ok("the thread can be sent from its pin", await until(() => !!document.querySelector("[data-testid=sent-thread]")));
    await canvasWindowPart("markup", { ...file, canvas: file.name, command: { group: "comment", args: { op: "send", id: "scratch-note" } } });
    ok("comment send carries the thread and its picture", await until(() => document.querySelector("[data-testid=sent-thread]")?.textContent?.includes("Keep this corner.") === true));
    const sampleThread = async () => {
      const image = new Image();
      image.src = "data:image/png;base64," + disk.threadCrop();
      await image.decode();
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.canvas.width = image.width;
      ctx.canvas.height = image.height;
      ctx.drawImage(image, 0, 0);
      return [...ctx.getImageData(Math.floor(image.width / 2) + 12, Math.floor(image.height / 2), 1, 1).data].join(",");
    };
    const visiblePixel = await sampleThread();
    const panDistance = Math.max(5000, board.clientWidth * 2);
    await view({ op: "pan", x: 16 + panDistance, y: 22 + panDistance });
    const culled = await until(() => !board.querySelector(`[data-layer="${layer("Lonely box").id}"]`));
    await canvasWindowPart("markup", { ...file, canvas: file.name, command: { group: "comment", args: { op: "send", id: "scratch-note" } } });
    const offscreenPixel = await sampleThread();
    ok("a saved comment's crop includes artwork after it leaves the viewport", culled &&
      visiblePixel === "47,107,255,255" && offscreenPixel === visiblePixel, visiblePixel + " → " + offscreenPixel);
    await view({ op: "pan", x: 16, y: 22 });
    await disk.draft(d => ({ ...d, pages: d.pages.map(p => p.id === "page-2" ? { ...p, name: "Scratch preview" } : p) }));
    await until(() => !!document.querySelector("[data-testid=canvas-agent-notice]"));
    ok("a draft of one page's settings holds its comments and leaves Ask", !!board.querySelector("input[aria-label='Reply to thread']:disabled") && !off(button("Ask")));
    disk.merges = false;
    await openCanvasDocument(file).load(true);
    await until(() => off(button("Ask")));
    ok("an agent preview locks replies and resolving", !!board.querySelector("input[aria-label='Reply to thread']:disabled") &&
      !!board.querySelector(".ce-thread-status:disabled") && off(button("Ask")));
    const lockedAnnotation = await Promise.resolve().then(() => canvasWindowPart("ask", { ...file, canvas: file.name,
      command: { group: "view", args: { op: "annotate", x: 0, y: 0, width: 10, height: 10, note: "Locked" } } })).then(() => "", String);
    ok("view annotate respects the preview lock", lockedAnnotation.includes("locked") && !readAnnotations("demo-canvas").length);
    await disk.drop();
    disk.merges = true;
    await frame();
    pin()!.click();
    await frame();

    clearAnnotations("demo-canvas");
    key(board, "c");
    await frame();
    const overlay = board.querySelector("carbon-annotate")!.shadowRoot!;
    const r = board.getBoundingClientRect();
    const pick = { x: r.left + 130, y: r.top + 140 };
    await drag(board, pick, 30, 20);
    const note = overlay.querySelector("textarea")!;
    note.value = "Check this region";
    note.dispatchEvent(new Event("input"));
    overlay.querySelector<HTMLButtonElement>('[aria-label="Save comment"]')!.click();
    const refresh = [...document.querySelectorAll("button")].find(b => b.textContent === "Hold ⌥")!;
    refresh.click();
    await frame();
    refresh.click();
    await frame();
    ok("Ask retains its batch when the host refreshes the same file", board.querySelector("carbon-annotate")?.shadowRoot === overlay &&
      overlay.querySelector(".marker")?.textContent === "1");
    for (const type of ["mousedown", "mouseup"]) pointer(board, type, pick.x, pick.y);
    note.value = "Check this layer";
    note.dispatchEvent(new Event("input"));
    overlay.querySelector<HTMLButtonElement>('[aria-label="Send annotations to the chat"]')!.click();
    await until(() => readAnnotations("demo-canvas").length === 2 && readAnnotations("demo-canvas").every(a => !a.preparing));
    const [region, element] = readAnnotations("demo-canvas");
    ok("Ask adds a region and a layer to the draft in order", region?.note === "Check this region" && region.target.kind === "region" &&
      element?.target.kind === "element" && element.target.selector === layer("Lonely box").id && element.note === "Check this layer" && api().view().tool === "select");
    ok("the region uses page coordinates at the current zoom", !!region && Math.abs(region.rect.x - (130 - 16) / 1.25) < 1 &&
      Math.abs(region.rect.y - (140 - 22) / 1.25) < 1 && region.rect.width === 24 && region.rect.height === 16);
    const image = new Image();
    image.src = region?.crop?.preview ?? "";
    await image.decode();
    const sample = document.createElement("canvas").getContext("2d")!;
    sample.drawImage(image, 0, 0);
    const pixel = [...sample.getImageData(15, 10, 1, 1).data].join(",");
    ok("the region screenshot contains the selected pixels", image.width === 30 && image.height === 20 &&
      pixel === "47,107,255,255", pixel);
    ok("Ask leaves the saved pin in the file", disk.read().pages.find(p => p.id === "page-2")!.comments?.length === 1 && !!element?.crop?.path);

    const switchTab = [...document.querySelectorAll("button")].find(b => b.textContent === "Session tab")!;
    switchTab.click();
    await frame();
    try {
      await canvasWindowPart("ask", { ...file, canvas: file.name, command: { group: "view",
        args: { op: "annotate", x: 10, y: 10, width: 20, height: 20, note: "Session only" } } }, true);
      ok("view annotate goes to the session tab's composer", readAnnotations("demo-session")[0]?.note === "Session only" &&
        !!readAnnotations("demo-session")[0]?.crop && readAnnotations("demo-canvas").length === 2);
    } finally {
      clearAnnotations("demo-canvas");
      clearAnnotations("demo-session");
      switchTab.click();
    }
  });
  await step("paint and theme", async () => {
    const labeled = <T extends HTMLElement>(name: string, root: ParentNode = document) => {
      const el = root.querySelector<T>(`[aria-label="${name}"]`);
      if (!el) throw Error("Missing control: " + name);
      return el;
    };
    const byText = (selector: string, text: string) => {
      const el = [...document.querySelectorAll<HTMLElement>(selector)].find(el => el.textContent?.trim() === text);
      if (!el) throw Error("Missing " + selector + ": " + text);
      return el;
    };
    const menu = async (trigger: HTMLElement, choice: string) => {
      // A press that lands while the last menu is still closing opens none.
      await until(() => !document.querySelector("[role=menu]"));
      await click(trigger);
      byText('[role="menuitem"]', choice).click();
      await frame();
    };
    const selectOption = async (trigger: HTMLElement, choice: string) => {
      trigger.focus();
      key(trigger, "Enter");
      await frame();
      const option = byText('[role="listbox"] [role="option"]', choice);
      option.focus();
      key(option, "Enter");
      await frame();
    };
    const typeField = async (input: HTMLInputElement, text: string) => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await frame();
      return input;
    };
    const theme = (args: ViewAction) => canvasWindowPart("theme", { ...file, canvas: file.name, command: { group: "view", args } });
    const closePaint = async () => { labeled("Close", document.querySelector(".cia-pop")!).click(); await frame(); };
    await frame();
    await view({ op: "mode", mode: "Theme" });
    ok("view mode opens Theme", (await view({ op: "state" }))?.mode === "Theme" && !!document.querySelector(".cs-theme"));
    await menu(byText(".cs-theme button", "Create token"), "Color");
    const token = doc().tokens.at(-1)!;
    await typeField(labeled<HTMLInputElement>("Name", document.querySelector(".ce-popover")!), "Accent");
    await view({ op: "save" });
    await typeField(labeled<HTMLInputElement>("Value", document.querySelector(".ce-popover")!), "#123456");
    await view({ op: "save" });
    ok("view save commits focused token fields", disk.read().tokens.some(t => t.id === token.id && t.name === "Accent" && t.value === "#123456"));
    await theme({ op: "token", id: null });
    await theme({ op: "token-search", query: "does not exist" });
    ok("token search filters the sidebar", !document.querySelector('[aria-label="Edit token Accent"]'));
    await theme({ op: "token", id: token.id });
    ok("view token opens its editor", !!document.querySelector('.ce-popover[aria-label="Color token"]'));
    await theme({ op: "token", id: null });
    await menu(labeled("Add token"), "Import from DESIGN.md");
    const importButton = byText('[role="dialog"] button', "Import tokens") as HTMLButtonElement;
    await until(() => !importButton.disabled);
    importButton.click();
    ok("Theme imports project colors", await until(() => doc().tokens.some(t => t.value === "#faf8f2")));
    await view({ op: "mode", mode: "Design" });
    await view({ op: "select", id: null });
    await selectOption(labeled("Bind Background to token"), "Accent");
    ok("page paint follows its token", doc().pages[0].background === "@" + token.id &&
      getComputedStyle(document.querySelector(".cs-board")!).backgroundColor !== "rgba(0, 0, 0, 0)");
    await view({ op: "undo" });
    await view({ op: "select", id: layer("Hero").id });
    labeled("Edit Fill").click();
    await frame();
    const fillType = async (type: string) => { byText('[aria-label="Fill type"] button', type).click(); await frame(); };
    await fillType("Linear");
    await selectOption(labeled("Bind Start color to token"), "Accent");
    const background = () => getComputedStyle(elOf("Hero")).backgroundImage;
    ok("linear gradient resolves the bound token on the board", background().includes("linear-gradient") && background().includes("18, 52, 86"));
    await fillType("Radial");
    ok("radial paint changes on the board", background().includes("radial-gradient"));
    await fillType("Image");
    const tile = document.createElement("canvas");
    tile.width = tile.height = 2;
    const blob = await new Promise<Blob>(resolve => tile.toBlob(b => resolve(b!)));
    const upload = new DataTransfer();
    upload.items.add(new File([blob], "tile.png", { type: "image/png" }));
    const picker = labeled<HTMLInputElement>("Fill image");
    picker.files = upload.files;
    picker.dispatchEvent(new Event("change", { bubbles: true }));
    ok("an image fill draws the selected file", await until(() => background().includes("data:image/png")));
    await closePaint();
    await menu(labeled("Add stroke"), "Border");
    await menu(labeled("Add effect"), "Drop shadow");
    await menu(labeled("Add effect"), "Layer filter");
    await view({ op: "save" });
    const css = getComputedStyle(elOf("Hero"));
    ok("stroke, shadow and filter paint and save", css.borderTopStyle === "solid" && css.boxShadow !== "none" &&
      css.filter.includes("blur") && ["Border", "Shadow", "Filter"].every(kind => onDisk("Hero").effects.some(e => e.kind === kind)));
    await view({ op: "undo" });
    ok("paint uses session undo", !onDisk("Hero").effects.some(e => e.kind === "Filter"));
    await view({ op: "redo" });

    await view({ op: "select", id: layer("Blob").id });
    labeled("Edit Fill").click();
    await frame();
    await fillType("Conic");
    (await typeField(labeled<HTMLInputElement>("Start color"), "#ec2147")).blur();
    await frame();
    (await typeField(labeled<HTMLInputElement>("End color"), "#ec2147")).blur();
    await frame();
    const area = elOf("Blob").getBoundingClientRect();
    const surface = document.querySelector(".cs-board")!.getBoundingClientRect();
    await canvasWindowPart("ask", { ...file, canvas: file.name, command: { group: "view",
      args: { op: "annotate", x: area.left + area.width / 2 - surface.left, y: area.top + area.height / 2 - surface.top,
        width: 4, height: 4, note: "Vector paint" } } });
    const vectorCrop = new Image();
    vectorCrop.src = readAnnotations("demo-canvas").at(-1)?.crop?.preview ?? "";
    await vectorCrop.decode();
    const pixel = document.createElement("canvas").getContext("2d")!;
    pixel.drawImage(vectorCrop, 0, 0);
    const rgba = [...pixel.getImageData(1, 1, 1, 1).data].join(",");
    ok("Ask captures the conic vector paint", rgba === "236,33,71,255", rgba);
    clearAnnotations("demo-canvas");
    await fillType("Linear");
    ok("vector gradients paint the path", !!elOf("Blob").querySelector("linearGradient stop") &&
      elOf("Blob").querySelector("path")?.getAttribute("fill")?.startsWith("url(") === true);
    await view({ op: "save" });
    await disk.draft(d => ({ ...d, tokens: d.tokens.map(t => t.id === token.id ? { ...t, value: "#aa0077" } : t) }));
    await until(() => !!document.querySelector("[data-testid=canvas-agent-notice]"));
    await view({ op: "mode", mode: "Theme" });
    const refusedToken = await Promise.resolve().then(() => theme({ op: "token", id: token.id })).then(() => "", String);
    ok("a draft of a token locks the Theme panel", !!document.querySelector(".cs-theme[inert]") && refusedToken.includes("locked"), refusedToken);
    disk.merges = false;
    await openCanvasDocument(file).load(true);
    await until(() => !document.querySelector(".cia-pop"));
    ok("a preview that locks the canvas closes paint popovers and locks token editing", !document.querySelector(".cia-pop") &&
      !!document.querySelector(".cs-theme[inert]") && refusedToken.includes("locked"), refusedToken);
    await disk.drop();
    disk.merges = true;
    await view({ op: "mode", mode: "Design" });
    await reopen();
    await frame();
    ok("reopening restores paints and tokens", disk.read().tokens.some(t => t.id === token.id && t.value === "#123456") &&
      background().includes("data:image/png") && !!elOf("Blob").querySelector("linearGradient"));
  });

  await step("structure", async () => {
    // Earlier steps reopen the canvas, which draws a new board.
    const board = document.querySelector(".cs-board")!;
    const pageButton = (name: string) => [...document.querySelectorAll<HTMLElement>(".ce-page-name")].find((b) => b.textContent === name)!;
    const setInput = (input: HTMLInputElement, text: string) => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const count = doc().pages.length;
    button("Add page").click();
    await frame();
    const name = document.querySelector<HTMLInputElement>('[aria-label="Page name"]');
    ok("Add page makes a page and opens its name", doc().pages.length === count + 1 && api().view().page === doc().pages.at(-1)!.id && !!name);
    if (name) {
      setInput(name, "Plans");
      key(name, "Enter");
      await frame();
    }
    ok("renaming a page lands", doc().pages.at(-1)!.name === "Plans", doc().pages.at(-1)!.name);
    key(pageButton("Plans"), "ArrowUp", { altKey: true });
    await frame();
    ok("⌥↑ moves a page up", doc().pages.at(-2)?.name === "Plans", doc().pages.map((p) => p.name).join(", "));
    await click(pageButton("Screens"));
    ok("a page row opens its page", api().view().page === doc().pages[0].id);

    const rect = (n: string) => {
      const r = elOf(n).getBoundingClientRect();
      return [r.left, r.top, r.width, r.height].map((v) => Math.round(v)).join(",");
    };
    const before = await steady(() => rect("Row 1") + " " + rect("Row 2"));
    await click(row("Row 1"));
    await click(row("Row 2"), { shiftKey: true });
    ok("multi-layer inspector shows", !!document.querySelector('.cs-inspector [aria-label="Opacity"]'), selectedNames().join(", "));
    const opacity = document.querySelector<HTMLInputElement>('.cs-inspector [aria-label="Opacity"]');
    if (opacity) {
      setInput(opacity, "50%");
      opacity.blur();
      await frame();
    }
    ok("a multi-layer edit changes every layer", layer("Row 1").style.opacity === "50%" && layer("Row 2").style.opacity === "50%",
      [layer("Row 1").style.opacity, layer("Row 2").style.opacity].join(", "));
    const radius = document.querySelector<HTMLInputElement>('.cs-inspector [aria-label="Corner radius"]');
    if (radius) {
      setInput(radius, "9px");
      radius.blur();
      await frame();
    }
    ok("a multi-layer corner radius lands on both", layer("Row 1").style.borderRadius === "9px" && layer("Row 2").style.borderRadius === "9px",
      radius ? [layer("Row 1").style.borderRadius, layer("Row 2").style.borderRadius].join(", ") : "no Corner radius field");
    // The app binds ⌘G to open a notification on the document; a wrap must not reach it.
    let leaked = 0;
    const listen = () => leaked++;
    document.addEventListener("keydown", listen);
    key(board, "g", { metaKey: true, code: "KeyG" });
    document.removeEventListener("keydown", listen);
    await frame();
    ok("⌘G stops at the canvas", leaked === 0, `${leaked} reached the document`);
    const group = doc().elements.find((l) => l.id === api().view().selected[0]);
    ok("⌘G groups the selection", !!group?.group && layer("Row 1").parent === group.id && layer("Row 2").parent === group.id,
      group ? group.name : "nothing selected");
    ok("grouping leaves layers where they were", rect("Row 1") + " " + rect("Row 2") === before, before + " → " + rect("Row 1") + " " + rect("Row 2"));
    key(board, "z", { metaKey: true });
    await frame();
    await click(row("Card"));
    let passed = 0;
    const pass = () => passed++;
    document.addEventListener("keydown", pass);
    key(board, "g", { metaKey: true, code: "KeyG" });
    document.removeEventListener("keydown", pass);
    ok("⌘G with one layer stays the app's", passed === 1 && layer("Card").parent === layer("Home").id, `${passed} reached the document`);
    ok("undo unwraps", layer("Row 1").parent === layer("Home").id && !doc().elements.some((l) => l.id === group?.id));
    await click(row("Row 1"));
    await click(row("Row 2"), { shiftKey: true });
    key(board, "©", { metaKey: true, altKey: true, code: "KeyG" });
    await frame();
    const wrapper = doc().elements.find((l) => l.id === api().view().selected[0]);
    ok("⌥⌘G frames the selection", wrapper?.kind === "Frame" && !wrapper.group && layer("Row 1").parent === wrapper.id);
    key(board, "z", { metaKey: true });
    await frame();
    // Earlier steps reorder this auto layout, so its ends are read off the document as it is now.
    const variants = doc().elements.filter((l) => l.parent === layer("Icon variants").id);
    await click(row(variants[0].name));
    await click(row(variants.at(-1)!.name), { shiftKey: true });
    const elements = doc().elements.length;
    key(board, "g", { metaKey: true, code: "KeyG" });
    await frame();
    const refusal = document.querySelector(".cs-notice[role=alert]")?.textContent ?? "";
    ok("a wrap that would move auto layout is refused", doc().elements.length === elements && refusal.includes("auto layout"),
      `${refusal || "no notice"}, ${elements} → ${doc().elements.length}`);

    const paste = (data: DataTransfer) => board.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#2393f1"/></svg>';
    // Escape climbs to the frame the layers are in, then clears.
    key(board, "Escape");
    key(board, "Escape");
    await frame();
    const was = doc().elements.length;
    const markup = new DataTransfer();
    markup.setData("text/plain", svg);
    paste(markup);
    ok("pasted SVG lands as layers", await until(() => doc().elements.length > was), `${was} → ${doc().elements.length}`);
    const pasted = doc().elements.find((l) => l.id === api().view().selected[0]);
    ok("the pasted layer is selected", !!pasted && pasted.parent === null, pasted?.name ?? "nothing selected");

    const png = await new Promise<Blob>((done) => {
      const c = document.createElement("canvas");
      c.width = c.height = 8;
      c.getContext("2d")!.fillRect(0, 0, 8, 8);
      c.toBlob((b) => done(b!), "image/png");
    });
    const files = new DataTransfer();
    files.items.add(new File([png], "dot.png", { type: "image/png" }));
    const { x, y } = center(board);
    const dropped = doc().elements.length;
    board.dispatchEvent(new DragEvent("drop", { dataTransfer: files, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    ok("a dropped image lands as a layer", await until(() => doc().elements.length > dropped), `${dropped} → ${doc().elements.length}`);
    const image = doc().elements.find((l) => l.id === api().view().selected[0]);
    ok("the dropped image carries its fill", !!image && JSON.stringify(image).includes("data:image/png"), image?.name ?? "nothing selected");

    await click(row("Card"));
    ok("one layer shows Copy as SVG and Export", !!document.querySelector('.cs-inspector [aria-label="Copy as SVG"]') && !!document.querySelector('.cs-inspector [aria-label="Export selection"]'));

    // A preview opens over a saved file; unsaved edits would be the reader's, not the agent's base.
    await view({ op: "save" });
    disk.merges = false;
    await disk.draft(moved("Note", 1));
    const shown = await until(() => !!document.querySelector("[data-testid=canvas-agent-notice]"));
    const locked = doc().elements.length;
    const again = new DataTransfer();
    again.setData("text/plain", svg);
    paste(again);
    key(board, "g", { metaKey: true, code: "KeyG" });
    await new Promise((r) => setTimeout(r, 300));
    const pages = doc().pages.map((p) => p.name).join();
    key(pageButton("Plans"), "ArrowDown", { altKey: true });
    await click(pageButton("Poster"));
    const switched = api().view().page === doc().pages.find((p) => p.name === "Poster")?.id;
    await click(pageButton("Screens"));
    ok("a preview takes no paste, wrap or page edit", shown && doc().elements.length === locked && off(button("Add page")) && doc().pages.map((p) => p.name).join() === pages,
      `notice ${shown}, ${locked} → ${doc().elements.length}`);
    ok("a preview still switches pages", switched);
    await disk.drop();
    disk.merges = true;
    await frame();

    await click(button("Choose icon for Plans"));
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((el) => el.textContent?.includes("flag"))?.click();
    await frame();
    ok("a page takes an icon", doc().pages.find((p) => p.name === "Plans")?.icon === "flag", String(doc().pages.find((p) => p.name === "Plans")?.icon));
    // A closing menu keeps pointer-events off the page, and the drag finds rows by point.
    await until(() => !document.querySelector('[role="menu"]') && document.body.style.pointerEvents !== "none");
    const from = pageButton("Plans"),
      onto = pageButton("Scratch").getBoundingClientRect();
    const start = center(from);
    pointer(from, "pointerdown", start.x, start.y);
    pointer(from, "pointermove", start.x, onto.bottom - 3);
    pointer(from, "pointerup", start.x, onto.bottom - 3);
    await frame();
    ok("dragging a page moves it", doc().pages.map((p) => p.name).join(", ") === "Screens, Poster, Scratch, Plans", doc().pages.map((p) => p.name).join(", "));

    await click(row("Card"));
    const clipboard = navigator.clipboard as Clipboard & { writeText: (text: string) => Promise<void> };
    let copied = "";
    clipboard.writeText = async (text: string) => void (copied = text);
    key(board, "c", { metaKey: true, shiftKey: true, code: "KeyC" });
    await until(() => !!copied, 1500);
    delete (clipboard as { writeText?: unknown }).writeText;
    ok("⌘⇧C copies the layer as SVG", copied.trimStart().startsWith("<svg"), copied.slice(0, 40) || "nothing copied");
    const input = document.querySelector<HTMLInputElement>("[data-testid=canvas-import-input]");
    let picking = false;
    input?.addEventListener("click", (e) => { picking = true; e.preventDefault(); }, { once: true });
    key(board, "k", { metaKey: true, shiftKey: true, code: "KeyK" });
    await frame();
    ok("⌘⇧K opens the file picker", picking);
    const click0 = HTMLAnchorElement.prototype.click;
    let downloaded = "";
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { downloaded = this.download; };
    await click(button("Export selection"));
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent === "SVG")?.click();
    await until(() => !!downloaded, 1500);
    HTMLAnchorElement.prototype.click = click0;
    ok("Export saves the layer as SVG", downloaded === "Card.svg", downloaded || "nothing saved");

    await view({ op: "save" });
    await reopen();
    await frame();
    const saved = disk.read();
    ok("pages and imports survive reopen", saved.pages.map((p) => p.name).join(", ") === "Screens, Poster, Scratch, Plans" &&
      saved.pages.find((p) => p.name === "Plans")?.icon === "flag" && saved.elements.some((l) => JSON.stringify(l).includes("data:image/png")) &&
      doc().pages.map((p) => p.name).join(", ") === "Screens, Poster, Scratch, Plans", saved.pages.map((p) => p.name + (p.icon ? ` (${p.icon})` : "")).join(", "));
  });

  // Where the browser draws a layer comes off marks put in its corners, never off the editor's own sums.
  await step("wrap keeps place", async () => {
    const page = layer("Home").page, was = doc();
    api().setPage(page);
    // A seeded run, so a failure comes back; `?cases=N&seed=N` runs more of them.
    const ask = new URLSearchParams(location.search);
    let seed = Number(ask.get("seed")) || 219;
    const random = () => ((seed = (seed * 48271) % 2147483647), seed / 2147483647);
    const one = <T,>(from: readonly T[]) => from[Math.floor(random() * from.length)];
    const between = (from: number, to: number) => Math.round(from + random() * (to - from));
    const make = (kind: Layer["kind"], name: string, parent: Layer | null, x: number, y: number, style: Record<string, string> = {}, more: Partial<Layer> = {}) => {
      const l = { ...newLayer(kind, page, parent?.id ?? null, x, y), name, ...more };
      l.style = { ...l.style, ...style };
      return l;
    };
    const near = { x: 100, y: -1080 * 0.83, zoom: 0.83 }, away = { x: 100, y: 40_000, zoom: 0.83 };
    const look = async (view: typeof near) => {
      api().select([]);
      api().viewport.setViewport(view);
      await frame();
    };
    const put = async (layers: Layer[]) => {
      api().select([]);
      api().write((d) => ({ ...d, elements: [...was.elements, ...layers] }));
      await look(near);
    };
    type Corners = { x: number; y: number }[];
    const corners = async (ids: string[]) => {
      // The board draws layers back a moment after the view returns to them.
      await until(() => ids.every((id) => document.querySelector(`.cs-board [data-layer="${id}"]`)));
      const world = document.querySelector(".cs-world")!.getBoundingClientRect(), z = zoom();
      const els = ids.map((id) => document.querySelector<HTMLElement>(`.cs-board [data-layer="${id}"]`)!);
      const marked = els.map((el) => {
        const css = getComputedStyle(el), edge = (far: number, before: string, after: string) => (far ? `calc(100% + ${after})` : `-${before}`);
        return [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => {
          const mark = document.createElement("i");
          Object.assign(mark.style, { position: "absolute", width: "0", height: "0", left: edge(x, css.borderLeftWidth, css.borderRightWidth), top: edge(y, css.borderTopWidth, css.borderBottomWidth) });
          return mark;
        });
      });
      marked.forEach((marks, i) => els[i].append(...marks));
      const at = marked.map((marks) => marks.map((m) => m.getBoundingClientRect()).map((r) => ({ x: (r.x - world.x) / z, y: (r.y - world.y) / z })));
      marked.flat().forEach((m) => m.remove());
      return at;
    };
    const off = (a: Corners[], b: Corners[]) => Math.max(...a.flatMap((c, i) => c.map((p, k) => Math.hypot(p.x - b[i][k].x, p.y - b[i][k].y))));
    // WebKit places boxes on whole pixels inside a turned frame, so a layer there shows up to 0.7px off.
    const limit = / Chrome\//.test(navigator.userAgent) ? 0.1 : 1;
    const find = (id: string) => doc().elements.find((l) => l.id === id)!;
    /** Carbon has no Ungroup yet, so this takes the layers out of their wrappers as one would. */
    const ungrouped = (d: Document, wrappers: string[]): Document => {
      const gone = new Map(d.elements.filter((l) => wrappers.includes(l.id)).map((l) => [l.id, l]));
      return { ...d, elements: d.elements.filter((l) => !gone.has(l.id)).map((l) => {
        const w = l.parent ? gone.get(l.parent) : undefined;
        return w ? { ...l, parent: w.parent, x: l.x + w.x, y: l.y + w.y } : l;
      }) };
    };
    /** Wraps, compares every layer, takes it apart again, and undoes it all. */
    const wrap = async (all: Layer[], picked: Layer[], kind: "Group" | "Frame", hidden = false) => {
      const ids = all.map((l) => l.id), start = doc(), text = JSON.stringify(start), before = await corners(ids);
      if (hidden) await look(away);
      const absent = hidden && picked.some((l) => !document.querySelector(`.cs-board [data-layer="${l.id}"]`));
      api().select(picked.map((l) => l.id));
      api().wrap(kind);
      await frame();
      const notice = document.querySelector(".cs-notice[role=alert]")?.textContent ?? "";
      if (doc() === start) return { refused: notice, absent, moved: 0, apart: 0, undone: true, styles: new Map<string, Layer["style"]>() };
      const wrappers = [...api().view().selected], styles = new Map(doc().elements.map((l) => [l.id, l.style]));
      if (hidden) await look(near);
      const moved = off(before, await corners(ids));
      api().undo();
      await frame();
      const undone = JSON.stringify(doc()) === text;
      api().redo();
      api().write((d) => ungrouped(d, wrappers));
      await frame();
      return { refused: "", absent, moved, apart: off(before, await corners(ids)), undone, styles };
    };

    const words = { text: "Enough words to wrap to several lines" }, box = { width: "20px", height: "20px" };
    const cases: [string, () => Layer[], (written: Map<string, Layer["style"]>, all: Layer[]) => boolean][] = [
      ["a text that hugs on the page, where the board gives it no room", () => [
        make("Text", "Hugs", null, 100, 1300, { width: "fit-content" }, words), make("Rectangle", "Beside", null, 400, 1300, box)],
        (s, [a]) => s.get(a.id)!.width.endsWith("px") && s.get(a.id)!.height === "fit-content"],
      ["a frame that hugs a wrapping text", () => {
        const f = make("Frame", "Hugs", null, 100, 1300, { width: "fit-content", height: "fit-content", display: "flex", flexDirection: "row" });
        return [f, make("Rectangle", "Beside", null, 400, 1300, box), make("Text", "Words", f, 0, 0, { width: "fit-content" }, words)];
      }, (s, [a]) => s.get(a.id)!.height === "fit-content"],
      ["a frame that hugs around a height in %", () => {
        const f = make("Frame", "Column", null, 100, 1300, { width: "100px", height: "fit-content", display: "flex" });
        return [f, make("Rectangle", "Beside", null, 400, 1300, box), make("Rectangle", "Half", f, 0, 0, { width: "40px", height: "50%" }), make("Rectangle", "Whole", f, 0, 0, { width: "40px", height: "40px" })];
      }, (s, [a]) => s.get(a.id)!.height === "fit-content"],
      ["layers as wide as their parent, which stay so", () => {
        const f = make("Frame", "Parent", null, 100, 1300, { width: "300px", height: "200px" });
        return [make("Rectangle", "Top", f, 0, 10, { width: "100%", height: "30px" }), make("Rectangle", "Bottom", f, 0, 60, { width: "100%", height: "30px" }), f];
      }, (s, [a, b]) => s.get(a.id)!.width === "100%" && s.get(b.id)!.width === "100%"],
      ["children sized and padded in %", () => {
        const f = make("Frame", "Parent", null, 100, 1300, { width: "300px", height: "200px" });
        const inner = make("Frame", "Padded", f, 10, 10, { width: "50%", height: "25%", padding: "5%", display: "flex" });
        return [inner, make("Rectangle", "Low", f, 20, 120, box), f, make("Rectangle", "Inside", inner, 0, 0, box)];
      }, (s, [a]) => s.get(a.id)!.width === "150px" && s.get(a.id)!.padding === "15px"],
    ];
    const column = (name: string, first: string, second: string, flexDirection: string) => (): Layer[] => {
      const f = make("Frame", name, null, 100, 1300, { width: "fit-content", height: "fit-content", display: "flex", flexDirection });
      return [make("Text", "First", f, 0, 0, { width: "fit-content" }, { text: first }), make("Text", "Second", f, 0, 0, { width: "fit-content" }, { text: second }), f, make("Rectangle", "Next", f, 0, 0, box)];
    };
    const hug = (s: Map<string, Layer["style"]>, [a, b]: Layer[]) => [a, b].every((l) => s.get(l.id)!.width === "fit-content" && s.get(l.id)!.height === "fit-content");
    cases.push(["a text that ends in a line break", column("Column", "Heading", "Ends in Enter\n", "column"), hug], ["texts narrower than a character", column("Row", "|", "l", "row"), hug]);
    for (const [what, layers, keeps] of cases) for (const kind of ["Group", "Frame"] as const) {
      const all = layers();
      // The parent goes first in the document, whatever the case lists first.
      await put([...all].sort((a, b) => Number(!!a.parent) - Number(!!b.parent)));
      const r = await wrap(all, all.slice(0, 2), kind);
      ok(`${kind} keeps ${what}`, !r.refused && r.moved < limit && keeps(r.styles, all), r.refused || `off by ${r.moved.toFixed(3)}px`);
      ok("one undo takes it back, and so does taking the layers out", r.undone && r.apart < limit, `off by ${r.apart.toFixed(3)}px`);
    }

    const count = Number(ask.get("cases")) || 60, bad: string[] = [];
    let worst = 0, wrapped = 0, refused = 0, absent = 0;
    for (let n = 0; n < count; n++) {
      const frames: Layer[] = [], all: Layer[] = [];
      for (let i = 0; i < 6; i++) {
        const parent = i < 2 ? null : one(frames), flow = random() < 0.55, angle = random() < 0.25 ? between(1, 359) : 0;
        const l = make("Frame", "F" + i, parent, between(-40, 160) + (parent ? 0 : 200), between(0, 200) + (parent ? 0 : 1100), {
          width: flow && random() < 0.65 ? one(["fit-content", "max-content", "auto"]) : parent && random() < 0.25 ? one(["60%", "100%"]) : between(90, 320) + one(["px", ".5px"]),
          height: flow && random() < 0.65 ? one(["fit-content", "auto"]) : parent && random() < 0.15 ? one(["50%", "100%"]) : between(60, 260) + "px",
          rotate: angle + "deg", overflow: one(["hidden", "visible"]), ...(random() < 0.15 && { scale: one(["-1 1", "1 -1"]) }), padding: one(["0px", between(1, 14) + "px", ...(random() < 0.2 ? ["5%"] : [])]),
          ...(flow && { display: one(["flex", "flex", "grid"]), flexDirection: one(["row", "column"]), gap: between(0, 12) + "px", alignItems: one(["flex-start", "center", "stretch"]), ...(random() < 0.2 && { flexWrap: "wrap" }) }),
        });
        if (random() < 0.35) {
          const border = newEffect("Border");
          l.effects = [...l.effects, { ...border, fields: { ...border.fields, width: between(1, 9) + "px", sides: one(["All", "Left", "Top"]) } }];
        }
        frames.push(l);
        all.push(l);
      }
      for (let i = 0; i < 11; i++) {
        const text = random() < 0.45, parent = random() < 0.15 ? null : one(frames);
        all.push(make(text ? "Text" : "Rectangle", "L" + i, parent, between(0, 150) + (parent ? 0 : 200), between(0, 150) + (parent ? 0 : 1100), {
          rotate: random() < 0.2 ? between(1, 359) + "deg" : "0deg", width: text ? one(["max-content", "fit-content", "fit-content", "90px", "50%"]) : one(["50%", between(20, 90) + "px", between(20, 90) + "px"]),
          ...(!text && { height: one(["100%", between(20, 90) + "px", between(20, 90) + "px"]) }),
        }, text ? { text: one(["Some words to hold", words.text, "Ends in Enter\n", "l"]) } : {}));
      }
      await put(all);
      const parents = [null, ...frames.map((f) => f.id)].map((id) => all.filter((l) => l.parent === id)).filter((kids) => kids.length > 1);
      const kids = one(parents), size = Math.min(kids.length, between(2, 4)), first = between(0, kids.length - size);
      // Every third one is wrapped off screen, where the board leaves out what it can.
      const r = await wrap(all, kids.slice(first, first + size), n % 2 ? "Group" : "Frame", n % 3 === 0);
      if (r.absent) absent++;
      if (r.refused) refused++;
      else wrapped++;
      worst = Math.max(worst, r.moved, r.apart);
      if (r.moved >= limit || r.apart >= limit || !r.undone || (!r.styles.size && !r.refused)) bad.push(`${n}: ${r.moved.toFixed(2)}px, ungrouped ${r.apart.toFixed(2)}px${r.undone ? "" : ", undo"}`);
      if (r.refused && !(kids[0].parent && /flex|grid/.test(find(kids[0].parent).style.display))) bad.push(`${n}: refused outside auto layout`);
    }
    ok(`${wrapped} random wraps leave every layer in place, ${refused} were refused and ${absent} not drawn`, !bad.length && wrapped > 0 && (absent > 0 || count < 30), `worst ${worst.toFixed(3)}px; ${bad.length} wrong ${bad.slice(0, 12).join("; ")}`);
    api().write(() => was);
    await look(near);
  });

  await step("typing in turned text", async () => {
    const was = doc(), page = layer("Home").page;
    api().setPage(page);
    const frameLayer = { ...newLayer("Frame", page, null, 0, 1100), name: "Turned frame" };
    Object.assign(frameLayer.style, { width: "600px", height: "300px", rotate: "30deg", scale: "-1 1", overflow: "visible" });
    const looks: [string, Record<string, string>, string | null][] = [
      ["30°", { rotate: "30deg" }, null], ["180°", { rotate: "180deg" }, null], ["flipped", { scale: "-1 1" }, null],
      ["right, 90°", { rotate: "90deg", textAlign: "right" }, null], ["centered, 30°", { rotate: "30deg", textAlign: "center" }, null],
      ["wrapped, 200°", { rotate: "200deg", width: "90px" }, null], ["in a turned frame", { rotate: "50deg" }, frameLayer.id], ["level", {}, null],
    ];
    const texts = looks.map(([name, style, parent]) => {
      const l = { ...newLayer("Text", page, parent, 300, parent ? 100 : 1250), name, text: "Start" };
      l.style = { ...l.style, width: "max-content", ...style };
      return l;
    });
    api().write((d) => ({ ...d, elements: [...was.elements, frameLayer, ...texts] }));
    await frame();
    /** Where the top of the side a text grows from is drawn, in canvas units. */
    const start = (l: Layer) => {
      const el = elOf(l.name) as HTMLElement, { x, y } = center(el), css = getComputedStyle(el), z = zoom();
      const side = { center: 0, right: 0.5 }[l.style.textAlign] ?? -0.5;
      const p = layerOrientation(el).transformPoint({ x: side * parseFloat(css.width), y: -parseFloat(css.height) / 2 });
      return { x: x / z + p.x, y: y / z + p.y };
    };
    for (const z of [0.1, 1, 4]) {
      api().viewport.setViewport({ x: 400 - 330 * z, y: 300 - 1250 * z, zoom: z });
      await frame();
      const moved: string[] = [];
      // WebKit draws a turned box up to half a pixel off on each axis, so two readings can be twice 0.72 apart.
      const still = (what: string, l: Layer, from: At) => {
        const to = start(l), by = Math.hypot(to.x - from.x, to.y - from.y);
        if (!(by < 1.44)) moved.push(`${l.name} ${what} by ${by.toFixed(2)}`);
      };
      for (const l of texts) {
        const from = start(l), before = layer(l.name);
        api().select([l.id]);
        api().edit(l.id);
        await frame();
        getSelection()!.collapseToEnd();
        for (const word of [" and", " several", " words\nover", " two lines"]) {
          document.execCommand("insertText", false, word);
          still("while typing", l, from);
        }
        (document.activeElement as HTMLElement).blur();
        await frame();
        still("once it is typed", l, from);
        if (!layer(l.name).text.endsWith("two lines")) moved.push(l.name + " was not typed in");
        api().undo();
        await frame();
        if (JSON.stringify(layer(l.name)) !== JSON.stringify(before)) moved.push(l.name + " is not as it was after one undo");
        api().setStyle(l.id, { fontSize: "29px" });
        await frame();
        still("in a larger size", l, from);
        api().undo();
        await frame();
      }
      ok(`the start of a turned text stays still at ${z * 100}%`, !moved.length, moved.join("; "));
    }
    api().write((d) => ({ ...d, elements: was.elements }));
    await frame();
  });

  // What commands answer comes off `measureExport`, so it has to lay a page out as the board draws it.
  await step("measuring shows the board", async () => {
    const page = layer("Home").page, was = doc(), board = document.querySelector<HTMLElement>(".cs-board")!;
    api().setPage(page);
    const ask = new URLSearchParams(location.search);
    let seed = Number(ask.get("seed")) || 231;
    const random = () => ((seed = (seed * 48271) % 2147483647), seed / 2147483647);
    const one = <T,>(from: readonly T[]) => from[Math.floor(random() * from.length)];
    const make = (kind: Layer["kind"], name: string, parent: Layer | null, x: number, y: number, style: Record<string, string> = {}, more: Partial<Layer> = {}) => {
      const l = { ...newLayer(kind, page, parent?.id ?? null, x, y), name, ...more };
      l.style = { ...l.style, ...style };
      return l;
    };
    const put = async (layers: Layer[]) => {
      api().select([]);
      api().write((d) => ({ ...d, elements: [...was.elements, ...layers] }));
      api().viewport.setViewport({ x: 100, y: -1080 * 0.83, zoom: 0.83 });
      await frame();
      await until(() => layers.every((l) => document.querySelector(`.cs-board [data-layer="${l.id}"]`)));
    };
    const shown = (id: string) => document.querySelector<HTMLElement>(`.cs-board [data-layer="${id}"]`)!;
    /** The furthest any layer's measured size, or place in its auto layout, is from the one drawn. */
    const apart = (layers: Layer[]) => {
      let worst = 0, name = "";
      const roots = layers.filter((l) => !l.parent), boxes = measureExport(doc(), roots, board, "padding", undefined, runningSizes(board));
      for (const l of layers) {
        const el = shown(l.id), css = getComputedStyle(el), box = boxes.get(l.id)!;
        // `offsetLeft` is a whole pixel, so a place is only compared to within one.
        const place = l.parent ? Math.max(Math.abs(box.x - el.offsetLeft), Math.abs(box.y - el.offsetTop)) - 1 : 0;
        const by = Math.max(Math.abs(box.width - parseFloat(css.width)), Math.abs(box.height - parseFloat(css.height)), place);
        if (by > worst) [worst, name] = [by, l.name];
      }
      return { worst, name };
    };
    const hug = { width: "fit-content", height: "fit-content" }, words = { text: "Several words that wrap" };
    const text = make("Text", "Hugs", null, 200, 1100, hug, words);
    const row = make("Frame", "Row", null, 400, 1100, { ...hug, display: "flex", flexDirection: "row", padding: "7px", rotate: "20deg", scale: "-1 1" });
    const component = make("React", "Component", row, 0, 0, hug, { code: "export default () => <div style={{ width: 90, height: 30 }} />;" });
    const inside = make("Text", "Inside", row, 0, 0, hug, words);
    await put([text, row, component, inside]);
    ok("the component runs", await until(() => shown(component.id).offsetWidth === 90, 15000), shown(component.id).offsetWidth + "px");
    const drawn = apart([text, row, component, inside]);
    ok("layers that hug on the page measure as drawn", drawn.worst < 0.05 && shown(text.id).offsetHeight > 60, `${drawn.name} off by ${drawn.worst.toFixed(2)}px`);

    // Off a copy, since a computed style has six digits in Chromium.
    const size = () => measureExport(doc(), layer("Hugs"), board).get(text.id)!;
    api().select([text.id]);
    // Each text is a fraction of a pixel wider than whole, in one font or another, so rounding it down would wrap it.
    const lost: string[] = [];
    for (const words of ["Several words that wrap", "Quarterly report", "It is ill in a hall", ...["one", "two", "three", "four", "five", "six"].map((n) => "Many more words, ".repeat(9) + "wider than a thousand pixels by " + n),
      ...["one", "two", "three", "four", "five", "six"].map((n) => "Many more words, ".repeat(95) + "wider than ten thousand by " + n)]) {
      api().write((d) => ({ ...d, elements: d.elements.map((l) => (l.id === text.id ? { ...l, text: words } : l)) }));
      api().setSizing(text.id, "width", "hug");
      await frame();
      const hugged = size();
      if (hugged.height > 30) lost.push(`${words}: Hug wraps it`);
      api().setSizing(text.id, "width", "fixed");
      await frame();
      // Rounded up to a hundredth: never narrower than the text, and less than a hundredth wider.
      const over = pixels(layer("Hugs").style.width) - hugged.width;
      if (!(over >= 0 && over < 0.01) || size().width < hugged.width || shown(text.id).offsetHeight > 30) lost.push(`${words}: ${hugged.width} → ${layer("Hugs").style.width}, ${size().height} high`);
    }
    ok("Hug gives a text one line, and Fixed keeps it", !lost.length, lost.join("; "));

    const held = ["Several words that wrap", "Quarterly report", "It is ill in a hall"].map((t, i) => {
      const f = make("Frame", "Holder " + i, null, 200, 1100 + i * 60, { width: "max-content", height: "fit-content", display: "flex", flexDirection: "row" });
      return [f, make("Text", "Held " + i, f, 0, 0, hug, { text: t })];
    });
    await put(held.flat());
    const high = held.map(([, t]) => shown(t.id).offsetHeight);
    for (const [f] of held) api().setFlow(f.id, "free");
    await frame();
    ok("Free keeps the lines of the text a frame hugs", held.every(([, t], i) => shown(t.id).offsetHeight === high[i]), held.map(([f, t], i) => `${layer(f.name).style.width}: ${high[i]} → ${shown(t.id).offsetHeight}`).join("; "));

    // On the page every word takes a line of its own, so where a text wraps is known without its font.
    const big = [{ start: 6, end: 9, style: { fontSize: "32px" } }], line = { width: "max-content", height: "fit-content" };
    const wrapping: [string, Layer, number[]][] = [
      ["a large word between small ones", make("Text", "Mixed", null, 200, 1100, hug, { text: "Up to 50% off", runs: big }), [6, 10]],
      ["sizes mixed on one line", make("Text", "Line", null, 400, 1100, line, { text: "Up to 50% off", runs: big }), []],
      ["a soft hyphen", make("Text", "Hyphen", null, 600, 1100, hug, { text: "hy\u00adphen" }), [3]],
      ["a fixed width", make("Text", "Fixed", null, 200, 1300, { width: "1px" }, { text: "one two\nthree four" }), [4, 14]],
      ["a word after a letter that grows in capitals", make("Text", "Grown", null, 600, 1300, { ...hug, textTransform: "uppercase" }, { text: "straße straße straße" }), [7, 14]],
      ["a turned text", make("Text", "Turned", null, 400, 1300, { ...hug, rotate: "70deg", scale: "-1 1" }, { text: "one two" }), [4]],
    ];
    await put(wrapping.map(([, l]) => l));
    const mixed = make("Text", "Mixed scripts", null, 200, 1100, { ...hug, fontSize: "20px", fontWeight: "700" }, { text: "straße  日本語のテキスト Up  50% and/or", runs: [{ start: 7, end: 21, style: { textTransform: "uppercase" } }] });
    for (const [what, l, at] of wrapping) {
      const got = measureSvg(doc(), layer(l.name), board).get(l.id)!.wraps;
      ok(`an SVG breaks ${what} where the board does`, JSON.stringify(got) === JSON.stringify(at), JSON.stringify(got));
    }

    const cased = make("Text", "Cased", null, 200, 1100, line, { text: "small words here", runs: [{ start: 6, end: 16, style: { textTransform: "uppercase" } }] });
    await put([cased]);
    const drawing = document.body.appendChild(document.createElement("div"));
    drawing.innerHTML = exportSvg(doc(), cased.id, measureSvg(doc(), layer("Cased"), board));
    const long = drawing.querySelector("text")!.getComputedTextLength(), wide = parseFloat(getComputedStyle(shown(cased.id)).width);
    drawing.remove();
    ok("an SVG draws a run in capitals as the board does", Math.abs(long - wide) < 1, `${long.toFixed(1)} against ${wide}`);

    await put([mixed]);
    ok("a styled text in two scripts measures as drawn", apart([mixed]).worst < 0.05, apart([mixed]).worst.toFixed(2) + "px");

    const count = Number(ask.get("cases")) || 60, bad: string[] = [];
    for (let n = 0; n < count; n++) {
      const layers: Layer[] = [], frames: Layer[] = [];
      for (let i = 0; i < 14; i++) {
        const parent = i && random() < 0.85 && frames.length ? one(frames) : null;
        const kind = i < 4 ? "Frame" : one(["Text", "Text", "Text", "Rectangle", "Vector"] as const);
        const l = make(kind, kind + i, parent, (parent ? 0 : 200) + Math.round(random() * 200), (parent ? 0 : 1100) + Math.round(random() * 200), {
          rotate: random() < 0.25 ? Math.round(random() * 359) + "deg" : "0deg", ...(kind !== "Vector" && random() < 0.15 && { scale: one(["-1 1", "1 -1"]) }),
          ...(kind === "Vector" ? { width: "60px", height: "50px" } : kind === "Rectangle" ? { width: one(["40px", "50%"]), height: "30px" }
            : { width: one(["fit-content", "fit-content", "max-content", "auto", "120px", "70%"]), height: one(["fit-content", "fit-content", "auto", "80px"]), padding: one(["0px", "0px", "9px", "4%"]) }),
          ...(kind === "Frame" && { display: one(["block", "flex", "flex", "grid"]), flexDirection: one(["row", "column"]), flexWrap: one(["nowrap", "nowrap", "wrap"]), alignItems: one(["flex-start", "center", "stretch"]), gap: one(["0px", "8px"]) }),
        }, kind === "Text" ? { text: one([words.text, "l", "Ends in Enter\n", "Two\nlines, the second longer"]), ...(random() < 0.3 && { runs: [{ start: 0, end: 1, style: { fontSize: "24px" } }] }) }
          : kind === "Vector" ? { path: { d: normalizePath("M0 0L60 0L60 50Z"), width: 60, height: 50, fillRule: "nonzero" } } : {});
        if (kind === "Frame" && random() < 0.4) {
          const border = newEffect("Border");
          l.effects = [...l.effects, { ...border, fields: { ...border.fields, width: one(["1px", "5px"]), sides: one(["All", "Left", "Top"]) } }];
        }
        if (kind === "Frame") frames.push(l);
        layers.push(l);
      }
      await put(layers);
      const { worst, name } = apart(layers);
      if (worst >= 0.05) bad.push(`${n}: ${name} ${worst.toFixed(2)}px`);
    }
    ok(`${count} random pages measure as drawn`, !bad.length, bad.slice(0, 12).join("; "));
    api().write(() => was);
    await frame();
  });

  await step("vector camera", async () => {
    const board = document.querySelector<HTMLElement>(".cs-board")!;
    // Point handles sit on the path itself, through zoom and pan.
    const blob = elOf("Blob");
    await click(row("Blob"));
    const c = center(blob);
    blob.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: c.x, clientY: c.y }));
    await frame();
    const drift = (index = 0) => {
      const svg = elOf("Blob").querySelector("svg")!;
      const first = editablePaths(layer("Blob").path!.d)[0].points[index];
      const want = new DOMPoint(first.x, first.y).matrixTransform(svg.getScreenCTM()!);
      const handle = document.querySelector(`[aria-label="Vector controls"] [data-vpoint="${index}"]`);
      if (!handle) return Infinity;
      const got = center(handle);
      return Math.round(Math.hypot(got.x - want.x, got.y - want.y) * 10) / 10;
    };
    const opened = drift();
    const v = api().viewport.get();
    // Trackpad gestures: a pinch arrives as a ctrl-wheel, a two-finger scroll as a plain one.
    const wheel = async (init: WheelEventInit) => {
      for (let i = 0; i < 6; i++) board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: c.x, clientY: c.y, ...init }));
      await frame();
      await nextFrame();
    };
    await wheel({ ctrlKey: true, deltaY: -20 });
    const zoomed = drift();
    await wheel({ deltaX: 30, deltaY: 20 });
    const panned = drift();
    key(board, "Escape");
    api().write((d) => ({ ...d, elements: d.elements.map((l) => (l.name === "Blob" ? { ...l, style: { ...l.style, rotate: "30deg" } } : l)) }));
    await frame();
    elOf("Blob").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: center(elOf("Blob")).x, clientY: center(elOf("Blob")).y }));
    await frame();
    const rotated = drift();
    const parent = layer("Blob").parent;
    api().write(d => ({ ...d, elements: d.elements.map(l => l.id === parent ? { ...l, style: { ...l.style, scale: "-1 1" } } : l) }));
    await frame();
    const mirrored = drift(1);
    ok("point handles follow a flipped parent", mirrored < 1, mirrored + "px off");
    const vector = layer("Blob");
    const box = measureExport(doc(), vector, board, "padding").get(vector.id);
    ok("export keeps flipped children in local coordinates", box?.x === vector.x && box?.y === vector.y, JSON.stringify(box));
    key(board, "Escape");
    key(board, "z", { metaKey: true });
    await frame();
    key(board, "z", { metaKey: true });
    await frame();
    ok("point handles follow zoom, pan and rotation", opened < 1 && zoomed < 1 && panned < 1 && rotated < 1, `opened ${opened}px, zoomed ${zoomed}px, panned ${panned}px, rotated ${rotated}px off, zoom ${v.zoom.toFixed(2)} → ${api().viewport.get().zoom.toFixed(2)}`);
    key(board, "Escape");
    api().viewport.setViewport(v);
    await frame();
  });

  await step("vector tools", async () => {
    // A page of its own at 100%, so canvas units are board pixels and nothing is in the way.
    api().write((d) => ({ ...d, pages: [...d.pages, { id: "vectors", name: "Vectors", background: "#e4e2dd" }] }));
    api().setPage("vectors");
    await frame();
    await nextFrame();
    api().viewport.setViewport({ x: 0, y: 0, zoom: 1 });
    await frame();
    const board = document.querySelector(".cs-board")!;
    const b = board.getBoundingClientRect();
    const at = (x: number, y: number) => ({ x: b.left + x, y: b.top + y });
    const press = async (el: Element, x: number, y: number) => {
      const p = at(x, y);
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) pointer(el, type, p.x, p.y);
      await frame();
    };
    const newest = () => doc().elements.filter((l) => l.page === "vectors").at(-1);
    const selectedLayer = () => doc().elements.find((l) => l.id === api().view().selected[0]);
    const points = (name: string) => editablePaths(layer(name).path!.d).reduce((n, s) => n + s.points.length, 0);

    key(board, "o");
    await frame();
    const release = await hold(board, at(100, 100), 120, 80);
    const outline = document.querySelector<SVGElement>(".cs-draft");
    ok("a drag draws its outline", !!outline && getComputedStyle(outline).display !== "none" && outline.style.width === "120px", outline?.getAttribute("style") ?? "none");
    await release();
    const ellipse = newest();
    ok("O drags an ellipse to size", ellipse?.kind === "Vector" && ellipse.name === "Ellipse 1" && ellipse.x === 100 && ellipse.path?.width === 120 && ellipse.path.height === 80,
      ellipse ? `${ellipse.name} at ${ellipse.x},${ellipse.y} ${ellipse.path?.width}×${ellipse.path?.height}` : "nothing drawn");
    ok("the drawn layer is selected and the tool goes back to Move", selectedLayer()?.id === ellipse?.id && api().view().tool === "select");
    const se = document.querySelector('.cs-handle[data-resize-handle="se"]');
    if (se) await drag(se, center(se), 40, 20);
    const grown = doc().elements.find((l) => l.id === ellipse?.id);
    ok("resizing a vector resizes its path", !!grown?.path && grown.style.width === "160px" && grown.path.width === 160 && grown.path.height === 100,
      grown ? `box ${grown.style.width}×${grown.style.height}, path ${grown.path?.width}×${grown.path?.height}${se ? "" : ", no se handle"}` : "gone");

    key(board, "l");
    await drag(board, at(100, 250), 150, 0);
    ok("L drags a line", newest()?.name === "Line 1" && newest()?.path?.width === 150, newest()?.name ?? "nothing");
    key(board, "R", { shiftKey: true });
    ok("a shifted key with no tool of its own picks the plain one", api().view().tool === "Rectangle", api().view().tool);
    key(board, "L", { shiftKey: true });
    ok("⇧L picks Arrow", api().view().tool === "Arrow", api().view().tool);
    await drag(board, at(100, 300), 150, 40);
    ok("an arrow carries its head", newest()?.name === "Arrow 1" && (newest()?.path?.d.match(/M/g)?.length ?? 0) >= 2, newest()?.path?.d ?? "");

    key(board, "r");
    await drag(board, at(300, 160), -90, -60);
    const rect = newest();
    ok("a drag up and left sizes a rectangle from where it ended", rect?.kind === "Rectangle" && rect.x === 210 && rect.y === 100 && rect.style.width === "90px" && rect.style.height === "60px",
      rect ? `${rect.x},${rect.y} ${rect.style.width}×${rect.style.height}` : "nothing");
    key(board, "f");
    await press(board, 450, 100);
    ok("a click places a frame at its default size", newest()?.kind === "Frame" && newest()?.x === 450 && parseFloat(newest()!.style.width) > 1);

    await click(button("Shapes tools"));
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((el) => el.textContent?.includes("Polygon"))?.click();
    await frame();
    ok("the Shapes menu picks Polygon and the slot shows it", api().view().tool === "Polygon" && !!document.querySelector('.cs-toolbar [aria-label="Polygon"]'), api().view().tool);
    await drag(board, at(600, 100), 100, 100);
    const sides = document.querySelector<HTMLInputElement>('.cs-inspector input[aria-label="Sides"]');
    if (sides) {
      sides.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(sides, "6");
      sides.dispatchEvent(new Event("input", { bubbles: true }));
      key(sides, "Enter");
      sides.blur();
      await frame();
    }
    ok("Sides changes a polygon's count", newest()?.shape?.count === 6, sides ? String(newest()?.shape?.count) : "no Sides field");
    const polygon = newest()!.id;
    key(board, "z", { metaKey: true });
    await frame();
    key(board, "z", { metaKey: true });
    await frame();
    ok("undo takes a drawn shape back", !doc().elements.some((l) => l.id === polygon));
    await click(button("Shapes tools"));
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((el) => el.textContent?.includes("Star"))?.click();
    await frame();
    await drag(board, at(600, 100), 100, 100);
    const star = newest();
    ok("the Star tool draws a star", star?.shape?.kind === "Star" && star.name.startsWith("Star ") && !!star.path, star?.name ?? "nothing");
    key(board, "z", { metaKey: true });
    await frame();
    ok("undo takes the star back", !doc().elements.some((l) => l.id === star?.id));

    key(board, "p");
    // The overlay reads the tool from its render, so the press waits for one.
    await frame();
    await press(board, 100, 400);
    await press(board, 200, 460);
    await press(board, 300, 400);
    key(board, "Enter");
    await frame();
    const pen = newest();
    ok("Pen clicks a path and Enter ends it", pen?.kind === "Vector" && !!pen.path && points(pen.name) === 3 && api().view().tool === "select",
      pen ? `${pen.name}, ${pen.path ? points(pen.name) : 0} points` : "nothing");
    key(board, "P", { shiftKey: true });
    await frame();
    const before = doc().elements.length;
    await drag(board, at(400, 400), 200, 60);
    ok("⇧P draws with the pencil", doc().elements.length === before + 1 && !!newest()?.path, newest()?.name ?? "nothing");

    if (pen) {
      const target = elOf(pen.name);
      const c = center(target);
      await click(target);
      target.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: c.x, clientY: c.y }));
      await frame();
      const anchors = () => document.querySelectorAll('[aria-label="Vector controls"] [data-vpoint]:not([data-side])');
      ok("double-click opens point editing", anchors().length === 3 && board.hasAttribute("data-vector-editing"), `${anchors().length} anchors`);
      const d0 = layer(pen.name).path!.d;
      const first = anchors()[0];
      if (first) await drag(first, center(first), 0, 30);
      ok("dragging an anchor moves the point", layer(pen.name).path!.d !== d0, layer(pen.name).path!.d);
      const middle = anchors()[1];
      if (middle) await click(middle);
      key(board, "Backspace", { shiftKey: true });
      await frame();
      ok("⇧Backspace deletes the picked point and heals the path", points(pen.name) === 2, String(points(pen.name)));
      const segment = document.querySelector('[aria-label="Vector controls"] [data-vseg="0"]');
      const dblclick = (el: Element) => {
        const c = center(el);
        el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: c.x, clientY: c.y }));
      };
      if (segment) dblclick(segment);
      await frame();
      const inserted = networkOf(layer(pen.name).path!).vertices.at(-1)!;
      const box = layer(pen.name).path!;
      ok("double-clicking a segment adds a point where it was pressed",
        points(pen.name) === 3 && inserted.x > box.width * 0.3 && inserted.x < box.width * 0.7,
        `${points(pen.name)} points, new one at ${inserted.x.toFixed(1)} of ${box.width}`);
      // A new point is the network's newest vertex.
      const added = anchors()[anchors().length - 1];
      if (added) dblclick(added);
      await frame();
      ok("double-clicking a point makes it a curve", /C/.test(layer(pen.name).path!.d), layer(pen.name).path!.d);
      const d1 = layer(pen.name).path!.d;
      if (anchors()[0]) await click(anchors()[0]);
      key(board, "ArrowRight", { shiftKey: true });
      await frame();
      ok("arrows nudge the picked point", layer(pen.name).path!.d !== d1, layer(pen.name).path!.d);
      key(board, "p");
      await frame();
      // Pen draws on from a vertex with one segment, an end of the open path.
      const ends = vertexDegrees(networkOf(layer(pen.name).path!));
      const end = anchors()[ends.findIndex((n) => n === 1)];
      if (end) await click(end);
      await press(board, 420, 300);
      key(board, "Enter");
      await frame();
      ok("Pen extends an open path from its end", points(pen.name) === 4, String(points(pen.name)));
      ok("Enter leaves point editing", !anchors().length && !board.hasAttribute("data-vector-editing"));
    }
    const edited = pen && layer(pen.name).path!.d;

    await view({ op: "save" });
    disk.merges = false;
    await disk.draft(moved("Note", 1));
    await until(() => !!document.querySelector("[data-testid=canvas-agent-notice]"));
    key(board, "p");
    ok("a preview keeps the drawing tools off", api().view().tool === "select" && off(button("Shapes tools")));
    await disk.drop();
    disk.merges = true;
    await reopen();
    await frame();
    const saved = disk.read().elements.filter((l) => l.page === "vectors").map((l) => l.name);
    ok("point edits survive reopen", !!pen && disk.read().elements.find((l) => l.id === pen.id)?.path?.d === edited, edited ?? "no pen path");
    ok("drawn layers survive reopen", ["Ellipse", "Line", "Arrow", "Rectangle"].every((n) => saved.some((name) => name.startsWith(n + " "))) && saved.length >= 7, saved.join(", "));
  });
  // What a tool draws belongs under the pointer, so these compare the points the browser draws with
  // where the pointer went, never with the editor's own sums.
  // `brief` runs the cases of which frame takes the layer, where more than one could or none does (#240).
  for (const brief of [false, true]) for (const z of [1, 0.1, 4]) await step(`${brief ? "choosing a frame" : "drawing in frames"} at ${z * 100}%`, async () => {
    // A step before may have reopened the canvas, which draws a new board.
    const was = doc(), page = "drawing", board = document.querySelector(".cs-board")!;
    api().write((d) => ({ ...d, pages: [...d.pages, { id: page, name: "Drawing", background: "#e4e2dd" }] }));
    api().setPage(page);
    await frame();
    await nextFrame();
    const base = doc(), world = () => document.querySelector(".cs-world")!.getBoundingClientRect(), b = board.getBoundingClientRect();
    type Spot = [x: number, y: number];
    const make = (kind: Layer["kind"], name: string, parent: Layer | null, x: number, y: number, style: Record<string, string>, ...borders: string[]) => {
      const l = { ...newLayer(kind, page, parent?.id ?? null, x, y), name };
      l.style = { ...l.style, overflow: "visible", ...style };
      for (const border of borders) {
        const [width, sides = "All"] = border.split(" "), edge = newEffect("Border");
        l.effects.push({ ...edge, fields: { ...edge.fields, width, sides } });
      }
      return l;
    };
    /** Where points of a layer's border box show on the page, given as shares of its width and height; `inner` takes the box inside the border. */
    const drawnAt = (id: string, shares: Spot[], inner = false) => {
      const el = board.querySelector<HTMLElement>(`[data-layer="${id}"]`)!, css = getComputedStyle(el), at = world();
      const px = (side: string) => (inner ? 0 : parseFloat(css.getPropertyValue(`border-${side}-width`)));
      return shares.map(([x, y]): Spot => {
        const mark = document.createElement("i");
        Object.assign(mark.style, { position: "absolute", width: "0", height: "0",
          left: `calc(${x * 100}% + ${x * px("right") - (1 - x) * px("left")}px)`, top: `calc(${y * 100}% + ${y * px("bottom") - (1 - y) * px("top")}px)` });
        el.append(mark);
        const r = mark.getBoundingClientRect();
        mark.remove();
        return [(r.left - at.left) / zoom(), (r.top - at.top) / zoom()];
      });
    };
    const gap = (a: Spot, c: Spot) => Math.hypot(a[0] - c[0], a[1] - c[1]);
    const corners: Spot[] = [[0, 0], [1, 0], [0, 1], [1, 1]];
    const chrome = / Chrome\//.test(navigator.userAgent);
    // Files as large as a drag, where a layer's size says which frame it goes into.
    const s = 1 / z, [fileW, fileH] = brief ? [80 * s, 52 * s] : [24, 16];
    const picture = await new Promise<Blob>((done) => {
      const c = document.createElement("canvas");
      c.width = fileW;
      c.height = fileH;
      c.getContext("2d")!.fillRect(0, 0, fileW, fileH);
      c.toBlob((made) => done(made!), "image/png");
    });
    const pixel = await new Promise<string>((done) => {
      const read = new FileReader();
      read.onload = () => done(String(read.result));
      read.readAsDataURL(picture);
    });
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${fileW}" height="${fileH}"><rect width="${fileW}" height="${fileH}" fill="#2393f1"/></svg>`;
    const files = (kind: string) => {
      const data = new DataTransfer();
      data.items.add(kind === "SVG" ? new File([svg], "a.svg", { type: "image/svg+xml" }) : new File([picture], "a.png", { type: "image/png" }));
      return data;
    };
    // The frames cover the same part of the screen at every zoom, with borders of the same page width.
    const size = { width: 320 * s + "px", height: 240 * s + "px" };
    const free = (style: Record<string, string>, ...borders: string[]) => [make("Frame", "Framed", null, 40 * s, 40 * s, { ...size, ...style }, ...borders)];
    const inside = (outer: Layer[], ...more: ((parent: Layer) => Layer)[]) => more.reduce((all, one) => [...all, one(all.at(-1)!)], outer);
    const nested = (style: Record<string, string>, ...borders: string[]) => (parent: Layer) =>
      make("Frame", "Nested", parent, 20 * s, 20 * s, { width: 280 * s + "px", height: 200 * s + "px", ...style }, ...borders);
    const cases: Record<string, Layer[]> = {
      "no border": free({}),
      "a 6px border": free({}, "6px"),
      "a border on the left": free({}, "10px Left"),
      "a 1.5px border": free({}, "1.5px"),
      "a thick border": free({}, "thick"),
      "an em border": free({ fontSize: "20px" }, "0.35em"),
      "a rotated frame": free({ rotate: "30deg" }, "6px Left", "3px Top"),
      "a flipped frame": free({ scale: "-1 1" }, "6px Left"),
      "a frame rotated and flipped": free({ rotate: "-20deg", scale: "1 -1" }, "1.5px"),
      "a nested frame": inside(free({}, "6px"), nested({}, "4px")),
      "a frame nested in a rotated and flipped one": inside(free({ rotate: "15deg", scale: "-1 1" }, "6px Top"), nested({ rotate: "10deg" }, "1.5px")),
      "a frame that hugs": free({ width: "fit-content", height: "fit-content", padding: 130 * s + "px" }, "6px"),
      "a frame in an auto layout": inside(free({ display: "flex", padding: 20 * s + "px" }, "6px"), nested({}, "3px Left")),
      "a rotated frame with no border": free({ rotate: "30deg" }),
      "a flipped frame with no border": free({ scale: "-1 1" }),
    };
    // The spot pressed is in the middle of each of these.
    const whole = (kind: Layer["kind"], name: string, parent: Layer | null, style: Record<string, string> = {}) => make(kind, name, parent, parent ? 0 : 40 * s, parent ? 0 : 40 * s, { ...size, ...style });
    const group = (parent: Layer | null) => ({ ...whole("Frame", "Group", parent), effects: [], group: true as const });
    // `pressed` takes a click and a Pen path, which have no size at the press, where a layer 80 by 52 on screen goes further out.
    const chosen: [name: string, layers: Layer[], into: Layer | null, pressed?: Layer][] = [];
    {
      const [outer] = free({});
      const wide = { ...make("Frame", "Sized by a token", null, 40 * s, 40 * s, { ...size, width: "@drawing-width" }) };
      chosen.push(["a frame as wide as a token", [wide], wide]);
      const column = make("Frame", "Column", null, 40 * s, 40 * s, { ...size, display: "flex", flexDirection: "column", alignItems: "stretch" }), fills = make("Frame", "Fills", column, 0, 0, { width: "100%", height: "100%" });
      chosen.push(["a frame that fills an auto layout", [column, fills], fills]);
      const hugging = make("Frame", "Hugs", null, 40 * s, 40 * s, { width: "fit-content", height: "fit-content", display: "flex" }), held = make("Frame", "Held", hugging, 0, 0, size);
      chosen.push(["a frame in one that hugs it", [hugging, held], held]);
      const covers = [whole("Rectangle", "Cover", null), { ...whole("Text", "Words over", null), text: "Over it" }, { ...whole("Vector", "Path over", null), path: { d: "M0 0 L10 0 L10 10 L0 10 Z", width: 10, height: 10, fillRule: "nonzero" as const } }];
      for (const cover of covers) chosen.push([`a frame under a ${cover.kind}`, [outer, cover], outer]);
      const picture = whole("Rectangle", "Picture", null);
      picture.effects[0].fields = { ...picture.effects[0].fields, type: "Image", fit: "cover", image: pixel };
      chosen.push(["a frame under an image", [outer, picture], outer]);
      const component = { ...whole("React", "Component", null), code: "export default () => <p>Over it</p>" } as Layer;
      chosen.push(["a frame under a component", [outer, component], outer]);
      const child = whole("Rectangle", "Child", outer);
      chosen.push(["a shape inside a frame", [outer, child], outer]);
      const alone = group(null), within = group(outer), deeper = group(within), deepest = group(deeper);
      chosen.push(["a group", [alone, whole("Rectangle", "Grouped", alone)], null]);
      chosen.push(["groups three deep in a frame", [outer, within, deeper, deepest, whole("Rectangle", "Grouped", deepest)], outer]);
      const grouped = whole("Frame", "In a group", alone);
      chosen.push(["a frame in a group", [alone, grouped], grouped]);
      const over = make("Frame", "Over", null, 60 * s, 60 * s, size);
      chosen.push(["the upper of two frames", [outer, over], over]);
      const small = (overflow: string) => make("Frame", "Small", null, 40 * s, 40 * s, { width: 60 * s + "px", height: 60 * s + "px", overflow });
      const clips = small("hidden"), open = small("visible"), out = (parent: Layer) => make("Frame", "Sticks out", parent, 12 * s, 12 * s, size);
      const cut = out(clips), sticks = out(open);
      chosen.push(["the part of a frame its parent cuts off", [clips, cut], null]);
      chosen.push(["the part of a frame that sticks out of its parent", [open, sticks], sticks]);
      const locked = { ...over, id: "locked-over", locked: true as const }, hidden = make("Frame", "Hidden", null, 60 * s, 60 * s, { ...size, visibility: "hidden" });
      chosen.push(["a frame under a locked one", [outer, locked, whole("Frame", "In a locked one", locked)], outer]);
      chosen.push(["a frame under a hidden one", [outer, hidden, whole("Frame", "In a hidden one", hidden)], outer]);
      // Frames round the spot pressed, given by their size on screen and put on whole page pixels.
      const round = (name: string, parent: Layer | null, w: number, h: number, style: Record<string, string> = {}, ...borders: string[]) => {
        let x = Math.round((160 - w / 2) * s), y = Math.round((140 - h / 2) * s);
        for (let at = parent; at; at = layersOf.get(at) ?? null) [x, y] = [x - at.x, y - at.y];
        const l = make("Frame", name, parent, x, y, { width: w * s + "px", height: h * s + "px", ...style }, ...borders);
        layersOf.set(l, parent);
        return l;
      };
      const layersOf = new Map<Layer, Layer | null>();
      const little = round("Little", outer, 40, 30), middle = round("Middle", outer, 60, 40), inner = round("Inner", middle, 40, 30), lone = round("Lone", null, 40, 30);
      chosen.push(["a frame smaller than the layer, in a larger one", [outer, little], outer, little]);
      chosen.push(["two frames smaller than the layer, in a larger one", [outer, middle, inner], outer, inner]);
      chosen.push(["a frame on the page smaller than the layer", [lone], null, lone]);
      chosen.push(["a frame smaller than the layer over one it is not in", [outer, lone], null, lone]);
      const large = { ...open, id: "large", style: { ...open.style, width: 100 * s + "px", height: 100 * s + "px" } }, loose = round("Loose", large, 40, 30);
      chosen.push(["a frame smaller than the layer, sticking out of a larger one", [large, loose], null, loose]);
      for (const [what, w, h] of [["narrower than the layer alone", 40, 100], ["lower than the layer alone", 120, 30], ["as large as the layer", 80, 52]] as const) {
        const near = round("Near", outer, w, h);
        chosen.push([`a frame ${what}`, [outer, near], near]);
      }
      const across = round("Across", outer, 60, 40, { rotate: "90deg" }), along = round("Along", outer, 45, 70, { rotate: "90deg", scale: "-1 1" });
      chosen.push(["a turned frame the layer is only longer than", [outer, across], across]);
      chosen.push(["a turned and flipped frame smaller than the layer", [outer, along], outer, along]);
      const fits = { width: "fit-content", height: "fit-content" };
      const hugs = round("Hugs little", outer, 40, 30, { ...fits, padding: `${15 * s}px ${20 * s}px` }), bordered = round("Its border counts", outer, 84, 54, { ...fits, padding: `${21 * s}px ${36 * s}px` }, 6 * s + "px");
      chosen.push(["a frame that hugs less than the layer", [outer, hugs], outer, hugs]);
      chosen.push(["a frame whose border makes it large enough", [outer, bordered], bordered]);
      const token = round("Small by a token", outer, 40, 30, { width: "@small-width" });
      chosen.push(["a frame a token makes smaller than the layer", [outer, token], outer, token]);
    }
    for (const [name, frames, into, pressed = into] of brief ? chosen : Object.entries(cases).map(([name, frames]) => [name, frames, frames.at(-1)!, undefined] as const)) {
      const inFrame = into?.id ?? null, all = new Set(frames.map((l) => l.id));
      const fresh = async () => {
        api().edit(null);
        api().select([]);
        api().setTool("select");
        api().write(() => ({ ...base, tokens: [...base.tokens, { id: "drawing-width", kind: "Spacing" as const, name: "Drawing width", value: size.width }, { id: "small-width", kind: "Spacing" as const, name: "Small width", value: 40 * s + "px" }], elements: [...base.elements, ...frames] }));
        api().viewport.setViewport({ x: 20, y: 20, zoom: z });
        await frame();
      };
      // On the board: on whole page pixels at all three zooms, and inside every frame above.
      const from: Spot = [180, 160], to: Spot = [260, 212], back: Spot = [100, 108];
      const onPage = ([x, y]: Spot): Spot => [(x - 20) / z, (y - 20) / z];
      // The layer, not what it draws: a component's stand-in leaves the board as the component starts.
      const target = ([x, y]: Spot) => {
        const el = document.elementFromPoint(b.left + x, b.top + y)!;
        return el.closest(".cs-layer") ?? el;
      };
      const wrong: string[] = [];
      let worst = 0;
      // WebKit places boxes on whole device pixels before it turns them.
      const limit = chrome ? 0.05 : Math.max(0.05, 0.75 / devicePixelRatio);
      const check = (what: string, want: Spot[], got: Spot[]) => {
        const by = want.length === got.length ? Math.max(...want.map((p, i) => gap(p, got[i]))) : Infinity;
        worst = Math.max(worst, by);
        if (!(by < limit)) wrong.push(`${what} ${by.toFixed(2)}px`);
      };
      const added = () => doc().elements.find((l) => l.id === api().view().selected[0] && !all.has(l.id));
      /** Picks Pen or Pencil, whose overlay hears of it a render later. */
      const picked = async (tool: "Pen" | "Pencil") => {
        api().setTool(tool);
        await until(() => board.getAttribute("data-tool") === tool);
        await nextFrame();
        await frame();
      };
      /** A path's own points, or a box's corners from the top left as the page shows them. */
      const seen = (l: Layer): Spot[] => {
        if (l.path) return drawnAt(l.id, editablePaths(l.path.d).flatMap((p) => p.points).map((p): Spot => [p.x / l.path!.width, p.y / l.path!.height]));
        return drawnAt(l.id, corners).sort((p, q) => p[1] - q[1] || p[0] - q[0]);
      };
      const box = ([x, y]: Spot, w: number, h: number): Spot[] => [[x, y], [x + w, y], [x, y + h], [x + w, y + h]];

      // Auto layout places what is drawn over it.
      const placesShapes = brief || frames[0].style.display !== "flex";
      const goesInto = (what: string, l: Layer | undefined, want = inFrame) => {
        if (l && l.parent !== want) wrong.push(`${what} went into ${frames.find((f) => f.id === l.parent)?.name ?? "the page"}`);
      };
      for (const tool of !placesShapes ? [] : z === 1 ? (["Rectangle", "Text", "Line", "Frame", "Arrow", "Ellipse", "Polygon", "Star"] as const) : (["Rectangle", "Text", "Line"] as const))
        for (const [how, start, end] of [["dragged up and left", brief ? from : to, brief ? back : from], ["dragged", from, to], ["clicked", from, from]] as const) {
          // The rest are placed as one of the first three is, so one drag each will do.
          if (how !== "dragged up and left" && !["Rectangle", "Text", "Line"].includes(tool)) continue;
          if (brief && how === "dragged") continue;
          await fresh();
          api().setTool(tool);
          await drag(target(start), { x: b.left + start[0], y: b.top + start[1] }, end[0] - start[0], end[1] - start[1]);
          const l = added();
          if (!l) {
            wrong.push(`${tool} ${how} drew nothing`);
            continue;
          }
          const [p, q] = [onPage(start), onPage(end)], what = `${tool} ${how}`;
          goesInto(what, l, how === "clicked" ? (pressed?.id ?? null) : inFrame);
          if (tool === "Line") check(what, [p, how === "clicked" ? [p[0] + 100, p[1]] : q], seen(l));
          // An arrow's own line comes first in its path; the rest take their box from the corners.
          else if (tool === "Arrow") check(what, [p, how === "clicked" ? [p[0] + 100, p[1]] : q], seen(l).slice(0, 2));
          else {
            const w = parseFloat(l.style.width), h = parseFloat(getComputedStyle(board.querySelector(`[data-layer="${l.id}"]`)!).height);
            const sized = how === "clicked" || (w === Math.abs(q[0] - p[0]) && h === Math.abs(q[1] - p[1]));
            if (!sized) wrong.push(`${what} is ${w}×${h}`);
            // A mirrored corner comes back a hair off its neighbour, which would shuffle a sort.
            const tidy = seen({ ...l, path: undefined }).map(([x, y]): Spot => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]);
            const want = box([Math.min(p[0], q[0]), Math.min(p[1], q[1])], w, h);
            check(what, want, want.map((c) => tidy.reduce((near, t) => (gap(c, t) < gap(c, near) ? t : near))));
          }
        }

      await fresh();
      await picked("Pen");
      const clicks: Spot[] = [from, to, [180, 212]];
      for (const spot of clicks) await drag(target(spot), { x: b.left + spot[0], y: b.top + spot[1] }, 0, 0);
      key(board, "Enter");
      await frame();
      const pen = added();
      check("Pen", clicks.map(onPage), pen ? seen(pen) : []);
      goesInto("Pen", pen, pressed?.id ?? null);
      await fresh();
      await picked("Pencil");
      await drag(target(from), { x: b.left + from[0], y: b.top + from[1] }, 80, 52);
      const pencil = added(), ends = pencil ? seen(pencil) : [];
      check("Pencil", [from, to].map(onPage), ends.length ? [ends[0], ends.at(-1)!] : []);
      goesInto("Pencil", pencil);

      for (const kind of ["SVG", "image"]) {
        await fresh();
        // A drop's place is whole screen pixels, which the board need not start on.
        const clientX = Math.round(b.left + from[0]), clientY = Math.round(b.top + from[1]);
        target(from).dispatchEvent(new DragEvent("drop", { dataTransfer: files(kind), clientX, clientY, bubbles: true, cancelable: true }));
        await until(() => !!added(), 2000);
        await frame();
        const dropped = added();
        // The corner at the top left of the page, which a mirrored frame makes another of its own. Auto layout places a drop itself.
        const first = (l: Layer) => drawnAt(l.id, corners).reduce((near, c) => (c[0] + c[1] < near[0] + near[1] ? c : near));
        if (placesShapes) check(`${kind} dropped`, [onPage([clientX - b.left, clientY - b.top])], dropped ? [first(dropped)] : []);
        goesInto(`${kind} dropped`, dropped);
        if (brief || !inFrame) continue;
        await fresh();
        api().select([inFrame]);
        await frame();
        board.dispatchEvent(new ClipboardEvent("paste", { clipboardData: files(kind), bubbles: true, cancelable: true }));
        await until(() => !!added(), 2000);
        await frame();
        const pasted = added();
        check(`${kind} pasted`, drawnAt(inFrame, [[0.5, 0.5]], true), pasted ? drawnAt(pasted.id, [[0.5, 0.5]]) : []);
      }
      ok(`every tool lands under the pointer in ${name} at ${z * 100}%`, !wrong.length, `worst ${worst.toFixed(3)}px${wrong.length ? "; " + wrong.join(", ") : ""}`);
    }
    api().select([]);
    api().write(() => was);
    api().setPage(was.pages[0].id);
    await frame();
  });
  // The rest of #240: what a press, a key and an undo do around the frame a layer goes into.
  await step("frame a drawing goes into", async () => {
    const was = doc(), page = "into", board = document.querySelector(".cs-board")!;
    api().write((d) => ({ ...d, pages: [...d.pages, { id: page, name: "Into", background: "#e4e2dd" }] }));
    api().setPage(page);
    await frame();
    await nextFrame();
    const b = board.getBoundingClientRect(), at = (x: number, y: number) => ({ x: b.left + x, y: b.top + y });
    const make = (kind: Layer["kind"], name: string, parent: Layer | null, x: number, y: number, w: number, h: number, style: Record<string, string> = {}) => {
      const l = { ...newLayer(kind, page, parent?.id ?? null, x, y), name };
      return { ...l, style: { ...l.style, width: w + "px", height: h + "px", ...style } };
    };
    const left = make("Frame", "Left", null, 40, 40, 200, 200), right = make("Frame", "Right", null, 300, 40, 200, 200);
    const line = make("Frame", "Line up", null, 40, 300, 460, 120, { display: "flex", flexDirection: "row", gap: "10px", padding: "10px" });
    const items = ["One", "Two", "Three"].map((name) => make("Rectangle", name, line, 0, 0, 80, 80)), box = make("Frame", "Nested line", line, 0, 0, 120, 80, { display: "flex" });
    const layers = [left, right, line, items[0], box, items[1], items[2]], base = doc();
    const fresh = async (tool: Parameters<CanvasSdkApi["setTool"]>[0]) => {
      api().edit(null);
      api().select([]);
      api().write(() => ({ ...base, elements: [...base.elements, ...layers] }));
      api().viewport.setViewport({ x: 0, y: 0, zoom: 1 });
      api().setTool(tool);
      await until(() => board.getAttribute("data-tool") === tool);
      await nextFrame();
      await frame();
    };
    const known = new Set(layers.map((l) => l.id));
    const added = () => doc().elements.filter((l) => l.page === page && !known.has(l.id));
    const into = () => added().map((l) => layers.find((f) => f.id === l.parent)?.name ?? "the page").join() || "nothing";
    const over = (x: number, y: number) => document.elementFromPoint(b.left + x, b.top + y)!;
    const names = (parent: Layer) => doc().elements.filter((l) => l.parent === parent.id).map((l) => (known.has(l.id) ? l.name : "new")).join();
    try {
      for (const tool of ["Rectangle", "Ellipse", "Pencil"] as const) {
        const went: string[] = [];
        for (const [x, y, dx] of [[270, 100, 100], [200, 100, 200], [100, 100, 500], [270, 100, -100]]) {
          await fresh(tool);
          await drag(over(x, y), at(x, y), dx, 40);
          went.push(into());
        }
        ok(`${tool} goes where it is pressed, wherever the drag ends`, went.join() === "the page,Left,Left,the page", went.join());
      }

      for (const [tool, x, y, frameIn, want] of [["Rectangle", 480, 400, line, "One,Nested line,Two,Three,new"], ["Rectangle", 60, 340, line, "One,Nested line,Two,Three,new"], ["Text", 220, 350, box, "new"], ["Pencil", 220, 350, box, "new"]] as const) {
        await fresh(tool);
        await drag(over(x, y), at(x, y), 10, 10);
        ok(`${tool} drawn in the auto layout ${frameIn.name} at ${x} comes last in it`, names(frameIn) === want, names(frameIn));
        if (frameIn === line) {
          const [now, before] = [added()[0], items[2]].map((l) => board.querySelector(`[data-layer="${l.id}"]`)!.getBoundingClientRect().left);
          ok("and is drawn after the others", now > before, `${now} after ${before}`);
        }
      }

      await fresh("Rectangle");
      const count = doc().elements.length;
      await drag(over(100, 100), at(100, 100), 50, 40);
      const drew = doc().elements.length;
      api().undo();
      await frame();
      ok("one undo takes a layer drawn in a frame away", drew === count + 1 && doc().elements.length === count && !added().length, `${count}, ${drew}, ${doc().elements.length}`);

      await fresh("Rectangle");
      const release = await hold(over(100, 100), at(100, 100), 50, 40);
      key(board, "Escape");
      await release();
      ok("Escape in the middle of a drag draws nothing", into() === "nothing" && api().view().tool === "Rectangle", into());

      for (const [name, init] of [[" ", {}], ["Meta", { metaKey: true }]] as const) {
        await fresh("Rectangle");
        const { x, y, zoom } = api().viewport.get();
        const done = await hold(over(100, 100), at(100, 100), 50, 40);
        key(board, name, init);
        await done();
        key(board, name, {}, "keyup");
        const view = api().viewport.get();
        ok(`${name === " " ? "Space" : "⌘"} held while drawing changes nothing`, into() === "Left" && added()[0].style.width === "50px" && view.x === x && view.y === y && view.zoom === zoom, `${into()}, ${added()[0]?.style.width}`);
      }

      for (const [what, change, want] of [
        ["deleted", (d: Document) => ({ ...d, elements: d.elements.filter((l) => l.id !== left.id) }), "the page"],
        ["locked", (d: Document) => ({ ...d, elements: d.elements.map((l) => (l.id === left.id ? { ...l, locked: true as const } : l)) }), "the page"],
        ["hidden", (d: Document) => ({ ...d, elements: d.elements.map((l) => (l.id === left.id ? { ...l, style: { ...l.style, visibility: "hidden" } } : l)) }), "the page"],
        ["moved", (d: Document) => ({ ...d, elements: d.elements.map((l) => (l.id === left.id ? { ...l, x: 20 } : l)) }), "Left"],
      ] as const) {
        await fresh("Rectangle");
        // Held by the board, as the pointer capture does, since the frame itself may go.
        const done = await hold(board, at(100, 100), 50, 40);
        api().write(change);
        await frame();
        await done();
        const l = added()[0], r = l && board.querySelector(`[data-layer="${l.id}"]`)!.getBoundingClientRect();
        ok(`a frame ${what} under a drag leaves the layer where it was drawn`, into() === want && Math.abs(r.left - b.left - 100) < 0.5 && Math.abs(r.top - b.top - 100) < 0.5, `${into()} at ${r && r.left - b.left}`);
      }

      // The view leaves the frame far behind, whose place in its auto layout only the board can say.
      for (const far of [650, 1300, 5000]) {
        await fresh("Rectangle");
        const pad = make("Frame", "Pad", null, 40, 500, 400, 300, { display: "flex", padding: "100px" }), within = make("Frame", "Within", pad, 0, 0, 150, 80);
        api().write((d) => ({ ...d, elements: [...d.elements, pad, within] }));
        api().viewport.setViewport({ x: 0, y: -400, zoom: 1 });
        await frame();
        const done = await hold(board, at(160, 220), 20, 20);
        board.dispatchEvent(new WheelEvent("wheel", { deltaX: far, clientX: at(300, 300).x, clientY: at(300, 300).y, bubbles: true, cancelable: true }));
        await until(() => api().viewport.get().x === -far);
        await new Promise((r) => setTimeout(r, 400));
        await done();
        api().viewport.setViewport({ x: 0, y: -400, zoom: 1 });
        await until(() => !!board.querySelector(`[data-layer="${within.id}"]`));
        await frame();
        const l = doc().elements.find((l) => l.id === api().view().selected[0]), r = l && board.querySelector(`[data-layer="${l.id}"]`)?.getBoundingClientRect();
        ok(`a pan of ${far}px during a drag leaves the layer where it was pressed`, l?.parent === within.id && !!r && Math.abs(r.left - b.left - 160) < 0.5 && Math.abs(r.top - b.top - 220) < 0.5,
          `${layers.concat(pad, within).find((f) => f.id === l?.parent)?.name ?? "the page"} at ${r && r.left - b.left}, ${r && r.top - b.top}`);
      }

      // A layer larger than its frame goes onto the page, and nothing moves as the pointer lets go.
      for (const tool of ["Rectangle", "Ellipse", "Pencil"] as const) {
        await fresh(tool);
        const elements = doc().elements.length, done = await hold(over(60, 60), at(60, 60), 240, 230);
        const shape = () => board.querySelector(tool === "Pencil" ? '[aria-label="Vector controls"] path' : ".cs-draft")?.getBoundingClientRect();
        const before = shape();
        await done();
        const l = added()[0], after = l && board.querySelector(`[data-layer="${l.id}"]`)!.getBoundingClientRect();
        const by = before && after ? Math.max(Math.abs(before.left - after.left), Math.abs(before.top - after.top), Math.abs(before.right - after.right), Math.abs(before.bottom - after.bottom)) : Infinity;
        ok(`${tool} larger than its frame lands on the page where the drag showed it`, into() === "the page" && by < 1, `${into()}, ${by.toFixed(2)}px off`);
        api().undo();
        await frame();
        ok(`and one undo takes the ${tool} away`, doc().elements.length === elements && !added().length);
      }

      await fresh("select");
      const two = new DataTransfer(), file = (w: number) => new File([`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${w}"><rect width="${w}" height="${w}"/></svg>`], w + ".svg", { type: "image/svg+xml" });
      two.items.add(file(50));
      two.items.add(file(250));
      over(100, 100).dispatchEvent(new DragEvent("drop", { dataTransfer: two, clientX: at(100, 100).x, clientY: at(100, 100).y, bubbles: true, cancelable: true }));
      await until(() => added().filter((l) => l.kind === "Frame").length === 2);
      const files = added().filter((l) => l.kind === "Frame").map((l) => `${parseFloat(l.style.width)} in ${layers.find((f) => f.id === l.parent)?.name ?? "the page"}`).join();
      ok("of two files dropped together, the one larger than the frame goes onto the page", files === "50 in Left,250 in the page", files);
      api().undo();
      await frame();
      ok("and one undo takes both away", !added().length);

      for (const parent of [null, left]) {
        await fresh("select");
        const group = { ...make("Frame", "Group", parent, 20, 20, 60, 60), group: true as const };
        api().write((d) => ({ ...d, elements: [...d.elements, group] }));
        api().select([group.id]);
        await frame();
        const clip = new DataTransfer();
        clip.items.add(file(50));
        board.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clip, bubbles: true, cancelable: true }));
        const pasted = () => added().find((l) => l.name !== "Group" && !added().some((p) => p.id === l.parent && p.name !== "Group"));
        await until(() => !!pasted());
        ok(`an SVG pasted with a group${parent ? " in a frame" : ""} selected doesn't go into the group`, !!pasted() && pasted()!.parent !== group.id);
      }

      // One look at the press, however far the pointer goes.
      const real = document.elementsFromPoint;
      for (const tool of ["Rectangle", "Pencil"] as const) {
        await fresh(tool);
        const start = over(100, 100);
        let looks = 0;
        document.elementsFromPoint = (x, y) => (looks++, real.call(document, x, y));
        await drag(start, at(100, 100), 90, 60);
        document.elementsFromPoint = real;
        ok(`${tool} looks for its frame once`, looks === 1 && into() === "Left", `${looks} looks`);
      }
    } finally {
      api().select([]);
      api().setTool("select");
      api().write(() => was);
      api().setPage(was.pages[0].id);
      await frame();
    }
  });
  await step("video", async () => {
    api().write((d) => ({ ...d, pages: [...d.pages, { id: "videos", name: "Videos", background: "#e4e2dd" }] }));
    api().setPage("videos");
    await frame();
    await new Promise((r) => setTimeout(r, 50));
    api().viewport.setViewport({ x: 0, y: 0, zoom: 1 });
    await frame();
    const board = document.querySelector(".cs-board")!;
    // A short red clip, recorded here so the check needs no file of its own.
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const paint = () => {
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#e0201c";
      ctx.fillRect(0, 0, 160, 90);
    };
    paint();
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: "video/webm" });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => chunks.push(e.data);
    const timer = setInterval(paint, 30);
    recorder.start();
    await new Promise((r) => setTimeout(r, 700));
    const stopped = new Promise((r) => (recorder.onstop = r));
    recorder.stop();
    await stopped;
    clearInterval(timer);
    const files = new DataTransfer();
    files.items.add(new File(chunks, "clip.webm", { type: "video/webm" }));
    const b = board.getBoundingClientRect();
    board.dispatchEvent(new DragEvent("drop", { dataTransfer: files, clientX: b.left + 300, clientY: b.top + 200, bubbles: true, cancelable: true }));
    const landed = await until(() => doc().elements.some((l) => l.page === "videos" && l.kind === "Video"), 8000);
    const clip = doc().elements.find((l) => l.page === "videos" && l.kind === "Video");
    ok("a dropped video lands as a video layer", landed && !!clip?.video?.startsWith("data:video/webm"), clip?.name ?? "nothing");
    if (!clip) return;
    await frame();
    const video = () => elOf(clip.name).querySelector("video")!;
    ok("the board draws the video, not a placeholder", !!video() && !elOf(clip.name).querySelector(".cs-placeholder"));
    await click(row(clip.name));
    ok("a selected video shows its controls", video().hasAttribute("controls"));

    const r = video().getBoundingClientRect();
    const x0 = layer(clip.name).x;
    await drag(video(), { x: r.left + r.width / 2, y: r.bottom - 6 }, 40, 0);
    ok("a press on the control bar does not drag the layer", layer(clip.name).x === x0, `x ${x0} → ${layer(clip.name).x}`);
    // A short clip is mostly control bar, so the body press goes near its top.
    await drag(video(), { x: r.left + r.width / 2, y: r.top + 8 }, 40, 0);
    ok("dragging the video's body moves the layer", layer(clip.name).x !== x0, `x ${x0} → ${layer(clip.name).x}`);
    // Turned a quarter, the control bar runs down the left side on screen.
    api().write((d) => ({ ...d, elements: d.elements.map((l) => (l.id === clip.id ? { ...l, style: { ...l.style, rotate: "90deg" } } : l)) }));
    await frame();
    const turned = video().getBoundingClientRect(),
      x1 = layer(clip.name).x,
      y1 = layer(clip.name).y,
      zoomNow = api().viewport.get().zoom;
    await drag(video(), { x: turned.left + turned.width / 2 - (video().offsetHeight / 2 - 6) * zoomNow, y: turned.top + turned.height / 2 }, 0, 40);
    ok("on a turned video the control bar still works it", layer(clip.name).x === x1 && layer(clip.name).y === y1, `at ${x1},${y1} → ${layer(clip.name).x},${layer(clip.name).y}`);
    api().write((d) => ({ ...d, elements: d.elements.map((l) => (l.id === clip.id ? { ...l, style: { ...l.style, rotate: "0deg" } } : l)) }));
    await frame();

    video().muted = true;
    await video().play().catch(() => {});
    const playing = !video().paused;
    key(board, "Escape");
    await frame();
    ok("deselecting pauses the video and hides its controls", playing && video().paused && !video().hasAttribute("controls"), `playing ${playing}, paused ${video().paused}`);

    await click(row(clip.name));
    video().focus();
    key(video(), "Backspace");
    await frame();
    ok("keys on a focused video stay with it", doc().elements.some((l) => l.id === clip.id));

    await until(() => video().readyState >= 2, 3000);
    // The pane may be narrow, so the clip is brought to the board's corner before Ask looks.
    api().viewport.setViewport({ x: 20 - layer(clip.name).x, y: 20 - layer(clip.name).y, zoom: 1 });
    await frame();
    const area = video().getBoundingClientRect();
    const surface = document.querySelector(".cs-board")!.getBoundingClientRect();
    const spot = { x: Math.round(area.left + area.width / 2 - surface.left), y: Math.round(area.top + area.height / 3 - surface.top) };
    const asked = await (canvasWindowPart("ask", { ...file, canvas: file.name, command: { group: "view",
      args: { op: "annotate", ...spot, width: 4, height: 4, note: "Video" } } }) as Promise<unknown>).then(() => "", (e: unknown) => `${e} at ${spot.x},${spot.y} on a ${Math.round(surface.width)}×${Math.round(surface.height)} board`);
    if (asked) throw Error(asked);
    const crop = new Image();
    crop.src = readAnnotations("demo-canvas").at(-1)?.crop?.preview ?? "";
    await crop.decode().catch(() => {});
    const pixel = document.createElement("canvas").getContext("2d")!;
    pixel.drawImage(crop, 0, 0);
    const [red, green, blue] = pixel.getImageData(1, 1, 1, 1).data;
    ok("Ask captures what the video shows", red > 180 && green < 80 && blue < 80, `${red},${green},${blue}`);
    clearAnnotations("demo-canvas");

    await view({ op: "save" });
    await reopen();
    await frame();
    ok("a video survives reopen", disk.read().elements.find((l) => l.id === clip.id)?.video === clip.video);
    // An agent's new video stays under its skeleton until the agent's cursor has reached it.
    // Its page is up first: the cursor passes over a layer the board has not drawn yet.
    api().setPage("videos");
    await frame();
    await disk.draft((d) => ({ ...d, elements: [...d.elements, { ...d.elements.find((l) => l.id === clip.id)!, id: "agent-clip", name: "Agent clip", x: 40 }] }));
    await until(() => !!document.querySelector('[data-layer="agent-clip"][data-building]'), 3000);
    const building = document.querySelector<HTMLElement>('[data-layer="agent-clip"][data-building] > .cs-video');
    ok("a video an agent is still building stays hidden", !!building && getComputedStyle(building).visibility === "hidden", building ? getComputedStyle(building).visibility : "no skeleton");
    await disk.drop();
    await until(() => !document.querySelector('[data-layer="agent-clip"]'), 3000);

    api().setPage("videos");
    await frame();
    api().write((d) => ({ ...d, elements: d.elements.map((l) => (l.id === clip.id ? { ...l, video: "data:video/mp4;base64,AAAA" } : l)) }));
    const said = await until(() => !!elOf(clip.name).querySelector(".cs-placeholder")?.textContent?.includes("can’t be played"), 3000);
    ok("a video the browser cannot play says so", said);
  });

  await step("react layers", async () => {
    const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
    const page = layer("Home").page;
    const make = (name: string, x: number, y: number, code: string, hugs = false) => {
      const l = { ...newLayer("React", page, null, x, y), name, code };
      l.style = { ...l.style, ...(hugs ? { width: "fit-content", height: "fit-content" } : { width: "160px", height: "100px" }) };
      return l;
    };
    const box = (w: string, h = "40px") => `export default () => <div style={{ width: ${w}, height: "${h}", background: "#2f6bff" }} />;`;
    // The frame's page is out of this page's reach, so what it can reach comes back as a width.
    const probe = `const open = (run) => { try { run(); return 1; } catch { return 0; } };
const reached = [
  () => { if (self.origin !== "null") return; throw 0; },
  () => parent.document.title,
  () => localStorage.length,
  () => { if (!document.cookie) throw 0; }, // WebKit answers an empty string rather than throwing
  () => { if (!window.__TAURI_INTERNALS__) throw 0; },
].map(open);
export default () => <div style={{ width: reached.reduce((n, r) => n + r, 0) * 100 + 50, height: 30 }} />;`;
    const made = [
      make("Hugger", 900, 240, box('"120px"'), true),
      make("Probe", 900, 320, probe, true),
      make("Fixed", 1100, 240, box('"100%"', "100%")),
      make("Uncompiled", 1100, 360, "export default () => <div>;"),
      make("Crashing", 1100, 480, `export default () => { throw Error("no such list"); };`),
      make("Late error", 1100, 600, `import { useEffect } from "react";
export default () => { useEffect(() => { setTimeout(() => { throw Error("late trouble"); }); }, []); return <p>Still here</p>; };`),
    ];
    document.cookie = "canvas-check=1";
    let loads = 0;
    const loaded = (e: Event) => void (e.target instanceof HTMLIFrameElement && loads++);
    document.addEventListener("load", loaded, true);
    const frameOf = (name: string) => elOf(name)?.querySelector("iframe");
    const running = (name: string) => !!frameOf(name) && !elOf(name).querySelector(".cs-placeholder");
    try {
      await disk.edit((d) => ({ ...d, elements: [...d.elements, ...made] }), true);
      api().fit();
      await until(() => ["Hugger", "Probe", "Fixed", "Late error"].every(running), 15000);
      ok("React layers run their components", ["Hugger", "Probe", "Fixed", "Late error"].every(running));
      await until(() => (elOf("Hugger") as HTMLElement).offsetWidth === 120, 3000);
      await click(row("Hugger"));
      const size = () => document.querySelector(".cs-selection")!.getAttribute("data-size");
      ok("a hugging component sizes its layer and the size badge", size() === "120 Hug × 40 Hug", String(size()));
      const width = document.querySelector<HTMLInputElement>('.cs-dimensions input[aria-label="W"]')?.value;
      ok("the inspector reads the component's size", width === "120", String(width));
      const sizing = document.querySelector<HTMLElement>('[aria-label="width sizing"]')!;
      ok("the inspector offers Hug", sizing.textContent === "Hug" && !sizing.hasAttribute("disabled"), sizing.textContent ?? "");
      const reach = (elOf("Probe") as HTMLElement).offsetWidth;
      ok("the frame reaches nothing of Carbon's", reach === 50, `width ${reach}, 50 when every try is blocked`);
      const sandbox = [...document.querySelectorAll(".cs-board iframe")].map((f) => f.getAttribute("sandbox"));
      ok("every frame is sandboxed without its origin", sandbox.length > 0 && sandbox.every((v) => v === "allow-scripts allow-forms"), sandbox.join(" | "));
      const said = (name: string, part: string) => elOf(name).querySelector(part)?.textContent ?? "";
      ok("a compile error shows on its layer", said("Uncompiled", ".ce-react-error").startsWith("Line 1"), said("Uncompiled", ".ce-react-error"));
      await until(() => !!said("Crashing", ".ce-react-error") && !!said("Late error", ".cs-react-note"), 3000);
      ok("a crash shows on its layer", said("Crashing", ".ce-react-error") === "no such list", said("Crashing", ".ce-react-error"));
      ok("a later error shows over the running component", said("Late error", ".cs-react-note") === "late trouble" && running("Late error"));

      const before = loads;
      const drag0 = { ...layer("Fixed") };
      await drag(elOf("Fixed"), center(elOf("Fixed")), 30, 20);
      ok("a drag over the component moves its layer", layer("Fixed").x !== drag0.x && selectedNames().join() === "Fixed", `x ${drag0.x}→${layer("Fixed").x}`);
      const home = api().viewport.get();
      for (const zoom of [home.zoom * 2, home.zoom / 2, home.zoom]) {
        api().viewport.setViewport({ ...home, zoom });
        await pause(250);
      }
      // Far enough that the board culls everything, then back.
      api().viewport.setViewport({ ...home, x: home.x - 20000 });
      await pause(400);
      const away = !!frameOf("Fixed") && !elOf("Note");
      api().viewport.setViewport(home);
      await pause(400);
      await disk.edit((d) => ({ ...d, elements: d.elements.map((l) => (l.name === "Note" ? { ...l, y: l.y + 1 } : l)) }), true);
      await pause(200);
      ok("a culled page keeps its frames", away);
      ok("drags, zooms, pans and outside edits reload no frame", loads === before, `${loads - before} loads`);

      const live = () => frameOf("Fixed")?.dataset.live === "true" && !frameOf("Fixed")!.inert;
      const enter = () => pointer(elOf("Fixed"), "dblclick", center(elOf("Fixed")).x, center(elOf("Fixed")).y);
      await click(elOf("Fixed"));
      ok("a selected component takes no input", !live());
      enter();
      await frame();
      ok("a double-click enters the component", live() && document.activeElement === frameOf("Fixed"));
      key(board, "Escape");
      await frame();
      ok("Escape leaves it and keeps the selection", !live() && selectedNames().join() === "Fixed", selectedNames().join());
      key(board, "Enter");
      await frame();
      ok("Enter enters it", live());
      await click(row("Note"));
      ok("picking another layer leaves it", !live());
      await click(elOf("Fixed"));
      enter();
      await frame();
      api().setTool("hand");
      await frame();
      ok("the Hand tool leaves it", !live());
      api().setTool("select");

      const list = make("List", 900, 420, `import { useEffect, useState } from "react";
export default () => {
  const [rows, setRows] = useState(2);
  useEffect(() => { if (rows < 7) { const t = setTimeout(() => setRows(rows + 1), 150); return () => clearTimeout(t); } }, [rows]);
  return <div style={{ width: 90, height: rows * 40 }} />;
};`, true);
      await disk.edit((d) => ({ ...d, elements: [...d.elements, list] }), true);
      const heights: number[] = [];
      await until(() => {
        const h = document.querySelector<HTMLElement>(`[data-layer="${list.id}"]`)?.offsetHeight ?? 0;
        if (h && running("List") && h !== heights.at(-1)) heights.push(h);
        return h === 280;
      }, 8000);
      ok("a growing list only grows its layer", heights.at(-1) === 280 && heights.every((h, i) => !i || h > heights[i - 1]), heights.join(" → "));

      const outside = document.createElement("textarea");
      document.body.append(outside);
      try {
        await click(elOf("Fixed"));
        enter();
        await frame();
        outside.focus();
        const reloads = loads;
        await disk.edit((d) => ({ ...d, elements: d.elements.map((l) => (l.name === "Fixed" ? { ...l, code: l.code + "\n" } : l)) }), true);
        await until(() => loads > reloads && running("Fixed"), 8000);
        ok("new code for an entered component leaves the keyboard where the reader types", loads > reloads && document.activeElement === outside);
      } finally {
        outside.remove();
      }
      await click(elOf("Fixed"));
      enter();
      await frame();
      await click(row("Fixed"));
      api().remove();
      await frame();
      const there = () => doc().elements.some((l) => l.name === "Fixed");
      const gone = !there();
      api().undo();
      await until(there, 3000);
      await frame();
      ok("a component deleted while entered comes back not entered", gone && there() && !!elOf("Fixed") && !live());

      // A page of components starts a couple at a time.
      let most = 0;
      const watch = new MutationObserver(() => {
        most = Math.max(most, document.querySelectorAll(".cs-board .cs-placeholder + iframe").length);
      });
      watch.observe(board, { childList: true, subtree: true });
      const many = Array.from({ length: 12 }, (_, i) => make("Tile " + i, 900 + (i % 4) * 170, 760 + Math.floor(i / 4) * 110, box('"100%"', "100%")));
      await disk.edit((d) => ({ ...d, elements: [...d.elements, ...many] }), true);
      api().fit();
      const all = await until(() => many.every((l) => running(l.name)), 20000);
      watch.disconnect();
      ok("many components start two at a time", !!all && most > 0 && most <= 2, `${most} at once`);
    } finally {
      document.removeEventListener("load", loaded, true);
      document.cookie = "canvas-check=; max-age=0";
      await disk.edit((d) => ({ ...d, elements: d.elements.filter((l) => l.kind !== "React") }), true);
      api().fit();
      await frame();
    }
  });

  // A page of their own, so nothing the other steps left overlaps the components.
  const onOwnPage = async (layers: Layer[], run: (loads: () => number) => Promise<void>) => {
    const home = layer("Home").page;
    let loads = 0;
    const loaded = (e: Event) => void (e.target instanceof HTMLIFrameElement && loads++);
    document.addEventListener("load", loaded, true);
    try {
      await disk.edit((d) => ({ ...d, pages: [...d.pages, { id: "components", name: "Components", background: "#e4e2dd" }], elements: [...d.elements, ...layers] }), true);
      api().setPage("components");
      await until(() => !!document.querySelector(`[data-layer="${layers[0].id}"]`), 3000);
      api().fit();
      await run(() => loads);
    } finally {
      document.removeEventListener("load", loaded, true);
      api().setPage(home);
      await disk.edit((d) => ({ ...d, pages: d.pages.filter((p) => p.id !== "components"), elements: d.elements.filter((l) => l.page !== "components") }), true);
      await frame();
    }
  };
  const component = (name: string, x: number, y: number, parent: string | null = null, style: Record<string, string> = {}) => {
    const l = { ...newLayer("React", "components", parent, x, y), name, code: `export default () => <div style={{ width: 160, height: 100, background: "#2f6bff" }} />;` };
    l.style = { ...l.style, width: "160px", height: "100px", ...style };
    return l;
  };
  const drawn = (name: string) => document.querySelector<HTMLElement>(`[data-layer="${layer(name).id}"]`)!;
  const runs = (name: string) => !!drawn(name)?.querySelector("iframe") && !drawn(name).querySelector(".cs-placeholder");

  await step("react layers restacked", async () => {
    const row = { ...newLayer("Frame", "components", null, 0, 300), name: "Row" };
    row.style = { ...row.style, width: "600px", height: "140px", display: "flex", flexDirection: "row", gap: "10px" };
    const plain = { ...newLayer("Rectangle", "components", null, 60, 40), name: "Plain" };
    plain.style = { ...plain.style, width: "400px", height: "40px" };
    const inRow = { ...newLayer("Rectangle", "components", row.id, 0, 0), name: "In row" };
    const names = ["One", "Two", "Three", "Four", "Five"];
    // One, Two and Three overlap in a stair; Four and Five sit in auto layout.
    const made = [component("One", 0, 0), component("Two", 80, 20), component("Three", 160, 40), plain, row, component("Four", 0, 0, row.id), component("Five", 0, 0, row.id), inRow];
    await onOwnPage(made, async (loads) => {
      await until(() => names.every(runs), 15000);
      ok("components to restack are running", names.every(runs));
      const before = loads();
      const top = (a: string, b: string) => {
        const x = drawn(a).getBoundingClientRect(), y = drawn(b).getBoundingClientRect();
        const at = document.elementsFromPoint((Math.max(x.left, y.left) + Math.min(x.right, y.right)) / 2, (Math.max(x.top, y.top) + Math.min(x.bottom, y.bottom)) / 2);
        const ids = at.map((el) => el.getAttribute("data-layer"));
        return ids.indexOf(layer(a).id) < ids.indexOf(layer(b).id) ? a : b;
      };
      const restack = async (order: string[]) => {
        api().write((d) => ({ ...d, elements: [...d.elements.filter((l) => !order.includes(l.name)), ...order.map((n) => d.elements.find((l) => l.name === n)!)] }));
        await frame();
      };
      ok("a plain layer starts in front", top("Plain", "Two") === "Plain" && top("Plain", "Three") === "Plain");
      await restack(["Plain", "One", "Two", "Three"]);
      ok("sent to the back, it is drawn behind every component", ["One", "Two", "Three"].every((n) => top("Plain", n) === n));
      await restack(["Three", "Plain", "One", "Two"]);
      ok("components restack among themselves", top("Three", "Two") === "Two" && top("Three", "Plain") === "Plain" && top("Plain", "One") === "One");
      await restack(["In row", "Five", "Four"]);
      const left = (n: string) => drawn(n).getBoundingClientRect().left;
      ok("auto layout lays out in the new order", left("In row") < left("Five") && left("Five") < left("Four"), ["In row", "Five", "Four"].map((n) => Math.round(left(n))).join(" "));
      api().undo();
      await frame();
      ok("undo lays it out as before", left("Four") < left("Five") && left("Five") < left("In row"));
      // Just after One in the document, so under Two.
      const bare = { ...newLayer("Rectangle", "components", null, 85, 25), name: "Bare" };
      bare.style = { width: "60px", height: "20px" };
      api().write((d) => ({ ...d, elements: d.elements.flatMap((l) => (l.name === "One" ? [l, bare] : [l])) }));
      await frame();
      ok("a layer with no rotate stacks as the document says", !!drawn("Bare") && top("Bare", "One") === "Bare" && top("Bare", "Two") === "Two");
      await new Promise((done) => setTimeout(done, 500));
      ok("restacking reloads no component", loads() === before && names.every(runs), `${loads() - before} loads`);
    });
  });

  await step("react layers at the limit", async () => {
    const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
    const limit = 40;
    const made = Array.from({ length: 60 }, (_, i) => component("Many " + i, (i % 10) * 180, Math.floor(i / 10) * 120));
    const hugger = component("Leaver", 5000, 0, null, { width: "fit-content", height: "fit-content" });
    await onOwnPage(made, async (loads) => {
      const count = () => document.querySelectorAll(".cs-board iframe").length;
      let most = 0;
      const watch = new MutationObserver(() => (most = Math.max(most, count())));
      watch.observe(board, { childList: true, subtree: true });
      const settled = () => made.filter((l) => runs(l.name)).length === limit;
      await until(settled, 30000);
      const b = board.getBoundingClientRect(), mid = { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      const far = (l: Layer) => {
        const r = drawn(l.name).getBoundingClientRect();
        return Math.hypot(Math.max(r.left - mid.x, 0, mid.x - r.right), Math.max(r.top - mid.y, 0, mid.y - r.bottom));
      };
      const on = made.filter((l) => runs(l.name)), off = made.filter((l) => !runs(l.name));
      ok("no more than the limit run at once", on.length === limit && most === limit, `${on.length} running, ${most} at most`);
      ok("the ones nearest the middle run", Math.max(...on.map(far)) <= Math.min(...off.map(far)) + 1);
      ok("the others show their name", off.every((l) => drawn(l.name).textContent === "React · " + l.name));
      const before = loads();
      await pause(2500);
      ok("with the view still, none stops or starts", loads() === before && settled());

      const picked = off.at(-1)!;
      await click(drawn(picked.name));
      pointer(drawn(picked.name), "dblclick", center(drawn(picked.name)).x, center(drawn(picked.name)).y);
      ok("a double-click runs one that waits, in the room of another", await until(() => runs(picked.name), 8000) && count() === limit && drawn(picked.name).querySelector("iframe")!.dataset.live === "true", picked.name);
      key(board, "Escape");
      await frame();

      const waiting = off[0];
      api().viewport.setViewport({ x: b.width / 2 - waiting.x - 80, y: b.height / 2 - waiting.y - 50, zoom: 2 });
      ok("one waiting starts when the others leave the view", await until(() => runs(waiting.name), 8000), waiting.name);
      ok("the limit holds after a move", most === limit && count() <= limit, `${most} at most`);
      watch.disconnect();

      api().fit();
      await until(settled, 8000);
      const kept = made.find((l) => runs(l.name))!;
      await click(drawn(kept.name));
      pointer(drawn(kept.name), "dblclick", center(drawn(kept.name)).x, center(drawn(kept.name)).y);
      await frame();
      const live = () => drawn(kept.name)?.querySelector("iframe")?.dataset.live === "true";
      const entered = live();
      // The entered one goes far off screen by an edit, so nothing but leaving it can free its slot.
      api().write((d) => ({ ...d, elements: d.elements.map((l) => (l.id === kept.id ? { ...l, x: 40000 } : l)) }));
      await pause(1500);
      const held = live() && made.filter((l) => l !== kept && runs(l.name)).length === limit - 1;
      api().edit(null);
      ok("one left off screen gives its slot up at once", entered && held && await until(() => made.filter((l) => l !== kept && runs(l.name)).length === limit, 5000));

      const broken = made.slice(0, 45).map((l) => l.id);
      await disk.edit((d) => ({ ...d, elements: d.elements.map((l) => (broken.includes(l.id) ? { ...l, code: "export default () => <div>;" } : l)) }), true);
      const others = made.slice(45).filter((l) => l !== kept);
      ok("code that doesn't compile always shows its error, and holds no slot",
        await until(() => others.every((l) => runs(l.name)), 15000) && made.slice(0, 45).filter((l) => l !== kept).every((l) => !!drawn(l.name).querySelector(".ce-react-error")));

      await disk.edit((d) => ({ ...d, elements: [...d.elements.filter((l) => !made.some((m) => m.id === l.id)), hugger] }), true);
      const see = () => api().viewport.setViewport({ x: 200 - hugger.x, y: 200, zoom: 1 });
      see();
      await until(() => runs("Leaver") && drawn("Leaver").offsetWidth === 160, 10000);
      const size = () => `${drawn("Leaver").offsetWidth}×${drawn("Leaver").offsetHeight}`;
      const was = size();
      api().viewport.setViewport({ x: 200, y: 20000, zoom: 1 });
      await pause(5000);
      ok("a hugging component keeps running for a while off screen", runs("Leaver"));
      const stopped = await until(() => !drawn("Leaver").querySelector("iframe"), 32000);
      ok("then stops, at the size it had", stopped && was === "160×100" && size() === was, `${was} → ${size()}`);
      see();
      ok("and runs again when it comes back", await until(() => runs("Leaver"), 8000) && size() === was, size());
    });
  });

  await step("react layers in an unfinished draft", async () => {
    const paused = new URLSearchParams(location.search).has("paused");
    const page = layer("Home").page;
    const make = (name: string, y: number, color: string) => {
      const l = { ...newLayer("React", page, null, 900, y), name, code: `export default () => <button style={{ width: "100%", height: "100%", background: "${color}" }} />;` };
      l.style = { ...l.style, width: "160px", height: "100px" };
      return l;
    };
    const kept = make("Saved card", 240, "#2f6bff"), added = make("Drafted card", 380, "#ff3366");
    const add = (d: Document) => ({ ...d, elements: [...d.elements, added] });
    const recode = (d: Document) => ({ ...d, elements: d.elements.map((l) => (l.id === kept.id ? { ...l, code: l.code + "\n" } : l)) });
    const at = (l: Layer) => document.querySelector<HTMLElement>(`[data-layer="${l.id}"]`);
    const frameOf = (l: Layer) => at(l)?.querySelector("iframe");
    const running = (l: Layer) => !!frameOf(l) && !at(l)!.querySelector(".cs-placeholder");
    const live = (l: Layer) => !!frameOf(l) && (frameOf(l)!.dataset.live === "true" || !frameOf(l)!.inert || document.activeElement === frameOf(l));
    const notices = () => [...document.querySelectorAll<HTMLElement>(".cs-notice")].map((n) => n.textContent).join(" ");
    const press = async (label: string) => click([...document.querySelectorAll<HTMLElement>(".cs-notice button")].find((b) => b.textContent === label)!);
    const left = () => until(() => notices().includes("left an unfinished draft"));
    const answered = () => until(() => !notices().includes("unfinished draft"));
    /** Tries every way in, and says whether one of them worked. */
    const enters = async (l: Layer) => {
      await click(at(l)!);
      pointer(at(l)!, "dblclick", center(at(l)!).x, center(at(l)!).y);
      await frame();
      if (live(l)) return true;
      key(board, "Enter");
      await frame();
      api().edit(l.id);
      await frame();
      return live(l);
    };
    const leave = async () => {
      api().edit(null);
      await frame();
    };
    let loads = 0,
      keptLoads = 0;
    const loaded = (e: Event) => {
      if (!(e.target instanceof HTMLIFrameElement)) return;
      loads++;
      if (e.target === frameOf(kept)) keptLoads++;
    };
    document.addEventListener("load", loaded, true);
    // Every component locks where the whole canvas does; beside a merging draft only the drafted ones do.
    disk.merges = false;
    try {
      await disk.edit((d) => ({ ...d, elements: [...d.elements, kept] }), true);
      api().setPage(page);
      await until(() => !!at(kept));
      api().fit();
      if (paused) {
        ok("paused components wait for the reader", await until(() => notices().includes("Run components")) && !frameOf(kept));
        await disk.draft(add);
        await disk.rest();
        ok("both notices show", await left() && notices().includes("Run components"), notices());
        ok("a draft runs no paused component", !frameOf(kept) && !frameOf(added) && !(await enters(added)));
        await press("Keep");
        ok("Keep saves a component that never ran", await answered() && disk.read().elements.some((l) => l.id === added.id) && !frameOf(added) && notices().includes("Run components"));
        await disk.draft((d) => ({ ...d, elements: d.elements.filter((l) => l.kind !== "React") }));
        await disk.rest();
        await left();
        ok("the notice goes with the draft's last component", !at(kept) && !notices().includes("Run components"));
        await press("Discard");
        ok("Discard brings paused components back paused", await answered() && !!at(kept) && !!at(added) && !frameOf(kept) && notices().includes("Run components"));
        await disk.draft(recode);
        await disk.rest();
        await left();
        await press("Run components");
        ok("components can run while the draft waits, and still take no input",
          await until(() => running(kept) && running(added), 15000) && notices().includes("left an unfinished draft") && !(await enters(kept)));
        await press("Discard");
        ok("they run on once it is discarded", await answered() && await until(() => running(kept) && running(added), 15000) && await enters(kept));
        await leave();
        return;
      }
      await until(() => running(kept), 15000);
      ok("a component takes input before a draft", await enters(kept) && document.activeElement === frameOf(kept));
      let before = keptLoads;
      disk.merges = true;
      await disk.draft(add);
      await until(() => running(added), 15000);
      ok("beside a draft a component keeps its input, and a drafted one takes none", await enters(kept) && !(await enters(added)));
      await disk.drop();
      disk.merges = false;
      await enters(kept);
      await disk.draft(add);
      ok("a draft takes the component's input away, running on", await until(() => !live(kept)) && running(kept) && keptLoads === before, `${keptLoads - before} loads`);
      await until(() => running(added), 15000);
      ok("no component takes input during a draft", running(added) && !(await enters(kept)) && !(await enters(added)));
      await disk.rest();
      ok("nor while the draft waits", await left() && !(await enters(kept)) && !(await enters(added)));
      before = loads;
      await press("Keep");
      ok("Keep saves the draft's component and reloads none", await answered() && disk.read().elements.some((l) => l.id === added.id) && running(kept) && running(added) && loads === before, `${loads - before} loads`);
      ok("a kept component takes input", await enters(added));
      await leave();

      await disk.draft(recode);
      await until(() => loads > before && running(kept), 15000);
      await disk.rest();
      await left();
      before = loads;
      await press("Discard");
      ok("Discard puts the saved component back", await answered() && await until(() => loads === before + 1 && running(kept), 15000) && disk.read().elements.some((l) => l.id === kept.id && l.code === kept.code), `${loads - before} loads`);
      ok("and it takes input again", await enters(kept));
      await leave();
      await disk.draft((d) => ({ ...d, elements: d.elements.filter((l) => l.kind !== "React") }));
      await disk.rest();
      await left();
      await press("Discard");
      ok("Discard brings back components the draft removed", await answered() && await until(() => running(kept) && running(added), 15000));
    } finally {
      document.removeEventListener("load", loaded, true);
      await disk.drop();
      disk.merges = true;
      await disk.edit((d) => ({ ...d, elements: d.elements.filter((l) => l.kind !== "React") }), true);
      api().fit();
      await frame();
    }
  });

  await step("visual inspector", async () => {
    api().setPage(layer("Home").page);
    const select = async (...names: string[]) => {
      api().select(names.map(name => layer(name).id));
      await frame();
    };
    const press = async (label: string) => {
      button(label).click();
      await frame();
    };
    const board = document.querySelector(".cs-board")!;
    const setDimension = async (label: string, value: string) => {
      const field = button(label) as HTMLInputElement;
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.blur();
      await frame();
    };
    await select("Title", "Subtitle");
    await press("Center text");
    ok("alignment updates both text layers", ["Title", "Subtitle"].every(n => layer(n).style.textAlign === "center"));
    await press("Uppercase");
    ok("case updates both text layers", ["Title", "Subtitle"].every(n => layer(n).style.textTransform === "uppercase"));
    await select("Row 1", "Row 2");
    const y = layer("Row 1").y;
    const fills = () => ["Row 1", "Row 2"].map(n => layer(n).effects.filter(e => e.kind === "Fill").length);
    const previous = fills();
    await press("Add fill");
    ok("adds a fill to both layers", fills().every((n, i) => n === previous[i] + 1));
    await press("Remove fill");
    ok("removing the shared fill preserves the originals", fills().every((n, i) => n === previous[i]));
    await press("Flip vertical");
    ok("a flip mirrors the selection as one", layer("Row 2").y === y && layer("Row 1").style.scale === "1 -1");
    key(board, "z", { metaKey: true });
    await frame();
    ok("one undo restores the selection", layer("Row 1").y === y && !layer("Row 1").style.scale);
    await select("Home");
    await press("Rotate 90° right");
    await select("Row 1", "Row 2");
    const a = center(elOf("Row 1")), b = center(elOf("Row 2"));
    const at = (name: string, expected: At) => {
      const actual = center(elOf(name));
      return Math.hypot(expected.x - actual.x, expected.y - actual.y) < 1;
    };
    await press("Flip horizontal");
    ok("flipping across the board respects a rotated parent", at("Row 1", b) && at("Row 2", a));
    await press("Flip horizontal");
    ok("a second flip restores both positions", at("Row 1", a) && at("Row 2", b));
    await select("Home");
    await setDimension("Rotation", "0");
    await select("Row 1", "Note");
    await press("Lock aspect ratio");
    const ratios = [layer("Row 1").lockedRatio!, layer("Note").lockedRatio!];
    await setDimension("Width", "180");
    ok("each selected layer keeps its own proportion", ratios[0] !== ratios[1] && ["Row 1", "Note"].every((name, i) => {
      const { width, height } = layer(name).style;
      return width === "180px" && Math.abs(180 / parseFloat(height) - ratios[i]) < 0.0001;
    }));
    key(board, "z", { metaKey: true });
    await frame();
    await press("Unlock aspect ratio");
    await select("Note");
    key(board, "H", { shiftKey: true, code: "KeyH" });
    await frame();
    ok("Shift H mirrors a free layer", getComputedStyle(elOf("Note")).scale === "-1 1");
    await press("Lock aspect ratio");
    const ratio = () => parseFloat(layer("Note").style.width) / parseFloat(layer("Note").style.height);
    const before = ratio();
    await setDimension("W", "270");
    ok("width updates height proportionally", layer("Note").style.width === "270px" && Math.abs(ratio() - before) < 0.0001, JSON.stringify([layer("Note").style.width, layer("Note").style.height]));
    const se = document.querySelector('.cs-handle[data-resize-handle="se"]')!;
    await drag(se, center(se), 40, 0);
    ok("handle preserves proportions", layer("Note").style.width !== "270px" && Math.abs(ratio() - before) < 0.0001);
    const { x, y: top } = center(se);
    pointer(se, "pointerdown", x, top);
    pointer(se, "pointermove", x + 36, top, { ctrlKey: true });
    pointer(se, "pointerup", x + 36, top, { ctrlKey: true });
    await frame();
    ok("Control temporarily releases the lock", Math.abs(ratio() - before) > 0.01 && layer("Note").lockedRatio === ratio());
    const savedRatio = ratio();
    await press("Hide selection");
    ok("hidden layer stays selectable from the inspector", getComputedStyle(elOf("Note")).visibility === "hidden");
    await drag(board, center(elOf("Note")), 20, 20);
    ok("a lasso skips hidden layers", !api().view().selected.includes(layer("Note").id));
    await click(row("Note"));
    await press("Show selection");
    await flushCanvasDocument(file);
    await reopen();
    await frame();
    ok("flip and ratio survive reopen", layer("Note").style.scale === "-1 1" && layer("Note").lockedRatio === savedRatio);
  });

  // A page's own key events may not write the clipboard, so `execCommand` is stood in for by WebKit's
  // rule, the stricter one: no copy or cut event unless the page answers `beforecopy` or `beforecut`.
  // The browser's own part still wants real key presses.
  await step("clipboard", async () => {
    const LAYERS = "application/x-carbon-canvas-layers";
    api().setPage(layer("Wordmark").page);
    await frame();
    const board = document.querySelector<HTMLElement>(".cs-board")!;
    let held = new DataTransfer();
    const holds = () => held.getData(LAYERS);
    const native = document.execCommand;
    document.execCommand = (command: string) => {
      if (document.body.dispatchEvent(new Event("before" + command, { bubbles: true, cancelable: true }))) return false;
      const data = new DataTransfer();
      if (!document.body.dispatchEvent(new ClipboardEvent(command, { clipboardData: data, bubbles: true, cancelable: true }))) held = data;
      // WebKit answers false even when the event came.
      return false;
    };
    /** Presses ⌘ and a letter, and answers whether the editor took the key from the browser. */
    const press = async (k: string, code = "Key" + k.toUpperCase()) => {
      const free = document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: k, code, metaKey: true, bubbles: true, cancelable: true }));
      await frame();
      return !free;
    };
    const pick = async (...ids: string[]) => {
      api().select(ids);
      board.focus();
      await frame();
    };
    const paste = async () => {
      const was = doc().elements.length;
      document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: held, bubbles: true, cancelable: true }));
      return until(() => doc().elements.length > was && !!api().view().selected.length, 2000);
    };
    const undo = async () => {
      api().undo();
      await frame();
    };
    const has = (id: string) => doc().elements.some((l) => l.id === id);
    const notice = () => [...document.querySelectorAll(".cs-notice")].map((n) => n.textContent).join(" | ");
    try {
      const was = doc().elements.length;
      const id = layer("Wordmark").id;
      const family = doc().elements.filter((l) => l.id === id || l.parent === id).length;
      await pick(id);
      const took = await press("c");
      ok("⌘C puts the selection on the clipboard as layers, once", took && holds().includes('"carbon":"layers"') && holds().includes("Wordmark"));
      ok("paste adds the layer with its children, selected", await paste() && doc().elements.length === was + family && api().view().selected[0] !== id,
        `${was} → ${doc().elements.length}`);
      await undo();
      ok("one undo takes a paste back", doc().elements.length === was);
      await pick(id);
      held = new DataTransfer();
      await press("x");
      ok("⌘X takes the selection off the board and onto the clipboard", !has(id) && holds().includes("Wordmark"));
      await undo();

      await pick(id);
      held = new DataTransfer();
      await press("q", "KeyX");
      ok("a Q where QWERTY has X cuts nothing", has(id) && !holds());
      await press("c", "KeyI");
      ok("a C anywhere on the keyboard copies", holds().includes("Wordmark"));

      held = new DataTransfer();
      const blob = layer("Blob").id;
      await pick(blob);
      api().edit(blob);
      await frame();
      board.focus();
      await press("x");
      ok("⌘X while editing points leaves the vector", has(blob) && !holds());
      api().edit(null);
      await pick(id);
      api().setTool("Ask");
      await frame();
      board.focus();
      await press("x");
      ok("⌘X under Ask leaves the layer", has(id) && !holds());
      api().setTool("select");

      await pick(id);
      const field = document.querySelector<HTMLInputElement>(".cs-inspector input")!;
      field.focus();
      await press("c");
      ok("⌘C in a text field leaves layers off the clipboard", !holds());

      await pick(id);
      await press("c");
      document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: held, bubbles: true, cancelable: true }));
      const elsewhere = layer("Note").id;
      api().select([elsewhere]);
      await until(() => doc().elements.length > was, 2000);
      await frame();
      ok("a paste landing after the reader picked another layer leaves that one picked", doc().elements.length === was + family && api().view().selected.join() === elsewhere);
      await undo();

      const clip = JSON.parse(holds());
      const [root] = clip.elements;
      const deep = new DataTransfer();
      deep.setData(LAYERS, JSON.stringify({ ...clip, elements: Array.from({ length: 102 }, (_, i) => ({ ...root, id: "deep" + i, parent: i ? "deep" + (i - 1) : null })) }));
      document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: deep, bubbles: true, cancelable: true }));
      await until(() => notice().includes("100 deep"), 2000);
      ok("layers nested too deep are refused with a notice", doc().elements.length === was && notice().includes("100 deep"), notice());

      // A grid child sized by its cell, taken out of the grid.
      api().write((d) => ({ ...d, elements: d.elements.map((l) => l.name === "Icon variants"
        ? { ...l, style: { ...l.style, width: "480px", display: "grid", gridTemplateColumns: "1fr 1fr 1fr" } }
        : l.name === "Standard" ? { ...l, style: { ...l.style, width: "100%" } } : l) }));
      await frame();
      const width = (elOf("Standard") as HTMLElement).offsetWidth;
      await pick(layer("Standard").id);
      await press("c");
      await pick();
      await paste();
      const loose = doc().elements.find((l) => l.id === api().view().selected[0]);
      ok("a layer that filled its grid keeps its size on the page", width > 0 && loose?.parent === null && loose.style.width === width + "px", `${width} → ${loose?.style.width}`);
      await undo();
      await undo();

      const react = { ...newLayer("React", layer("Wordmark").page, null, 900, 240), name: "Component" };
      api().write((d) => ({ ...d, elements: [...d.elements, react] }));
      await until(() => !!elOf("Component")?.querySelector("iframe"), 8000);
      const altDrag = async (name: string) => {
        const el = elOf(name), at = center(el);
        pointer(el, "pointerdown", at.x, at.y, { altKey: true });
        await frame();
        for (let i = 1; i <= 10; i++) pointer(el, "pointermove", at.x + 8 * i, at.y + 6 * i, { altKey: true });
        await frame();
        const still = board.querySelector<HTMLElement>("[aria-hidden=true][inert]");
        const seen = still && { frames: still.querySelectorAll("iframe").length, text: still.textContent, width: still.offsetWidth };
        pointer(el, "pointerup", at.x + 80, at.y + 60, { altKey: true });
        await frame();
        return seen;
      };
      const still = await altDrag("Component");
      ok("the still copy of a component names it and runs nothing", !!elOf("Component").querySelector("iframe") && still?.frames === 0 && still.text === "React · Component" && still.width === 320, JSON.stringify(still));
      await undo();
      await undo();

      const wordmark = layer("Wordmark");
      const seen = await altDrag("Wordmark");
      // The poster page has a Wordmark of its own.
      const copies = doc().elements.filter((l) => l.name === "Wordmark" && l.page === wordmark.page);
      ok("⌥-drag leaves the original and moves a copy", !!seen && copies.length === 2 && layer("Wordmark").x === wordmark.x && copies.some((l) => l.x !== wordmark.x),
        copies.map((l) => l.x).join(", "));
      await undo();
      ok("one undo takes the ⌥-drag back", doc().elements.length === was);

      await pick(layer("Note").id);
      await press("c");
      const kept = holds();
      await flushCanvasDocument(file);
      disk.merges = false;
      await disk.draft(moved("Note", 1));
      await until(() => !!document.querySelector("[data-testid=canvas-agent-notice]"));
      await disk.rest();
      await until(() => notice().includes("unfinished draft"));
      await pick(id);
      await press("x");
      ok("⌘X over a waiting draft keeps the clipboard and says why", has(id) && holds() === kept && notice().includes("before cutting layers"), notice());
      const locked = doc().elements.length;
      document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: held, bubbles: true, cancelable: true }));
      await until(() => notice().includes("before editing layers"), 2000);
      await altDrag("Wordmark");
      ok("a waiting draft takes no paste or ⌥-drag", doc().elements.length === locked && notice().includes("before editing layers"), notice());
      await disk.drop();
      disk.merges = true;
      await frame();
    } finally {
      document.execCommand = native;
    }
  });

  // Three points of each layer, read off the board, say where it is drawn, how it is turned and
  // whether it is mirrored, whichever of its frame, its style or its path carries that.
  await step("turned clipboard", async () => {
    const was = doc().elements.length, page = layer("Home").page;
    api().setPage(page);
    const make = (kind: Layer["kind"], name: string, parent: Layer | null, x: number, y: number, style: Record<string, string> = {}, more: Partial<Layer> = {}) => {
      const l = { ...newLayer(kind, page, parent?.id ?? null, x, y), name, ...more };
      l.style = { ...l.style, ...style };
      return l;
    };
    const outer = make("Frame", "Turned", null, 1200, 100, { width: "420px", height: "360px", rotate: "30deg", overflow: "visible" });
    const border = newEffect("Border");
    border.fields = { ...border.fields, width: "6px", sides: "Left" };
    outer.effects.push(border);
    const nested = make("Frame", "Mirrored", outer, 120, 90, { width: "240.5px", height: "200px", rotate: "20deg", scale: "-1 1", overflow: "visible" });
    const row = make("Frame", "Turned row", outer, 10, 300, { width: "fit-content", height: "fit-content", display: "flex", flexDirection: "row", gap: "7px", scale: "1 -1" });
    const other = make("Frame", "Other", null, 1250, 150, { width: "380px", height: "340px", rotate: "-50deg", scale: "1 -1", overflow: "visible" });
    const hook = { d: "M0 0 L60 0 L60 20 L20 20 L20 50 L0 50 Z", width: 60, height: 50, fillRule: "nonzero" as const };
    const parts = [
      make("Rectangle", "Plain", outer, 20, 20),
      make("Rectangle", "Tilted", nested, 15, 25, { width: "90px", height: "33px", rotate: "10deg" }),
      make("Rectangle", "Flipped", nested, 130, 20, { width: "70px", height: "40px", rotate: "40deg", scale: "1 -1" }),
      make("Vector", "Hook", nested, 30, 100, { width: "60px", height: "50px", rotate: "15deg" }, { path: hook }),
      make("Rectangle", "Half", nested, 120, 120, { width: "50%", height: "30px" }),
      make("Text", "Hugging", outer, 200, 20, { width: "max-content", fontSize: "13px" }, { text: "Hugs its words" }),
      make("Rectangle", "In a row", row, 0, 0, { width: "50px", height: "30px" }),
      make("Text", "Second in a row", row, 0, 0, { width: "max-content", fontSize: "13px" }, { text: "Beside it" }),
    ];
    api().write((d) => ({ ...d, elements: [...d.elements, outer, nested, row, other, ...parts] }));
    await frame();
    // Off a round zoom, where a place read off the screen would be a little wrong.
    const view = { x: -1030 * 0.83, y: 20, zoom: 0.83 };
    api().viewport.setViewport(view);
    await frame();

    const board = document.querySelector<HTMLElement>(".cs-board")!;
    const at = (id: string) => board.querySelector<HTMLElement>(`[data-layer="${id}"]`)!;
    const drawnBox = (el: HTMLElement, w: number, h: number) => {
      const c = center(el), world = document.querySelector(".cs-world")!.getBoundingClientRect(), z = zoom();
      return new DOMMatrix().translate((c.x - world.left) / z, (c.y - world.top) / z).multiply(layerOrientation(el)).translate(-w / 2, -h / 2);
    };
    // Compose the document's coordinates independently of copy and paste. CSS resolves sizes and borders.
    const savedBox = (id: string): DOMMatrix => {
      const l = byId(doc()).get(id)!, el = at(id), css = getComputedStyle(el);
      const w = parseFloat(css.width), h = parseFloat(css.height);
      // A child in auto layout has no stored position. Copy must preserve its centre on the board.
      if (inFlow(doc(), l)) return drawnBox(el, w, h);
      let parent = new DOMMatrix();
      if (l.parent) {
        const border = getComputedStyle(at(l.parent));
        parent = savedBox(l.parent).translate(parseFloat(border.borderLeftWidth), parseFloat(border.borderTopWidth));
      }
      const [x, y] = (l.style.scale ?? "1 1").split(" ").map(Number);
      return parent.translate(l.x + w / 2, l.y + h / 2).rotate(parseFloat(l.style.rotate) || 0).scale(x, y).translate(-w / 2, -h / 2);
    };
    const savedCenter = (id: string) => {
      const css = getComputedStyle(at(id));
      return savedBox(id).transformPoint({ x: parseFloat(css.width) / 2, y: parseFloat(css.height) / 2 });
    };
    const marks = (id: string) => {
      const el = at(id), css = getComputedStyle(el), w = parseFloat(css.width), h = parseFloat(css.height);
      const path = el.querySelector<SVGPathElement>(":scope > svg path");
      // WebKit's getScreenCTM can omit the HTML ancestors' transforms. Read the path in its SVG viewport.
      const points = path
        ? [0, 60, 125].map((n) => path.getPointAtLength(n).matrixTransform(path.getCTM()!))
        : [new DOMPoint(0, 0), new DOMPoint(w, 0), new DOMPoint(0, h)];
      const project = (matrix: DOMMatrix) => points.map((p) => matrix.transformPoint(p));
      return { saved: project(savedBox(id)), drawn: project(drawnBox(el, w, h)) };
    };
    type Marks = ReturnType<typeof marks>;
    const gap = (a: At, b: At) => Math.hypot(a.x - b.x, a.y - b.y);
    const off = (a: At[], b: At[]) => Math.max(...a.map((p, i) => gap(p, b[i])));
    const clip = async (ids: string[], cut = false) => {
      api().select(ids);
      board.focus();
      await frame();
      const data = new DataTransfer();
      document.body.dispatchEvent(new ClipboardEvent(cut ? "cut" : "copy", { clipboardData: data, bubbles: true, cancelable: true }));
      await frame();
      return data;
    };
    const paste = async (clipboardData: DataTransfer, into: string[] = []) => {
      const before = doc().elements.length;
      api().select(into);
      board.focus();
      await frame();
      document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
      await until(() => doc().elements.length > before && api().view().selected.join() !== into.join(), 2000);
      await frame();
      return [...api().view().selected];
    };
    const undo = async () => {
      api().undo();
      await frame();
    };
    const full = doc().elements.length;
    // WebKit rounds fractional boxes to device pixels before turning them.
    const webkit = /AppleWebKit/.test(navigator.userAgent) && !/ Chrome\//.test(navigator.userAgent);
    const drawnLimit = webkit ? Math.max(0.05, 0.75 / devicePixelRatio) : 0.05;
    const checkPosition = (name: string, saved: number, drawn: number, limit: number) =>
      ok(name, saved < 0.01 && drawn < limit, `saved off by ${saved.toFixed(4)}px, drawn by ${drawn.toFixed(3)}px`);
    const same = (name: string, before: Marks[], ids: string[], parent: string | null) => {
      if (ids.length !== before.length || ids.some((id) => byId(doc()).get(id)?.parent !== parent)) {
        return ok(name, false, "wrong layer count or parent");
      }
      const after = ids.map(marks);
      const worst = (key: keyof Marks) => Math.max(...before.map((m, i) => off(m[key], after[i][key])));
      checkPosition(name, worst("saved"), worst("drawn"), drawnLimit);
    };

    for (const part of [...parts, nested]) {
      const before = [marks(part.id)];
      const copied = await clip([part.id]);
      same(`${part.name} copied out of a turned frame stays put on the page`, before, await paste(copied), null);
      await undo();
      same(`${part.name} pasted into another turned frame stays put`, before, await paste(copied, [other.id]), other.id);
      await undo();
    }
    const half = parts.find((l) => l.name === "Half")!;
    const start = [marks(half.id)];
    let copy = [half.id];
    const destinations = [[other.id], [], [other.id], [], [other.id], []];
    for (const into of destinations) copy = await paste(await clip(copy), into);
    same("a half-width layer stays put through six successive copies", start, copy, null);
    for (const _ of destinations) await undo();

    // In the document's order, which is the order a clip keeps.
    const loose = [nested, ...parts.filter((l) => l.parent === outer.id)], ids = loose.map((l) => l.id);
    const before = ids.map(marks);
    same("several layers copied at once stay put", before, await paste(await clip(ids)), null);
    await undo();
    const cut = await clip(ids, true);
    ok("a cut takes the layers out of the turned frame", ids.every((id) => !at(id)));
    same("cut layers land where they were", before, await paste(cut), null);
    await undo();
    ok("undoing the paste and the cut puts the layers back", (await undo(), doc().elements.length === full && off(before[0].drawn, marks(ids[0]).drawn) < 0.001));
    const plain = parts[0].id, tilted = parts[1].id;
    same("a paste beside the copied layer lands on it", [marks(tilted)], await paste(await clip([tilted]), [tilted]), nested.id);
    const twin = doc().elements.find((l) => l.id === api().view().selected[0])!;
    ok("and keeps its own angle and coordinates", twin.style.rotate === "10deg" && twin.x === 15 && twin.y === 25, `${twin.style.rotate} at ${twin.x}, ${twin.y}`);
    await undo();
    const note = layer("Note").id, noteAt = [marks(note)];
    api().write((d) => ({ ...d, elements: d.elements.map((l) => (l.id === note ? { ...l, x: 1400, y: 250 } : l)) }));
    await frame();
    noteAt[0] = marks(note);
    same("a straight layer pasted into a turned frame stays straight", noteAt, await paste(await clip([note]), [outer.id]), outer.id);
    await undo();
    await undo();
    ok("the turned frame's own layers are untouched", off(before[1].drawn, marks(plain).drawn) < 0.001);
    // Borders in every unit the inspector takes, on a straight frame and a turned one.
    for (const width of ["1px", "1.5px", "thick", "0.5em", "0.25rem", "3pt"]) for (const rotate of ["0deg", "30deg"]) {
      const framed = make("Frame", "Framed", null, 1300, 150, { width: "300px", height: "200px", rotate, fontSize: "20px", overflow: "visible" });
      const edge = newEffect("Border");
      edge.fields = { ...edge.fields, width };
      framed.effects.push(edge);
      const held = make("Rectangle", "Held", framed, 30, 40, { width: "80px", height: "50px" });
      const over = make("Rectangle", "Over", null, 1400, 200, { width: "80px", height: "50px" });
      const away = make("Rectangle", "Away", null, 9000, 9000, { width: "80px", height: "50px" });
      api().write((d) => ({ ...d, elements: [...d.elements, framed, held, over, away] }));
      await frame();
      const name = `${rotate === "0deg" ? "straight" : "turned"} frame with a ${width} border`;
      same(`a layer copied out of a ${name} stays put`, [marks(held.id)], await paste(await clip([held.id])), null);
      await undo();
      same(`a layer pasted into a ${name} stays put`, [marks(over.id)], await paste(await clip([over.id]), [framed.id]), framed.id);
      await undo();
      const [id] = await paste(await clip([away.id]), [framed.id]);
      const saved = gap(savedCenter(framed.id), savedCenter(id));
      const drawn = gap(center(at(framed.id)), center(at(id))) / zoom();
      checkPosition(`a paste from far away lands in the middle of a ${name}`, saved, drawn, 0.05);
      await undo();
      await undo();
    }
    await undo();
    ok("undo leaves the canvas as it was", doc().elements.length === was);
  });

  // Where Chrome draws a layer comes off marks put in its corners, never off the editor's own sums.
  await step("layers list keeps place", async () => {
    const page = layer("Home").page, was = doc();
    api().setPage(page);
    // A seeded run, so a failure comes back; `?cases=N&seed=N` runs more of them.
    const ask = new URLSearchParams(location.search);
    let seed = Number(ask.get("seed")) || 211;
    const random = () => ((seed = (seed * 48271) % 2147483647), seed / 2147483647);
    const one = <T,>(from: readonly T[]) => from[Math.floor(random() * from.length)];
    const between = (from: number, to: number) => Math.round(from + random() * (to - from));
    const make = (kind: Layer["kind"], name: string, parent: Layer | null, x: number, y: number, style: Record<string, string> = {}, more: Partial<Layer> = {}) => {
      const l = { ...newLayer(kind, page, parent?.id ?? null, x, y), name, ...more };
      l.style = { ...l.style, ...style };
      return l;
    };
    const bordered = (l: Layer, width: string, sides = "All", more = {}) => {
      const border = newEffect("Border");
      l.effects = [...l.effects, { ...border, fields: { ...border.fields, width, sides, ...more } }];
      return l;
    };
    const put = async (layers: Layer[]) => {
      api().select([]);
      api().write((d) => ({ ...d, elements: [...was.elements, ...layers] }));
      await frame();
      api().viewport.setViewport({ x: 100, y: -1080 * 0.83, zoom: 0.83 });
      await frame();
    };
    const corners = (id: string) => {
      const el = document.querySelector<HTMLElement>(`.cs-board [data-layer="${id}"]`)!, css = getComputedStyle(el);
      const world = document.querySelector(".cs-world")!.getBoundingClientRect(), z = zoom();
      const path = el.querySelector<SVGPathElement>(":scope > svg path"), m = path?.getScreenCTM();
      // A vector's flip is in its path, which its box does not show.
      const seen = path && m ? [0, 60, 125].map((n) => path.getPointAtLength(n).matrixTransform(m)) : [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => {
        const mark = document.createElement("i");
        const edge = (far: number, near: string, away: string) => (far ? `calc(100% + ${away})` : `-${near}`);
        Object.assign(mark.style, { position: "absolute", width: "0", height: "0", left: edge(x, css.borderLeftWidth, css.borderRightWidth), top: edge(y, css.borderTopWidth, css.borderBottomWidth) });
        el.append(mark);
        const at = mark.getBoundingClientRect();
        mark.remove();
        return at;
      });
      return seen.map((p) => ({ x: (p.x - world.left) / z, y: (p.y - world.top) / z }));
    };
    // WebKit places boxes on whole pixels inside a turned frame, so a layer there shows up to 0.7px off.
    const limit = / Chrome\//.test(navigator.userAgent) ? 0.05 : 1;
    type Corners = ReturnType<typeof corners>;
    const off = (a: Corners, b: Corners) => Math.max(...a.map((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y)));
    /** The angle of the top edge and which way round the corners go, which is all auto layout leaves a layer. */
    const heading = ([a, b, c]: Corners) => {
      const across = { x: b.x - a.x, y: b.y - a.y }, down = { x: c.x - a.x, y: c.y - a.y };
      return { angle: (Math.atan2(across.y, across.x) * 180) / Math.PI, side: Math.sign(across.x * down.y - across.y * down.x) };
    };
    const find = (id: string) => doc().elements.find((l) => l.id === id)!;
    const flows = (id: string | null) => !!id && /flex|grid/.test(find(id).style.display);
    /** Drops a row in as the first child of `into`, or last on the page, through the list's own move. */
    const move = async (id: string, into: string | null) => {
      const rows = rowsOf(doc(), page), at = rows.findIndex((r) => r.key === into);
      const from = rows.findIndex((r) => r.key === id);
      let end = from + 1;
      while (rows[end]?.depth > rows[from].depth) end++;
      const rest = [...rows.slice(0, from), ...rows.slice(end)];
      const before = into ? rest[rest.findIndex((r) => r.key === into) + 1]?.key ?? null : null;
      const done = api().tree.move(id, before, into ? rows[at].depth + 1 : 0);
      await frame();
      await frame();
      return done && find(id).parent === into;
    };

    // @ts-expect-error Plain JS with no declarations: what the server runs for `carbon canvas`.
    const agent = await import("@/components/canvases/agentCommands.js");
    let measuredMoves = 0;
    /** Makes the same moves with `layer parent`, as the server does: off the file, and on a headless board where that is not enough. */
    const command = async (...moves: [id: string, into: string | null][]) => {
      const raw = canvasContent(doc()), { boardSize, boardFont } = canvasBoardMetrics(document.querySelector(".cs-board"));
      const edits = moves.map(([id, parent]) => ({ command: { group: "layer", args: { op: "parent", id, parent } } }));
      const args = [raw, JSON.stringify(edits.length === 1 ? edits[0].command : { group: "batch", args: { edits } }), edits.length === 1 ? "" : JSON.stringify(edits.map(() => ""))];
      let reply = JSON.parse(agent.run(...args));
      if (reply.measure) {
        measuredMoves++;
        const kept = new Set<Element>([...document.head.children, ...document.body.children]);
        reply = JSON.parse(await agent.render(...args, boardSize, undefined, boardFont));
        for (const el of [...document.head.children, ...document.body.children]) if (!kept.has(el)) el.remove();
      }
      if (!reply.content) throw Error(reply.failed?.message ?? "no edit");
      api().write((d) => ({ ...d, elements: (JSON.parse(reply.content) as Document).elements }));
      await frame();
      await frame();
      return find(moves.at(-1)![0]).parent === moves.at(-1)![1];
    };

    const hook = { d: "M0 0 L60 0 L60 20 L20 20 L20 50 L0 50 Z", width: 60, height: 50, fillRule: "nonzero" as const };
    const outer = bordered(make("Frame", "Turned", null, 120, 1200, { width: "420px", height: "360px", rotate: "30deg", overflow: "hidden" }), "6px", "Left");
    const nested = make("Frame", "Mirrored", outer, 120, 90, { width: "240.5px", height: "200px", rotate: "20deg", scale: "-1 1", overflow: "hidden" });
    const flat = make("Frame", "Flat", null, 620, 1520, { width: "200px", height: "160px", overflow: "hidden" });
    const line = make("Frame", "Line", null, 20, 1660, { width: "fit-content", height: "fit-content", display: "flex", flexDirection: "row", gap: "10px", padding: "12px" });
    const parts = [
      make("Rectangle", "Tilted", nested, 15, 25, { width: "90px", height: "33px", rotate: "10deg" }),
      make("Vector", "Hook", nested, 30, 100, { width: "60px", height: "50px", rotate: "15deg" }, { path: hook }),
      make("Rectangle", "Half", nested, 120, 120, { width: "50%", height: "30px" }),
      make("Rectangle", "First", line, 0, 0, { width: "60px", height: "40px" }),
      make("Rectangle", "Second", line, 0, 0, { width: "50px", height: "30px" }),
      make("Text", "Short", flat, 20, 20, { width: "fit-content" }, { text: "Fits on one line" }),
      make("Text", "Wrapped", nested, 10, 10, { width: "fit-content", rotate: "5deg" }, { text: "Long enough to wrap to more than one line in the frame that holds it" }),
      make("Text", "Loose", null, 620, 1740, { width: "max-content" }, { text: "As wide as its words" }),
    ];
    const beside = make("Frame", "Beside", line, 0, 0, { width: "150px", height: "100px", overflow: "hidden" });
    await put([outer, nested, flat, line, ...parts, beside]);
    const start = doc();
    const [tilted, hooked, half, first, second, short, wrapped, loose] = parts;
    for (const [what, l, into] of [
      ["out of a mirrored frame in a turned one", tilted, null],
      ["out of a mirrored frame into the turned one round it", tilted, outer],
      ["a vector, out of a mirrored frame", hooked, flat],
      ["a width in %, out of a mirrored frame", half, null],
      ["a frame with layers in it, out of a turned one", nested, null],
      ["into a mirrored frame", flat, nested],
      ["a text that hugs one line, onto the page", short, null],
      ["a text that hugs and wraps, onto the page", wrapped, null],
      ["a text that hugs and wraps, into another frame", wrapped, flat],
      ["a text as wide as its words, into a turned frame", loose, nested],
      ["an auto layout that hugs, into a turned frame", line, nested],
      ["out of auto layout onto the page", second, null],
      ["out of auto layout into a turned frame", second, nested],
      ["out of auto layout into a frame it was holding up", first, beside],
    ] as const) {
      const before = corners(l.id);
      const done = await move(l.id, into?.id ?? null), by = off(before, corners(l.id));
      ok(`a row moved ${what} leaves the layer in place`, done && by < limit, `off by ${by.toFixed(3)}px, ${find(l.id).style.width} wide`);
      api().undo();
      await frame();
      ok("and one undo takes it back", doc() === start || JSON.stringify(doc()) === JSON.stringify(start));
      const asked = await command([l.id, into?.id ?? null]), far = off(before, corners(l.id));
      ok(`and so does \`layer parent\`, ${what}`, asked && far < limit, `off by ${far.toFixed(3)}px, ${find(l.id).style.width} wide`);
      api().undo();
      await frame();
    }
    await move(tilted.id, line.id);
    const order = doc().elements.filter((l) => l.parent === line.id).map((l) => l.name).join();
    const [a, b] = [corners(tilted.id), corners(first.id)];
    ok("a row moved into auto layout takes its place in the line", order === "Tilted,First,Second,Beside" && Math.max(...a.map((p) => p.x)) < Math.min(...b.map((p) => p.x)) + 15, order);
    api().undo();
    await frame();

    // Layers off screen have no element to measure. Their places are read before the view leaves.
    const near = { x: 100, y: -1080 * 0.83, zoom: 0.83 }, away = { x: 100, y: 40_000, zoom: 0.83 };
    const look = async (view: typeof near) => {
      api().select([]);
      api().viewport.setViewport(view);
      await frame();
      await frame();
    };
    const undrawn = (id: string) => !document.querySelector(`.cs-board [data-layer="${id}"]`);
    const unseen = make("Frame", "Unseen", null, 300, 1900, { width: "560px", height: "160px", display: "flex", gap: "20px", padding: "20px", rotate: "20deg" });
    const spacer = make("Rectangle", "Spacer", unseen, 0, 0, { width: "310px", height: "30px" });
    const target = make("Frame", "Target", unseen, 0, 0, { width: "50%", height: "90px", rotate: "35deg", overflow: "hidden" });
    const tilt = make("Frame", "Tilt", null, 640, 1300, { width: "200px", height: "160px", rotate: "25deg", scale: "-1 1" });
    const words = make("Text", "Words", flat, 30, 30, { width: "fit-content" }, { text: "Never drawn before it moves" });
    const share = make("Rectangle", "Share", tilt, 60, 60, { width: "50%", height: "25%" });
    const hug = { id: "hugging-width", kind: "Radius", name: "Hug", value: "fit-content" } as unknown as Document["tokens"][number];
    const solid = make("Rectangle", "Solid", null, 900, 1260, { width: "70px", height: "40px", rotate: "15deg" });
    const named = make("Text", "Named", flat, 20, 60, { width: "@hugging-width" }, { text: "A width named by a token" });
    api().write((d) => ({ ...d, tokens: [...d.tokens, hug], elements: [...d.elements, unseen, spacer, target, tilt, solid, named] }));
    await look(near);
    ok("a hugging text whose width is a token hugs", corners(named.id)[1].x - corners(named.id)[0].x > 100);
    for (const [what, l, into, hidden] of [
      ["a layer into a turned frame in an auto layout, off screen", solid, target, true],
      ["a layer out of an auto layout, off screen", spacer, tilt, true],
      ["a text whose width is a token for hugging, onto the page", named, null, false],
    ] as const) {
      const before = corners(l.id);
      if (hidden) await look(away);
      const gone = !hidden || (await until(() => undrawn(l.id) && (!into || undrawn(into.id))));
      const done = await move(l.id, into?.id ?? null);
      await look(near);
      const by = off(before, corners(l.id));
      ok(`a row moved, ${what}, leaves the layer in place`, gone && done && by < limit, `off by ${by.toFixed(3)}px, ${find(l.id).style.width} wide`);
      api().undo();
      await frame();
    }

    // Only a frame holds layers: a file that says otherwise won't open again.
    await openAll();
    const opens = () => {
      try {
        readDocument(JSON.stringify(doc()));
        return true;
      } catch {
        return false;
      }
    };
    const indent = (name: string) => parseFloat(getComputedStyle(row(name)).paddingLeft);
    const byRow = async (name: string, ...keys: string[]) => {
      const r = row(name) as HTMLElement;
      r.scrollIntoView({ block: "center" });
      await frame();
      (row(name) as HTMLElement).focus();
      for (const k of keys) {
        key(row(name), k);
        await frame();
      }
    };
    // Added out of sight, so the board has never measured them. Where they were is read once the move is undone.
    await look(away);
    await until(() => undrawn(flat.id) && undrawn(tilt.id));
    for (const l of [words, share]) {
      api().write((d) => ({ ...d, elements: [...d.elements, l] }));
      await openAll();
      const never = undrawn(l.id);
      await byRow(l.name, " ", "ArrowLeft", " ");
      const { parent, style } = find(l.id);
      api().undo();
      await look(near);
      const before = corners(l.id);
      api().redo();
      await frame();
      const by = off(before, corners(l.id));
      ok(`${l.name}, never drawn and moved out with the keys alone, keeps its size and place`, never && parent === null && by < limit, `off by ${by.toFixed(3)}px, ${l.style.width} wide, now ${style.width}`);
      api().undo();
      await look(away);
      await until(() => undrawn(flat.id) && undrawn(tilt.id));
    }
    // The last two rows, so → aims the frame into the rectangle over it.
    const lone = make("Rectangle", "Lone", null, 900, 1700);
    api().write((d) => ({ ...d, elements: [...d.elements, lone, make("Frame", "Carried", null, 900, 1900)] }));
    await frame();
    await byRow("Carried", " ", "ArrowRight");
    const aside = indent("Carried") === indent("Lone");
    const said = [...document.querySelectorAll("[data-ui-sdk-announcer]")].some((el) => el.textContent!.includes("in Lone"));
    await byRow("Carried", " ");
    ok("→ does not take a row into a rectangle, or say that it did", aside && !said && layer("Carried").parent === null && opens());
    const letGo = await hold(row("Carried"), center(row("Carried")), 60, 3);
    const shownIn = indent("Carried") === indent("Lone");
    await letGo();
    ok("a pointer drag shows no place inside a rectangle, and drops none", shownIn && layer("Carried").parent === null && opens());
    api().write(() => start);
    await frame();
    await look(near);

    // The pointer's own way there: Second dragged by its row to the end of the list, then out to the page.
    await openAll();
    const held = row("Second"), last = [...document.querySelectorAll(".cs-row")].at(-1)!;
    held.scrollIntoView({ block: "center" });
    await frame();
    const placed = corners(second.id), grip = center(held);
    await drag(held, grip, -60, center(last).y - grip.y + 14);
    ok("a row dragged out of auto layout with the pointer leaves the layer in place", find(second.id).parent === null && off(placed, corners(second.id)) < limit,
      `off by ${off(placed, corners(second.id)).toFixed(3)}px`);
    api().undo();
    await frame();
    ok("and one undo takes the drag back", JSON.stringify(doc()) === JSON.stringify(start));

    /** `corners` after a move, which may put a layer on the page above the view, where the board draws none. */
    const landed = async (id: string) => {
      if (await until(() => !undrawn(id), 300)) return corners(id);
      let top = find(id);
      while (top.parent) top = find(top.parent);
      await look({ x: 600 - top.x * 0.83, y: 400 - top.y * 0.83, zoom: 0.83 });
      await until(() => !undrawn(id));
      const found = corners(id);
      await look(near);
      return found;
    };
    const collapsed = (l: Layer, c: Corners) => !l.path && Math.min(off([c[0]], [c[1]]), off([c[0]], [c[2]])) < 1;
    const cases = Number(ask.get("cases")) || 60, bad: string[] = [];
    let worst = 0, inLines = 0, absent = 0, asked = 0, chained = 0, worstAsked = 0;
    measuredMoves = 0;
    for (let n = 0; n < cases; n++) {
      const frames: Layer[] = [], all: Layer[] = [];
      for (let i = 0; i < 7; i++) {
        const parent = i < 2 ? null : one(frames), flow = random() < 0.35, angle = random() < 0.6 ? between(1, 359) : 0;
        const l = make("Frame", "F" + i, parent, between(0, 120) + (parent ? 0 : 200), between(20, 200) + (parent ? 0 : 1100), {
          width: flow && random() < 0.6 ? "fit-content" : between(120, 320) + one(["px", ".5px"]), height: flow && random() < 0.6 ? "fit-content" : between(100, 260) + "px",
          ...(parent && random() < 0.2 && { width: "60%" }), rotate: angle + "deg", overflow: "hidden", ...(random() < 0.4 && { scale: one(["-1 1", "1 -1", "-1 -1"]) }),
          ...(flow && { display: one(["flex", "flex", "grid"]), flexDirection: one(["row", "column"]), gap: between(0, 12) + "px", padding: between(0, 14) + "px", alignItems: one(["flex-start", "center", "stretch"]) }),
        });
        if (random() < 0.4) bordered(l, one([between(1, 9) + "px", "1.5px", "thick", "0.4em"]), one(["All", "Left", "Top", "Right"]),
          // CSS refuses the last two, and the browser then draws no border.
          one([{}, {}, {}, { style: "wavy" }, { color: "nope" }]));
        frames.push(l);
        all.push(l);
      }
      for (let i = 0; i < 9; i++) {
        const kind = one(["Rectangle", "Rectangle", "Text", "Vector"] as const), parent = one(frames);
        all.push(make(kind, "L" + i, parent, between(0, 150), between(0, 150), {
          rotate: random() < 0.5 ? between(1, 359) + "deg" : "0deg", ...(kind !== "Vector" && random() < 0.3 && { scale: one(["-1 1", "1 -1"]) }),
          ...(kind === "Vector" ? { width: "60px", height: "50px" } : kind === "Text" ? { width: one(["max-content", "fit-content", "90px"]), fontSize: "13px" } : { width: between(20, 90) + "px", height: between(20, 90) + "px" }),
        }, kind === "Vector" ? { path: hook } : kind === "Text" ? { text: one(["Some words to hold", "Enough words to wrap to several lines in a narrow frame", "", "   ", "Ends in a break\n", "A\ttab"]) } : {}));
      }
      await put(all);
      const before = doc(), l = one(all);
      const within = (id: string | null): boolean => !!id && (id === l.id || within(find(id).parent));
      const into = one([null, ...frames.filter((f) => f.id !== l.parent && !within(f.id)).map((f) => f.id)]);
      if (into === l.parent) continue;
      // Every third one moves with its layers off screen, where the board leaves out what it can.
      const drawn = corners(l.id), hidden = n % 3 === 0;
      // A width in % of an auto layout with none draws nothing, so there is nothing to keep in place.
      if (collapsed(l, drawn)) continue;
      if (hidden) await look(away);
      if (hidden && undrawn(l.id)) absent++;
      const done = await move(l.id, into);
      if (hidden) await look(near);
      const now = await landed(l.id);
      if (flows(into)) {
        inLines++;
        const h = heading(drawn), k = heading(now), turn = Math.abs(((h.angle - k.angle + 540) % 360) - 180);
        if (!done || doc().elements.find((x) => x.parent === into)!.id !== l.id || (!l.path && !collapsed(l, now) && (turn > 0.05 || h.side !== k.side))) bad.push(`${n}: ${l.name} into a line`);
      } else {
        const by = off(drawn, now);
        worst = Math.max(worst, by);
        if (!done || by >= limit) bad.push(`${n}: ${l.name} (${l.kind}, ${l.style.width}) ${by.toFixed(2)}px${flows(l.parent) ? " out of a line" : ""}`);
      }
      api().undo();
      await frame();
      if (JSON.stringify(doc()) !== JSON.stringify(before)) bad.push(`${n}: undo`);

      asked++;
      const lands = await command([l.id, into]), at = await landed(l.id);
      if (flows(into)) {
        const h = heading(now), k = heading(at), turn = Math.abs(((h.angle - k.angle + 540) % 360) - 180);
        if (!lands || doc().elements.filter((x) => x.parent === into).at(-1)!.id !== l.id || (!l.path && !collapsed(l, now) && !collapsed(l, at) && (turn > 0.05 || h.side !== k.side))) bad.push(`${n}: ${l.name} into a line by command`);
      } else {
        const by = off(drawn, at);
        worstAsked = Math.max(worstAsked, by);
        if (!lands || by >= limit) bad.push(`${n}: ${l.name} (${l.kind}, ${l.style.width}) ${by.toFixed(2)}px by command`);
      }
      api().undo();
      await frame();
      // Three moves in one batch, each from where the last one left the layer.
      const open = [null, ...frames.filter((f) => f.id !== l.id && !within(f.id) && !flows(f.id)).map((f) => f.id)];
      const way = [one(open), one(open), one(open)].filter((id, i, all) => id !== (i ? all[i - 1] : l.parent));
      if (way.length < 2) continue;
      chained++;
      const there = await command(...way.map((id): [string, string | null] => [l.id, id])), by = off(drawn, await landed(l.id));
      worstAsked = Math.max(worstAsked, by);
      // Each stop is measured afresh, with the browser's own rounding in it.
      if (!there || by >= limit * way.length) bad.push(`${n}: ${l.name} (${l.kind}, ${l.style.width}) ${by.toFixed(2)}px over ${way.length} moves by command`);
      api().undo();
      await frame();
    }
    ok(`\`layer parent\` makes the same moves, ${asked} alone and ${chained} in batches of several`, asked > 0 && !bad.some((b) => b.endsWith("by command")), `worst ${worstAsked.toFixed(3)}px; ${measuredMoves} needed a browser`);
    ok(`${cases} moves over random nested frames stay put, ${inLines} of them into auto layout and ${absent} not drawn`, !bad.length && (absent > 0 || cases < 30), `worst ${worst.toFixed(3)}px; ${bad.length} wrong ${bad.slice(0, 12).join("; ")}`);
    api().write(() => was);
    await frame();
  });

  await step("stacking and layer menu", async () => {
    api().setPage(layer("Home").page);
    await frame();
    const board = document.querySelector<HTMLElement>(".cs-board")!;
    const inHome = () => doc().elements.filter((l) => l.parent === layer("Home").id).map((l) => l.name);
    const undo = async () => {
      api().undo();
      await frame();
    };
    const press = async (target: HTMLElement, k: string, init: KeyboardEventInit = {}) => {
      target.focus({ preventScroll: true });
      key(target, k, { code: k === "]" ? "BracketRight" : "BracketLeft", ...init });
      await frame();
    };
    // Above the editor, where the app binds ⌘[ and ⌘] to back and forward.
    let leaked = 0;
    const leak = (e: KeyboardEvent) => void (/^[[\]]$/.test(e.key) && leaked++);
    document.addEventListener("keydown", leak);
    const items = () => [...document.querySelectorAll<HTMLElement>("[role=menu] [role=menuitem]")];
    const item = (label: string) => items().find((i) => i.textContent!.startsWith(label))!;
    const gone = () => until(() => !document.querySelector("[role=menu]"));
    /** Right-clicks as a mouse does, press first, and answers whether the menu came up. */
    const menu = async (el: Element, extra: PointerEventInit = {}) => {
      const { x, y } = center(el);
      for (const type of ["pointerdown", "mousedown", "contextmenu", "pointerup", "mouseup"]) pointer(el, type, x, y, { button: 2, buttons: 2, ...extra });
      await frame();
      return !!document.querySelector("[role=menu]");
    };
    const choose = async (label: string) => {
      item(label).click();
      await gone();
      await frame();
    };
    try {
      const was = inHome();
      const at = was.indexOf("Card");
      api().select([layer("Card").id]);
      await press(board, "]");
      ok("] moves a layer forward one", inHome().indexOf("Card") === at + 1, inHome().join(", "));
      await undo();
      ok("one undo takes ] back", inHome().join() === was.join());
      await press(board, "[");
      ok("[ moves it back one", inHome().indexOf("Card") === at - 1, inHome().join(", "));
      await undo();
      await press(board, "]", { metaKey: true });
      ok("⌘] brings it to the front", inHome().at(-1) === "Card", inHome().join(", "));
      const front = doc();
      await press(board, "]", { metaKey: true });
      ok("⌘] on the front layer changes nothing", doc() === front);
      await undo();
      ok("one undo takes ⌘] back", inHome().join() === was.join());
      await press(board, "[", { metaKey: true });
      ok("⌘[ sends it to the back", inHome()[0] === "Card", inHome().join(", "));
      await undo();
      await openAll();
      api().select([layer("Card").id]);
      await frame();
      await press(row("Card") as HTMLElement, "]");
      ok("] answers from the layers list too", inHome().indexOf("Card") === at + 1);
      await undo();
      ok("no bracket reached the app's back and forward", leaked === 0, `${leaked}`);
      api().select([]);
      await press(board, "]", { metaKey: true });
      ok("with nothing selected ⌘] stays the app's", leaked === 1);

      api().select([layer("Card").id]);
      await frame();
      await press(document.querySelector<HTMLInputElement>(".cs-inspector input")!, "]");
      ok("] in a field stays a character", inHome().join() === was.join());
      const label = layer("Card label").id;
      api().select([label]);
      api().edit(label);
      await until(() => !!document.querySelector(".cs-text[contenteditable]"));
      const text = document.querySelector<HTMLElement>(".cs-text[contenteditable]")!;
      await press(text, "]");
      await press(text, "[", { metaKey: true });
      ok("] and ⌘[ while typing in a text layer stay in the text", inHome().join() === was.join() && api().view().editing === label);
      ok("a right-click in the text being typed keeps the browser's own menu", !(await menu(text)) && api().view().editing === label);
      text.blur();
      await frame();

      api().select([layer("Row 1").id]);
      await frame();
      ok("a right-click opens the menu", await menu(elOf("Card")));
      ok("and selects the layer first", selectedNames().join() === "Card", selectedNames().join(", "));
      ok("it offers order, copy, duplicate, group, hide, rename, lock and delete",
        items().map((i) => i.childNodes[1].textContent).join() === "Bring to front,Bring forward,Send backward,Send to back,Copy,Duplicate,Group,Hide,Rename,Lock,Delete", items().map((i) => i.textContent).join(", "));
      ok("each with its shortcut", items().every((i) => !!i.querySelector("kbd kbd")));
      ok("group is off for one layer", item("Group").hasAttribute("data-disabled"));
      key(item("Copy"), "v");
      key(document.activeElement!, "Escape");
      await gone();
      ok("Escape closes the menu and keeps the selection and tool", selectedNames().join() === "Card" && api().view().tool === "select");
      ok("closing it puts focus back on the board", await until(() => document.activeElement === board), document.activeElement?.className);

      for (const [name, there] of [["Bring to front", was.length - 1], ["Bring forward", at + 1], ["Send backward", at - 1], ["Send to back", 0]] as const) {
        await menu(elOf("Card"));
        await choose(name);
        const landed = inHome().indexOf("Card");
        await undo();
        ok(`${name} restacks in one undo step`, landed === there && inHome().join() === was.join(), `${at} → ${landed}`);
      }

      // The keys go to the layer a click focuses, never to the board: the edit takes that focus away.
      const typed = async (k: string, init: KeyboardEventInit = {}) => {
        key(document.activeElement!, k, { metaKey: true, ...init });
        await frame();
      };
      const focused = async (name: string) => {
        await click(board);
        await click(elOf(name));
        (elOf(name) as HTMLElement).focus({ preventScroll: true });
      };
      const hiddenNow = () => layer("Card").style.visibility === "hidden";
      await focused("Card");
      await typed("h", { shiftKey: true, code: "KeyH" });
      const hides = hiddenNow();
      await typed("h", { shiftKey: true, code: "KeyH" });
      const shows = !hiddenNow();
      await typed("h", { shiftKey: true, code: "KeyH" });
      await typed("z");
      ok("⇧⌘H on a clicked layer leaves the keys working", hides && shows && !hiddenNow());
      await undo();
      await undo();
      await focused("Card");
      await typed("]", { metaKey: false, code: "BracketRight" });
      await typed("]", { metaKey: false, code: "BracketRight" });
      ok("] twice on a clicked layer steps twice", inHome().indexOf("Card") === at + 2, inHome().join(", "));
      await undo();
      await undo();
      await focused("Card");
      await typed("Delete", { metaKey: false });
      const dropped = !layer("Card");
      await typed("z");
      ok("⌘Z straight after Delete on a clicked layer brings it back", dropped && inHome().join() === was.join());

      const count = doc().elements.length;
      await menu(elOf("Card"));
      await choose("Duplicate");
      const copied = doc().elements.length === count + 1 && selectedNames().join() === "Card copy";
      await undo();
      ok("Duplicate adds a selected copy in one undo step", copied && doc().elements.length === count);

      await menu(elOf("Card"));
      await choose("Hide");
      const hid = layer("Card").style.visibility === "hidden";
      await menu(row("Card"));
      ok("a hidden layer's row offers Show", hid && !!item("Show"));
      await choose("Show");
      const showing = layer("Card").style.visibility === undefined;
      key(board, "h", { metaKey: true, shiftKey: true, code: "KeyH" });
      await frame();
      const byKey = layer("Card").style.visibility === "hidden";
      await undo();
      ok("Show and ⇧⌘H work, an undo step each", showing && byKey && layer("Card").style.visibility === undefined);
      await undo();
      await undo();

      api().select([layer("Row 1").id, layer("Row 2").id]);
      await frame();
      await menu(elOf("Row 2"));
      ok("a right-click inside a selection keeps all of it", selectedNames().join() === "Row 1,Row 2", selectedNames().join(", "));
      await choose("Group");
      const group = layer("Row 1").parent!;
      await click(board);
      await menu(elOf("Row 1"));
      ok("a right-click inside a group picks the group", api().view().selected.join() === group, selectedNames().join(", "));
      key(document.activeElement!, "Escape");
      await gone();
      await openAll();
      await menu(row("Row 1"));
      ok("a right-click on its row picks the row's layer", selectedNames().join() === "Row 1", selectedNames().join(", "));
      key(document.activeElement!, "Escape");
      await gone();
      await menu(elOf("Row 2"));
      ok("a right-click beside a nested selection picks its neighbour", selectedNames().join() === "Row 2", selectedNames().join(", "));
      key(document.activeElement!, "Escape");
      await gone();
      const grouped = !!doc().elements.find((l) => l.group && l.id === layer("Row 1").parent && l.id === layer("Row 2").parent);
      await undo();
      ok("Group wraps them in one undo step", grouped && layer("Row 1").parent === layer("Home").id);

      const native = document.execCommand;
      let held = "";
      document.execCommand = (command: string) => {
        if (document.body.dispatchEvent(new Event("before" + command, { bubbles: true, cancelable: true }))) return false;
        const data = new DataTransfer();
        if (!document.body.dispatchEvent(new ClipboardEvent(command, { clipboardData: data, bubbles: true, cancelable: true })))
          held = data.getData("application/x-carbon-canvas-layers");
        return false;
      };
      try {
        await menu(elOf("Card"));
        await choose("Copy");
      } finally {
        document.execCommand = native;
      }
      ok("Copy puts the layer on the clipboard", held.includes('"carbon":"layers"') && held.includes("Card"));

      await menu(elOf("Card"));
      await choose("Delete");
      const deleted = !layer("Card");
      key(document.activeElement!, "z", { metaKey: true });
      await frame();
      ok("Delete removes it, and ⌘Z straight after brings it back", deleted && inHome().join() === was.join(), inHome().join(", "));

      const name = [...document.querySelectorAll(".cs-frame-name > span")].find((n) => n.textContent === "Detail")!;
      ok("a frame's name opens the menu on its frame", (await menu(name)) && selectedNames().join() === "Detail", selectedNames().join(", "));
      key(document.activeElement!, "Escape");
      await gone();
      const drop = await hold(elOf("Card"), center(elOf("Card")), 40, 30);
      const during = await menu(elOf("Row 1"), { buttons: 3 });
      await drop();
      ok("a right-click during a drag opens no menu, and the drag lands", !during && layer("Card").x !== 24, `x ${layer("Card").x}`);
      await undo();
      api().select([layer("Detail").id]);
      await frame();
      ok("empty board opens no menu", !(await menu(board)) && selectedNames().join() === "Detail");

      await flushCanvasDocument(file);
      await disk.draft(moved("Card", 1));
      await until(() => !!document.querySelector("[data-testid=canvas-agent-notice]"));
      await menu(elOf("Card"));
      ok("in a frame an agent is drafting only Copy is on", items().filter((i) => !i.hasAttribute("data-disabled")).map((i) => i.childNodes[1].textContent).join() === "Copy");
      key(document.activeElement!, "Escape");
      await gone();
      const drafted = inHome().join();
      await press(board, "]", { metaKey: true });
      ok("and ⌘] moves nothing", inHome().join() === drafted);
      await disk.drop();
      await frame();
    } finally {
      document.removeEventListener("keydown", leak);
    }
  });

  await step("keys stay on the board", async () => {
    const typed = async (k: string, init: KeyboardEventInit = {}) => {
      key(document.activeElement!, k, init);
      await frame();
    };
    const titleX = () => layer("Title").x;
    const nudged = async () => {
      const x = titleX();
      await typed("ArrowRight");
      return titleX() === x + 1;
    };
    const editing = async () => {
      api().select([layer("Title").id]);
      api().edit(layer("Title").id);
      await frame();
      return (document.activeElement as HTMLElement).isContentEditable;
    };
    ok("Escape out of a text leaves the keys on it", (await editing()) && (await typed("Escape"), await nudged()), document.activeElement?.className);
    ok("with no ring round the board", getComputedStyle(board).outlineStyle === "none", getComputedStyle(board).outline);
    await editing();
    await typed("Escape");
    await typed("Escape", { repeat: true });
    ok("a held Escape keeps the text selected", selectedNames().join() === "Title", selectedNames().join(", "));
    // An agent cutting the typing short hands the board no keys: the next Backspace would delete a layer.
    const cutShort = async (how: string, act: () => unknown) => {
      const typing = await editing();
      await act();
      await frame();
      const count = doc().elements.length;
      await typed("Backspace");
      ok(`a text cut short when an agent ${how} hands the board nothing`, typing && document.activeElement === document.body && doc().elements.length === count, document.activeElement?.className);
    };
    const view = (args: ViewAction) => canvasWindowPart("editor", { ...file, canvas: file.name, command: { group: "view", args } });
    await cutShort("selects it", () => view({ op: "select", id: layer("Title").id }));
    await cutShort("selects another layer", () => view({ op: "select", id: layer("Card").id }));
    await cutShort("saves", () => view({ op: "save" }));
    await cutShort("drafts and saves", async () => {
      // The text's own frame: a draft anywhere else leaves the typing alone.
      const { id } = layer("Card");
      await disk.draft((d) => ({ ...d, elements: d.elements.map((l) => (l.id === id ? { ...l, x: l.x + 1 } : l)) }));
      await frame();
      await disk.commit();
    });

    api().select([layer("Row 1").id, layer("Row 2").id]);
    (elOf("Row 1") as HTMLElement).focus({ preventScroll: true });
    await typed("g", { metaKey: true, code: "KeyG" });
    const group = layer("Row 1").parent!;
    await typed("ArrowRight");
    ok("⌘G on a clicked layer leaves the keys on the group", doc().elements.find((l) => l.id === group)?.name === "Group" && document.activeElement === board, document.activeElement?.className);
    await typed("z", { metaKey: true });
    await typed("z", { metaKey: true });
    ok("and ⌘Z twice takes both back", layer("Row 1").parent === layer("Home").id);

    await editing();
    const name = document.querySelector<HTMLInputElement>(".cs-inspector input")!;
    name.focus();
    await frame();
    await disk.edit((d) => ({ ...d, elements: d.elements.map((l) => (l.name === "Note" ? { ...l, x: l.x + 1 } : l)) }), true);
    await frame();
    ok("a field in the inspector keeps its focus", document.activeElement === name, document.activeElement?.className);
    name.blur();
    await frame();
    ok("and a field left with Enter hands the board nothing", document.activeElement === document.body, document.activeElement?.className);
  });

  // #176: the gaps an everyday edit fell into.
  await step("several layers", async () => {
    // A step before may have reopened the canvas, which draws a new board.
    const board = document.querySelector(".cs-board")!;
    const start = JSON.stringify(doc().elements);
    const box = (name: string) => {
      const l = layer(name);
      return [l.x, l.y, parseFloat(l.style.width), parseFloat(l.style.height)];
    };
    const select = async (...names: string[]) => {
      api().select(names.map((n) => layer(n).id));
      await frame();
    };
    const undo = async () => {
      key(board, "z", { metaKey: true });
      await frame();
    };
    const handle = (h: string) => document.querySelector(`.cs-handle[data-resize-handle="${h}"]`)!;
    await select("Row 1", "Row 2");
    const width = 342, height = 140;
    const release = await hold(handle("se"), center(handle("se")), -171 * zoom(), 70 * zoom());
    const drawn = elOf("Row 2").getBoundingClientRect(),
      around = document.querySelector(".cs-selection")!.getBoundingClientRect();
    ok("several layers follow a drag of the box round them", Math.abs(drawn.right - around.right) < 1.5 && Math.abs(drawn.bottom - around.bottom) < 1.5,
      `layer ends ${drawn.right.toFixed(1)}, ${drawn.bottom.toFixed(1)}; box ends ${around.right.toFixed(1)}, ${around.bottom.toFixed(1)}`);
    await release();
    const [x1, y1, w1, h1] = box("Row 1"), [x2, y2, w2, h2] = box("Row 2");
    const sx = w1 / width, sy = (y2 + h2 - y1) / height;
    ok("each scales inside it", x1 === 24 && x2 === 24 && w1 === w2 && near(w1, 171) && near(h1, 64 * sy) && near(y2 - y1, 76 * sy) && sx < 0.6 && sy > 1.3, `${box("Row 1")} / ${box("Row 2")}`);
    await undo();
    ok("in one undo step", JSON.stringify(doc().elements) === start, `${box("Row 1")} / ${box("Row 2")}`);

    await select("Title", "Card");
    await drag(handle("e"), center(handle("e")), 40 * zoom(), 0);
    ok("a text only widened keeps the height of its lines", layer("Title").style.height === "fit-content" && /px$/.test(layer("Title").style.width), JSON.stringify([layer("Title").style.width, layer("Title").style.height]));
    await undo();
    await select("Home", "Detail");
    const names = () => ["Home", "Detail"].map((n) => {
      const l = elOf(n).getBoundingClientRect(), f = document.querySelector(`[data-name-of="${layer(n).id}"]`)!.getBoundingClientRect();
      return Math.hypot(l.left - f.left, l.top - f.top);
    });
    const let_go = await hold(handle("w"), center(handle("w")), -80, 0);
    ok("frames' names ride along", Math.max(...names()) < 1.5, names().map((n) => n.toFixed(1)).join(", "));
    key(document.activeElement ?? board, "Escape");
    await frame();
    await let_go();
    ok("Escape in the drag puts them back", JSON.stringify(doc().elements) === start);

    const spreadButton = (axis: string) => document.querySelector<HTMLButtonElement>(`[aria-label="Distribute ${axis} spacing"]`);
    await select("Row 1", "Row 2");
    ok("two layers have nothing to spread", !spreadButton("vertical"));
    await select("Row 1", "Row 2", "Note");
    ok("nor have layers of different frames", spreadButton("vertical")?.getAttribute("aria-disabled") === "true");
    await select("Subtitle", "Card", "Row 1", "Row 2");
    await click(spreadButton("vertical")!);
    spreadButton("vertical")!.click();
    await frame();
    const edges = ["Subtitle", "Card", "Row 1", "Row 2"].map((n) => elOf(n).getBoundingClientRect());
    const gaps = edges.slice(1).map((r, i) => (r.top - edges[i].bottom) / zoom());
    const tops = ["Subtitle", "Card", "Row 1", "Row 2"].map((n) => layer(n).y);
    ok("spreading down leaves equal gaps on whole pixels, the ends still", Math.max(...gaps) - Math.min(...gaps) < 1.1 && tops.every(Number.isInteger) && tops[0] === 104 && tops[3] === 436, gaps.map((g) => g.toFixed(2)).join(", "));
    await undo();
    ok("and is one undo step, a second press adding none", JSON.stringify(doc().elements) === start);
    await select("Home", "Detail", "Note");
    const end = layer("Note").x;
    key(board, "˙", { ctrlKey: true, altKey: true, code: "KeyH" });
    await frame();
    const across = ["Home", "Detail", "Note"].map((n) => box(n));
    ok("⌃⌥H spreads layers on the page across", Math.abs(across[1][0] - across[0][2] - (across[2][0] - across[1][0] - across[1][2])) < 0.1 && across[2][0] === end, across.map((b) => b[0]).join(", "));
    await undo();
    api().select([]);
    await frame();
  });

  await step("locked layers", async () => {
    const board = document.querySelector(".cs-board")!;
    const start = JSON.stringify(doc().elements);
    const lock = (name: string) => row(name).querySelector<HTMLElement>("[data-lock]")!;
    const press = async (name: string, extra: PointerEventInit = {}) => {
      // By the point, as a person presses: a locked layer is not there to be hit.
      const at = center(elOf(name));
      const el = document.elementFromPoint(at.x, at.y)!;
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) pointer(el, type, at.x, at.y, extra);
      await frame();
      return selectedNames().join();
    };
    await click(row("Hero"));
    await click(lock("Home"));
    ok("the lock in a row locks its layer without picking it", layer("Home").locked === true && selectedNames().join() === "Hero", selectedNames().join());
    api().select([]);
    await frame();
    const reached = [await press("Home"), await press("Card"), await press("Card", { metaKey: true }), await press("Blob", { metaKey: true })];
    ok("no press on the board picks it or what it holds", reached.every((n) => !n), reached.join(" / "));
    const name = document.querySelector<HTMLElement>(`[data-name-of="${layer("Home").id}"] > span`)!;
    const at = center(name);
    ok("nor one on its name", !name.contains(document.elementFromPoint(at.x, at.y)));
    ok("its children show they are held", !!row("Card").querySelector(".cs-held") && !lock("Card"));
    await click(row("Home"));
    ok("its row still picks it, with no handles", selectedNames().join() === "Home" && !document.querySelector(".cs-handle"), selectedNames().join());
    const locked = JSON.stringify(doc().elements);
    key(board, "ArrowRight");
    key(board, "Delete");
    await frame();
    ok("arrows and Delete leave it alone, and a notice says why", JSON.stringify(doc().elements) === locked && /unlock it/.test(document.querySelector(".cs-notice")?.textContent ?? ""), document.querySelector(".cs-notice")?.textContent ?? "no notice");
    await new Promise((r) => setTimeout(r, 900));
    ok("the lock is in the file", disk.read().elements.find((l) => l.name === "Home")?.locked === true);
    await reopen();
    await until(() => !!document.querySelector(".cs-board .cs-layer"));
    await openAll();
    ok("and there again once the canvas reopens", lock("Home").getAttribute("aria-label") === "Unlock Home");
    const card = center(elOf("Card"));
    pointer(document.querySelector(".cs-board")!, "contextmenu", card.x, card.y, { button: 2, buttons: 2 });
    await until(() => !!document.querySelector('[role="menuitem"]'));
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const on = items.filter((i) => !i.hasAttribute("data-disabled")).map((i) => i.childNodes[1].textContent);
    ok("a right-click on what it holds picks it, to unlock it", selectedNames().join() === "Home" && on.join() === "Copy,Hide,Rename,Unlock", `${selectedNames().join()}: ${on.join()}`);
    ok("and the badge under it says Locked", / · Locked$/.test(document.querySelector(".cs-selection")!.getAttribute("data-size") ?? ""));
    key(items[0], "Escape");
    await until(() => !document.querySelector('[role="menuitem"]'));
    await click(row("Home"));
    key(row("Home"), "L", { metaKey: true, shiftKey: true, code: "KeyL" });
    await frame();
    ok("⇧⌘L unlocks it", !("locked" in layer("Home")) && JSON.stringify(doc().elements) === start);
    api().select([]);
    await frame();
  });

  await step("layer names", async () => {
    const board = document.querySelector(".cs-board")!;
    const start = JSON.stringify(doc().elements);
    const field = () => document.querySelector<HTMLInputElement>(".cs-row-name");
    const type = (input: HTMLInputElement, text: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    await openAll();
    await doubleClick(row("Card").querySelector("[data-name]")!);
    ok("double-click on a name opens a field with focus", field()?.value === "Card" && document.activeElement === field());
    type(field()!, "Never");
    key(field()!, "Escape");
    await frame();
    ok("Escape leaves the name", !field() && JSON.stringify(doc().elements) === start);
    await click(elOf("Card"));
    api().collapseAll();
    await frame();
    key(board, "r", { metaKey: true, code: "KeyR" });
    await frame();
    ok("⌘R opens the field from the board, and the frames round it", field()?.value === "Card", field()?.value ?? "no field");
    type(field()!, "Hero card");
    key(field()!, "Enter");
    await frame();
    ok("Enter keeps the name", !!layer("Hero card") && !field());
    key(document.activeElement!, "z", { metaKey: true });
    await frame();
    ok("in one undo step, asked for where focus went back to", JSON.stringify(doc().elements) === start, document.activeElement?.className);

    // A long list, scrolled until the row whose name is being typed is far from any drawn.
    api().write((d) => ({ ...d, elements: [...d.elements, ...Array.from({ length: 150 }, (_, i) => ({ ...newLayer("Rectangle", layer("Card").page, null, 2000, i * 90), name: "Far " + i }))] }));
    await frame();
    await doubleClick(row("Home").querySelector("[data-name]")!);
    type(field()!, "Home two");
    const list = document.querySelector<HTMLElement>(".cs-nav .cs-scroll")!;
    list.scrollTop = list.scrollHeight;
    await until(() => !!row("Far 149"));
    ok("the field outlasts a scroll that takes its row away", field()?.value === "Home two" && document.activeElement === field(), field()?.value ?? "no field");
    await click(elOf("Hero"));
    (board as HTMLElement).focus();
    await frame();
    ok("and a press on the board keeps the name", !!layer("Home two") && !field());
    key(board, "z", { metaKey: true });
    key(board, "z", { metaKey: true });
    await frame();
    ok("both undone", JSON.stringify(doc().elements) === start);
    list.scrollTop = 0;

    api().collapseAll();
    await frame();
    await click(document.querySelector('button[aria-label="Search layers"]')!);
    const input = document.querySelector<HTMLInputElement>(".cs-tree-search")!;
    type(input, "design");
    await frame();
    const rows = () => [...document.querySelectorAll(".cs-rows > .cs-row")].map((r) => r.textContent);
    ok("a search that finds nothing says so", !rows().length && !!document.querySelector(".cs-none"));
    type(input, "ROW");
    await frame();
    ok("a search keeps the frames round what it finds, though they were closed", rows().join() === "Home,Row 1,Row 2", rows().join(", "));
    ok("and those that don't match draw fainter", getComputedStyle(row("Home").querySelector("[data-name]")!).color !== getComputedStyle(row("Row 1").querySelector("[data-name]")!).color);
    await click(row("Row 2"));
    key(input, "Escape");
    await frame();
    ok("Escape clears it, with the layer found still picked and in the list", !document.querySelector(".cs-tree-search") && rows().includes("Note") && row("Row 2").hasAttribute("data-selected") && document.activeElement === board, rows().join(", "));
    api().select([]);
    await openAll();
  });

  await step("zoom menu", async () => {
    const board = document.querySelector(".cs-board")!;
    const trigger = document.querySelector<HTMLElement>('[aria-label="Zoom options"]')!;
    const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const label = (el: HTMLElement) => el.firstChild!.textContent!;
    const menu = async () => {
      pointer(trigger, "pointerdown", center(trigger).x, center(trigger).y);
      await until(() => items().length > 0);
    };
    const choose = async (name: string) => {
      await menu();
      items().find((i) => label(i) === name)!.click();
      await until(() => !items().length);
      await frame();
    };
    const middle = () => {
      const r = board.getBoundingClientRect(), v = api().viewport.toCanvas(r.left + r.width / 2, r.top + r.height / 2);
      return `${v.x.toFixed(1)}, ${v.y.toFixed(1)}`;
    };
    api().select([]);
    await frame();
    await menu();
    ok("the percentage opens the zoom menu, its last row off with nothing selected",
      items().map(label).join() === "Zoom in,Zoom out,Zoom to fit,Zoom to 50%,Zoom to 100%,Zoom to 200%,Zoom to selection" && items().at(-1)!.hasAttribute("data-disabled"), items().map(label).join());
    key(document.activeElement!, "Escape");
    await until(() => !items().length);
    api().viewport.setViewport({ x: 100, y: 50, zoom: 1 });
    const was = middle();
    const seen: number[] = [];
    for (const name of ["Zoom to 200%", "Zoom to 50%", "Zoom to 100%", "Zoom in", "Zoom out"]) {
      await choose(name);
      seen.push(Math.round(zoom() * 100));
    }
    ok("its rows zoom about the middle of the view", seen.join() === "200,50,100,125,100" && middle() === was, `${seen.join(", ")}; middle ${was} → ${middle()}`);
    ok("and leave the keys on the board", document.activeElement === board, document.activeElement?.className);

    const filled = (name: string) => {
      const r = elOf(name).getBoundingClientRect(), b = board.getBoundingClientRect();
      return { x: r.left + r.width / 2 - b.left - b.width / 2, y: r.top + r.height / 2 - b.top - b.height / 2, room: Math.min(b.width - r.width, b.height - r.height) };
    };
    const good = ({ x, y, room }: ReturnType<typeof filled>) => Math.abs(x) < 1.5 && Math.abs(y) < 1.5 && Math.abs(room - 128) < 2;
    const say = (f: ReturnType<typeof filled>) => `off centre by ${f.x.toFixed(1)}, ${f.y.toFixed(1)}; ${f.room.toFixed(1)} left round it`;
    await click(row("Mark"));
    key(row("Mark"), "@", { shiftKey: true, code: "Digit2" });
    await frame();
    ok("⇧2 centres a small layer in auto layout, as near as the zoom goes", Math.hypot(filled("Mark").x, filled("Mark").y) < 1.5 && zoom() === 16, say(filled("Mark")) + ` at ${Math.round(zoom() * 100)}%`);
    await click(row("Detail"));
    // A French layout types the digit itself.
    key(board, "2", { shiftKey: true, code: "Digit2" });
    await frame();
    ok("and with a frame", good(filled("Detail")), say(filled("Detail")));
    await choose("Zoom to fit");
    await choose("Zoom to selection");
    ok("so does the menu's row", good(filled("Detail")), say(filled("Detail")));
    api().select([]);
    const still = JSON.stringify(api().viewport.get());
    key(board, "@", { shiftKey: true, code: "Digit2" });
    await frame();
    ok("with nothing selected it does nothing", JSON.stringify(api().viewport.get()) === still);
    api().fit();
    await frame();
  });

  // CBN-352's measurement, apart from step 9's so it runs alone: `?large=N&only=large-zoom`.
  await step("large-zoom", async () => {
    const n = doc().elements.filter((l) => l.page === "page-large").length;
    if (!n) return;
    const paint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await reopen();
    await until(() => document.querySelectorAll(".cs-board .cs-layer").length > 0, 180000);
    await paint();
    // A reader's zoom, fast: three round trips from 100% to the 5% floor and back, the way a hand
    // does it. `perFrame` is what one frame of the gesture sends: a wheel flick is several notches
    // of 100 (the SDK takes 50 of each, ×0.6), a pinch two small ctrl+wheels, a key one press.
    // "Work" is the handlers plus the style and layout they leave; a frame adds React's deferred
    // render and paint; "settled" is how long after the gesture's last event a frame still ran long.
    const one = (n: number) => (n < 10 ? n.toFixed(1) : String(Math.round(n)));
    const med = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[xs.length >> 1] : 0);
    const zoomGesture = async (perFrame: (out: boolean) => void) => {
      const work: number[] = [], frames: number[] = [], settled: number[] = [], moving: [number, number][] = [];
      type Long = { startTime: number; duration: number; styleAndLayoutStart: number; scripts: { duration: number }[] };
      const long: Long[] = [];
      const watch = new PerformanceObserver((list) => long.push(...(list.getEntries() as unknown as Long[])));
      try {
        watch.observe({ type: "long-animation-frame", buffered: false });
      } catch {
        /* not every engine has it */
      }
      let most = 0;
      const t0 = performance.now();
      for (let trip = 0; trip < 3; trip++) {
        for (const out of [true, false]) {
          const from = performance.now();
          for (let i = 0; i < 40 && (out ? api().viewport.get().zoom > 0.051 : api().viewport.get().zoom < 1); i++) {
            const t = performance.now();
            perFrame(out);
            void document.body.offsetHeight;
            work.push(performance.now() - t);
            await paint();
            frames.push(performance.now() - t);
            most = Math.max(most, document.querySelectorAll(".cs-board .cs-layer").length);
          }
          const end = performance.now();
          moving.push([from, end]);
          let last = end;
          for (let prev = end; performance.now() - end < 1000; ) {
            await new Promise((res) => requestAnimationFrame(res));
            const now = performance.now();
            if (now - prev > 25) last = now;
            prev = now;
          }
          settled.push(last - end);
        }
      }
      watch.disconnect();
      // Long frames split by when they ran, and into script against the frame's own style, layout and paint.
      const split = (during: boolean) => {
        const xs = long.filter((f) => moving.some(([a, b]) => f.startTime >= a && f.startTime < b) === during);
        const script = xs.flatMap((f) => f.scripts).reduce((s, x) => s + x.duration, 0);
        const render = xs.reduce((s, f) => s + (f.startTime + f.duration - f.styleAndLayoutStart), 0);
        return `${xs.length} long (script ${Math.round(script)}ms, style/layout/paint ${Math.round(render)}ms)`;
      };
      return `${frames.length} frames in ${Math.round(performance.now() - t0 - settled.length * 1000)}ms: frame median ${one(med(frames))}ms, worst ${one(Math.max(...frames))}ms; work median ${one(med(work))}ms; settled after ${one(med(settled))}ms median, ${one(Math.max(...settled))}ms worst; gesture ${split(true)}, after ${split(false)}; up to ${most} layers drawn`;
    };
    const zoomSuite = async () => {
      const board = document.querySelector<HTMLElement>(".cs-board")!;
      const r = board.getBoundingClientRect();
      const wheel = (deltaY: number) => board.dispatchEvent(new WheelEvent("wheel", {
        deltaY, ctrlKey: true, clientX: r.left + r.width * 0.4, clientY: r.top + r.height * 0.4, bubbles: true, cancelable: true,
      }));
      const key = (k: string) => board.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
      type Sampled = { frames: { name: string; line?: number }[]; stacks: { frameId: number; parentId?: number }[]; samples: { stackId?: number }[] };
      const Sampler = (window as unknown as { Profiler?: new (o: object) => { stop(): Promise<Sampled> } }).Profiler;
      // Only the probe's preview server sends the Document-Policy that allows profiling; elsewhere
      // the constructor throws, and the step measures without a profile.
      let sampler: InstanceType<NonNullable<typeof Sampler>> | undefined;
      try {
        sampler = Sampler && new Sampler({ sampleInterval: 1, maxBufferSize: 200000 });
      } catch {
        sampler = undefined;
      }
      const start = api().viewport.get();
      ok("large: zoom, wheel flick", true, await zoomGesture((out) => [0, 1, 2].forEach(() => wheel(out ? 100 : -100))));
      api().viewport.setViewport(start);
      await paint();
      ok("large: zoom, pinch", true, await zoomGesture((out) => [0, 1].forEach(() => wheel(out ? 12 : -12))));
      api().viewport.setViewport(start);
      await paint();
      ok("large: zoom, keys", true, await zoomGesture((out) => key(out ? "-" : "+")));
      api().viewport.setViewport(start);
      await paint();
      if (!sampler) return;
      // Self and inclusive samples per function, so a slow zoom names where its time went.
      const p = await sampler.stop();
      const self = new Map<string, number>(), total = new Map<string, number>();
      const name = (id: number) => `${p.frames[id].name || "(anonymous)"}:${p.frames[id].line ?? ""}`;
      for (const s of p.samples) {
        if (s.stackId === undefined) continue;
        const top = name(p.stacks[s.stackId].frameId);
        self.set(top, (self.get(top) ?? 0) + 1);
        const seen = new Set<string>();
        for (let id: number | undefined = s.stackId; id !== undefined; id = p.stacks[id].parentId) seen.add(name(p.stacks[id].frameId));
        for (const n of seen) total.set(n, (total.get(n) ?? 0) + 1);
      }
      const top = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([n, c]) => `${n} ${c}`).join(" | ");
      ok("large: zoom profile, self", true, `${p.samples.length} samples: ${top(self)}`);
      ok("large: zoom profile, inclusive", true, top(total));
    };
    await zoomSuite();
  });

  // Step 9's measurement: only with `?large=N`, which puts the page this reads first. Every line
  // passes; the numbers are the point. Read them off a production build, since React's
  // development build spends seconds of its own on a page this size.
  await step("large", async () => {
    const n = doc().elements.filter((l) => l.page === "page-large").length;
    if (!n) return;
    const paint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const drawn = () => document.querySelectorAll(".cs-board .cs-layer").length;
    type Script = { duration: number; forcedStyleAndLayoutDuration?: number };
    type Frame = { duration: number; styleAndLayoutStart: number; startTime: number; scripts: Script[] };
    // Long animation frames split a slow change into script, forced layout, and the frame's own style and layout.
    const traced = async (action: () => void) => {
      const frames: Frame[] = [];
      const watch = new PerformanceObserver((list) => frames.push(...(list.getEntries() as unknown as Frame[])));
      try {
        watch.observe({ type: "long-animation-frame", buffered: false });
      } catch {
        /* not every engine has it */
      }
      const t0 = performance.now();
      action();
      await paint();
      const total = Math.round(performance.now() - t0);
      await new Promise((r) => setTimeout(r, 100));
      watch.disconnect();
      const scripts = frames.flatMap((f) => f.scripts);
      const script = Math.round(scripts.reduce((sum, x) => sum + x.duration, 0));
      const forced = Math.round(scripts.reduce((sum, x) => sum + (x.forcedStyleAndLayoutDuration ?? 0), 0));
      const layout = Math.round(frames.reduce((sum, f) => sum + (f.startTime + f.duration - f.styleAndLayoutStart), 0));
      return `${total}ms: script ${script}ms (forced layout ${forced}ms), style, layout and paint ${layout}ms`;
    };
    const steps = async (count: number, move: (i: number) => void) => {
      const frames: number[] = [];
      for (let i = 0; i < count; i++) {
        const t0 = performance.now();
        move(i);
        await paint();
        frames.push(performance.now() - t0);
      }
      frames.sort((a, b) => a - b);
      return `median ${Math.round(frames[frames.length >> 1])}ms, worst ${Math.round(frames[frames.length - 1])}ms a frame`;
    };
    const pan = () => api().viewport.setViewport({ ...api().viewport.get(), x: api().viewport.get().x - 12 });

    /** What a press and a move take with a drawing tool, over a frame with every layer in front of it. */
    const drawing = async () => {
      const was = doc(), said: string[] = [], one = (n: number) => n.toFixed(2);
      const under = { ...newLayer("Frame", "page-large", null, -100, -100), name: "Under" };
      under.style = { ...under.style, width: "4000px", height: "4000px" };
      api().write((d) => ({ ...d, elements: [under, ...d.elements] }));
      await paint();
      const r = document.querySelector(".cs-board")!.getBoundingClientRect(), x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
      for (const tool of ["Rectangle", "Pencil"] as const) {
        const presses: number[] = [], moves: number[] = [];
        for (let i = 0; i < 12; i++) {
          api().setTool(tool);
          await paint();
          const el = document.elementFromPoint(x + i, y)!, timed = (type: string, dx: number) => {
            const from = performance.now();
            pointer(el, type, x + i + dx, y + dx);
            return performance.now() - from;
          };
          presses.push(timed("pointerdown", 0));
          for (let n = 1; n <= 5; n++) moves.push(timed("pointermove", n * 4));
          pointer(el, "pointercancel", x, y);
          await paint();
        }
        for (const list of [presses, moves]) list.sort((a, b) => a - b);
        said.push(`${tool} press median ${one(presses[6])}ms, worst ${one(presses[11])}ms, move median ${one(moves[30])}ms, worst ${one(moves[59])}ms`);
      }
      api().setTool("select");
      api().write(() => was);
      await paint();
      return said.join("; ");
    };

    const t0 = performance.now();
    await reopen();
    await until(() => drawn() > 0, 180000);
    await paint();
    const heap = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
    const view = api().viewport.get();
    ok("large: open", true, `${n} layers, ${drawn()} drawn at ${Math.round(view.zoom * 100)}%, ${document.querySelectorAll(".cs-board *").length} nodes, ${Math.round(performance.now() - t0)}ms${heap ? `, heap ${Math.round(heap / 1e6)}MB` : ""}`);
    // Fitted on purpose, as Zoom to fit does once the reader agrees: the slow case, measured apart.
    const t1 = performance.now();
    api().fit();
    await until(() => drawn() >= Math.min(n, 5000), 180000);
    await paint();
    ok("large: fit", true, `${drawn()} drawn in ${Math.round(performance.now() - t1)}ms`);
    ok("large: pan, fitted", true, await steps(20, pan));
    ok("large: drawing, fitted", true, await drawing());

    api().viewport.setViewport({ x: 0, y: 0, zoom: 1 });
    await paint();
    await paint();
    ok("large: at 100%", true, `${drawn()} of ${n} layers drawn, ${document.querySelectorAll(".cs-rows > .cs-row").length} rows`);
    ok("large: drawing", true, await drawing());
    const v = api().viewport.get();
    ok("large: pan, traced", true, await traced(pan));
    ok("large: pan", true, await steps(30, pan));
    ok("large: zoom", true, await steps(20, (i) => api().viewport.setViewport({ ...api().viewport.get(), zoom: v.zoom * (1 + (i % 2 ? -0.1 : 0.1)) })));
    api().viewport.setViewport(v);
    await paint();

    const [first, second] = doc().elements.filter((l) => l.page === "page-large").map((l) => l.id);
    ok("large: select", true, await traced(() => api().select([first])));
    ok("large: switch selection", true, await traced(() => api().select([second])));
    ok("large: deselect", true, await traced(() => api().select([])));
    ok("large: tool change", true, await traced(() => api().setTool("hand")));
    api().setTool("select");
    await paint();
    ok("large: edit", true, await traced(() => api().write((d) => ({ ...d, elements: d.elements.map((l) => (l.id === first ? { ...l, x: l.x + 4 } : l)) }))));
    const el = document.querySelector<HTMLElement>(`.cs-board [data-layer="${first}"]`);
    if (el) {
      const t1 = performance.now();
      await drag(el, center(el), 30, 0);
      await paint();
      ok("large: drag", true, `${Math.round(performance.now() - t1)}ms for a ten-step drag`);
    }
  });

  return out;
}
