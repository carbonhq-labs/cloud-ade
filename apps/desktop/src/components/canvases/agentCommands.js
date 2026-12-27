import { importHtml } from "./htmlImport.js";
import sansFaces from "../../assets/fonts/carbon-sans.css?inline";
import legacySansFaces from "@fontsource-variable/geist/index.css?inline";
import monoFaces from "@fontsource-variable/geist-mono/index.css?inline";
import { boardLayerStyle, degrees, localCssValue, readDocument, resolve, usesFlow } from "./document";
import { checkCanvasImportSize } from "./canvasSave";
import { maybeLayerDamage, openDocument, openVersions } from "./openable";
import { batch } from "./batch.js";
import { edit, reply } from "./documentCommands";
import { lockedIn, withLocks } from "./layerStructure.js";
import { alignedOffset, columnsValue, flowOf, gapPatch, paddingPatch, padPatch, rotated, sizingOf, switchFlow, turnedTo, widthFor, withSizing } from "./layoutModel";
import { changeShapeCount, isShapeTool, newShape } from "./shapeTools";
import { pencilFit } from "./pencilFit";
import { dragHandle, drawnVector, editablePaths, editedLayer, split, sub, togglePoint, translate } from "./vectorEdit";
import { mergeDraft } from "./draftMerge";
import { editLayer } from "./layerEdit";
import { layouts, movedUnseen } from "./layerMove";
import { isTurnedText, unheldTexts, withStartsHeld } from "./textStart";
import { wrapSelection } from "./layerSelection";
import { fitPaths, reparent, subtree } from "./sdk/doc";
import { flipSelection } from "./sdk/transform";
import { giveRoom, measureExport, measureSvg } from "./measureExport";
import { exportCode, fillImage } from "./codeExport";
import { exportSvg } from "./svgExport";
import { fitMedia, importMedia } from "./mediaImport";
import { selectionPaint, replacePaint } from "./selectionPaint";
import { effectKinds, strokeKinds, reorder } from "./effectOrder";
import { colorKey, withAlpha } from "./paintColor";
import { jsonText, wellFormed } from "../../lib/wellFormed";

function requireValue(ok, message) {
  if (!ok) throw Error(message);
}

/**
 * A draft put onto the canvas that was saved under it, by the same rules the editor follows. `data`
 * says whether all three were sound as they stand.
 */
export function merge(base, draft, saved) {
  try {
    const read = openVersions([base, draft, saved]);
    const repaired = version => version.repairs.length > 0;
    // A repaired document is not what its file says, so there the file is read again.
    const was = repaired(read[2]) ? undefined : read[2].doc.elements;
    return reply(saved, { doc: mergeDraft(...read.map(version => version.doc)), data: !read.some(repaired), was });
  } catch (error) {
    throw readable(error);
  }
}

/** An error may quote a layer's name or cut the file mid-emoji, and Rust reads no message holding half of one. */
function readable(error) {
  const message = error instanceof Error ? wellFormed(error.message) : "";
  return message && message !== error.message ? Error(message) : error;
}

function selected(doc, id) {
  const layer = doc.elements.find(l => l.id === id);
  requireValue(layer, "Unknown layer: " + id);
  return layer;
}

function lengthField(input, property, kind, tokens) {
  let value = input.trim();
  if (value.startsWith("@")) {
    requireValue(tokens.some(t => "@" + t.id === value && t.kind === kind), "Choose a " + kind + " token.");
    return value;
  }
  if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(value)) value += "px";
  requireValue(localCssValue(value) && CSS.supports(property, value), "Invalid " + property + " value.");
  return value;
}

function setCount(layer, count) {
  requireValue(layer.shape, "Choose a star or polygon.");
  requireValue(Number.isInteger(count) && count >= 3 && count <= 1024, "Choose a count from 3 to 1024.");
  return changeShapeCount(layer, count);
}

function draw(doc, a) {
  let layer;
  if (a.op === "shape") {
    requireValue(isShapeTool(a.kind), "Unknown shape.");
    const open = a.kind === "Line" || a.kind === "Arrow";
    layer = newShape(a.kind, a.page, a.parent, a, { x: a.width ?? 100, y: a.height ?? (open ? 0 : 100) });
    if (a.count != null) layer = setCount(layer, a.count);
  } else if (a.op === "pen") {
    const paths = editablePaths(a.path);
    requireValue(paths.length && paths.every(p => p.points.length >= 2), "Draw at least two anchors per path.");
    layer = drawnVector(a.page, a.parent, paths, paths.length - 1, false);
  } else {
    const samples = JSON.parse(a.points);
    requireValue(Array.isArray(samples) && samples.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)), "Use [x,y] samples.");
    requireValue(a.zoom > 0 && Number.isFinite(a.zoom), "Zoom must be positive.");
    const path = pencilFit(samples.map(([x,y]) => ({ x, y })), a.zoom);
    requireValue(path.points.length >= 2, "Draw at least two distinct points.");
    layer = drawnVector(a.page, a.parent, [path], 0, true);
  }
  doc.elements.push(layer);
  return { doc, data: { id: layer.id } };
}

function editPoint(doc, layer, paths, a) {
  const path = paths[a.subpath], p = path?.points[a.index];
  requireValue(p, "Unknown subpath or anchor index.");
  switch (a.operation) {
    case "handle-in": case "handle-out": case "move": {
      requireValue(Number.isFinite(a.x) && Number.isFinite(a.y), "Provide X and Y in local path coordinates.");
      const dest = { x: a.x, y: a.y };
      if (a.operation === "move") path.points[a.index] = translate(p, sub(dest, p));
      else dragHandle(p, a.operation === "handle-in" ? "in" : "out", dest, a.independent);
      break;
    }
    case "toggle": togglePoint(path, a.index); break;
    case "split": {
      const next = path.points[a.index + 1] ?? (path.closed && path.points[0]);
      const t = a.x ?? 0.5;
      requireValue(next && t > 0 && t < 1, "Choose a segment and a fraction between 0 and 1.");
      path.points.splice(a.index + 1, 0, split(p, next, t));
      break;
    }
    case "remove":
      path.points.splice(a.index, 1);
      if (path.points.length < 2) paths.splice(a.subpath, 1);
      break;
    default: throw Error("Unknown point operation.");
  }
  if (paths.length) return editLayer(doc, layer, l => editedLayer(l, paths));
  return { ...doc, elements: doc.elements.filter(l => l.id !== layer.id) };
}

function alpha(value, percent, tokens) {
  requireValue(Number.isFinite(percent) && percent >= 0 && percent <= 100, "Choose a percentage from 0 to 100.");
  requireValue(!value?.startsWith("@"), "Detach the linked token before changing opacity.");
  const next = withAlpha(value, tokens, percent);
  requireValue(next, "Choose a paint with a color.");
  return next;
}

function effectEdit(doc, a) {
  const layer = selected(doc, a.layer);
  const effect = layer.effects.find(e => e.id === a.id);
  requireValue(effect, "Unknown effect.");
  if (a.op === "opacity") {
    if (effect.kind === "Fill") {
      requireValue(!effect.fields.opacity?.startsWith("@"), "Detach the opacity token before changing opacity.");
      requireValue(a.percent >= 0 && a.percent <= 100, "Choose a percentage from 0 to 100.");
      effect.fields.opacity = a.percent + "%";
    } else {
      requireValue(strokeKinds(layer).includes(effect.kind), "Choose a fill or stroke.");
      effect.fields.color = alpha(effect.fields.color, a.percent, doc.tokens);
    }
  } else {
    const kinds = [["Fill"], strokeKinds(layer), effectKinds(layer)].find(group => group.includes(effect.kind));
    requireValue(kinds, "This effect is outside the inspector sections for this layer.");
    const rows = layer.effects.filter(e => kinds.includes(e.kind));
    requireValue(Number.isInteger(a.index) && rows[a.index], "Section index is out of range.");
    layer.effects = reorder(layer.effects, kinds, rows.indexOf(effect), a.index);
  }
  return { doc, data: { id: effect.id } };
}

/**
 * The headless board can't run components, so a React layer that hugs its content
 * measures as nothing. Refuse when one could change the answer, rather than report zero.
 */
function validateMeasurement(doc, requested, exporting) {
  const layers = new Map(doc.elements.map(l => [l.id, l]));
  const size = (l, axis) => resolve(l.style[axis], doc.tokens) ?? "";
  // A percentage of an auto layout that hugs leaves the layer its content's size too.
  const open = (l, axis) => sizingOf({ style: { [axis]: size(l, axis) } }, axis) === "hug" || shares(l, axis);
  const shares = (l, axis) => {
    const parent = size(l, axis).includes("%") && layers.get(l.parent);
    return !!parent && usesFlow(parent) && open(parent, axis);
  };
  const hugs = l => l.kind === "React" && ["width", "height"].some(axis => open(l, axis));
  if (doc.elements.some(hugs)) {
    const children = new Map();
    for (const l of doc.elements) {
      if (!children.has(l.parent)) children.set(l.parent, []);
      children.get(l.parent).push(l);
    }
    // Flow siblings share available space, including at ancestors of the selected layer.
    const pending = new Set();
    for (const layer of requested) {
      for (let l = layer; l && !pending.has(l); l = layers.get(l.parent)) pending.add(l);
    }
    const exported = new Set(exporting ? requested : []);
    for (const l of exported) for (const child of children.get(l.id) ?? []) exported.add(child);
    for (const l of exported) pending.add(l);
    for (const l of pending) {
      if (hugs(l)) throw Error(`"${l.name}" is a React layer that ${["width", "height"].some(axis => shares(l, axis)) ? "is sized in % of a frame that hugs" : "hugs its content"}, which only the open board can measure. Give it a fixed size with layer resize first.`);
      if (usesFlow(l)) for (const child of children.get(l.id) ?? []) pending.add(child);
    }
  }
}

function measureHeadless(doc, layer, board, origin = "padding") {
  validateMeasurement(doc, [layer], false);
  return measureExport(doc, layer, board, origin);
}

/** The editor's own Group and Frame, measured on the headless board. */
function wrap(doc, a, board) {
  const ids = [...new Set(a.ids)];
  const layers = ids.map(id => selected(doc, id));
  requireValue(layers.length > 1, "Choose two or more layers.");
  requireValue(layers.every(l => l.page === layers[0].page), "Choose layers on one page.");
  const wrapped = wrapSelection(doc, layers[0].page, ids, board, a.op === "group" ? "Group" : "Frame",
    () => validateMeasurement(doc, layers, false));
  return { doc: fitPaths(wrapped.doc, doc), data: { ids: wrapped.ids } };
}

/** An edit whose answer only a browser can measure, met where there is none. */
class NeedsBoard extends Error {}

/** The layers list's own move, or a raw position where the agent gives one. */
function moveTo(doc, a, board) {
  const layer = selected(doc, a.id), id = a.parent;
  const parent = id && selected(doc, id);
  if (parent) {
    requireValue(parent.kind === "Frame", `"${parent.name}" is a ${parent.kind} layer. Choose a frame.`);
    requireValue(parent.page === layer.page, `"${parent.name}" is on another page. Choose a frame on the layer's own page.`);
    requireValue(!subtree(doc, [layer.id]).has(id), "A layer can't go inside itself. Choose a frame outside it.");
  }
  requireValue((a.x == null) === (a.y == null), "Give both x and y, or neither to keep the layer in place.");
  if (a.x != null) {
    const placed = { ...layer, x: a.x, y: a.y };
    if (id === layer.parent) return { doc: editLayer(doc, layer, () => placed), data: { id: layer.id } };
    return { doc: reparent(doc, layer.id, id, Infinity, placed), data: { id: layer.id } };
  }
  const lay = board && layouts(layer.id, id, board, () => undefined);
  const next = movedUnseen(doc, layer.id, id, drawn => {
    if (!lay) throw new NeedsBoard("Only a browser can measure this move.");
    validateMeasurement(drawn, drawn.elements.filter(l => l.id === layer.id || l.id === id), false);
    return lay(drawn);
  });
  return { doc: next, data: { id: layer.id } };
}

const sizesText = new Set(["text", "styled-text", "text-range", "style", "sizing"]);
function textTargets({ group, args }) {
  if (group === "layer" && sizesText.has(args.op)) return [args.id, ...(args.also ?? [])];
  if (group === "token" && args.op === "apply") return [args.layer];
  return null;
}

function textsSized(doc, command) {
  const ids = textTargets(command);
  return ids ? doc.elements.filter(l => ids.includes(l.id) && isTurnedText(l)) : [];
}

/**
 * `apply`, with the start of each text it resized left where it was, or a note of those it couldn't
 * hold. Commands edit layers in place, so the texts are copied first.
 */
function applyHeld(doc, command, input, board, unmeasured) {
  const was = new Map(textsSized(doc, command).map(l => [l.id, JSON.parse(JSON.stringify(l))]));
  if (!was.size) return apply(doc, command, input, board);
  const before = { ...doc, elements: doc.elements.map(l => was.get(l.id) ?? l) };
  const outcome = apply(doc, command, input, board);
  if (!outcome.doc) return outcome;
  if (unmeasured) {
    const ids = unheldTexts(before, outcome.doc);
    return ids.length ? { ...outcome, data: { ...outcome.data, note: "Chromium was not available to measure rotated text, so its start may have moved: " + ids.join(", ") } } : outcome;
  }
  return { ...outcome, doc: withStartsHeld(before, outcome.doc, (drawn, layers) => {
    if (!board) throw new NeedsBoard("Only a browser can measure this text.");
    return measureExport(drawn, layers, board);
  }) };
}

function apply(doc, command, input, board) {
  const { group, args: a } = command;
  if (group === "fill-image") return { data: fillImage(selected(doc, a.id), a.effect) };
  if (group === "export-jsx" || group === "styles") {
    if (group === "export-jsx") return { data: exportCode(doc, selected(doc, a.id), a) };
    const remaining = new Set(a.ids);
    const styles = Object.create(null);
    const layers = new Map(doc.elements.map(layer => [layer.id, layer]));
    const requested = Array.from(remaining, id => {
      const layer = layers.get(id);
      requireValue(layer, "Unknown layer: " + id);
      return layer;
    });
    validateMeasurement(doc, requested, false);
    for (const id of remaining) measureExport(doc, layers.get(id), board, "border", nodes => {
      giveRoom(nodes);
      for (const [key, node] of nodes) {
        if (!remaining.delete(key)) continue;
        const css = getComputedStyle(node);
        const values = Object.fromEntries(Array.from(css, name => [name, css.getPropertyValue(name)]));
        // Chromium enumerates longhands even when an authored shorthand has a computed value.
        const layer = layers.get(key);
        // The old text paint, as measureExport draws these nodes, so the keys listed stay the same.
        const authored = boardLayerStyle(layer, doc.tokens, usesFlow(layers.get(layer.parent)), true);
        for (const property of Object.keys(authored)) {
          const name = property.replace(/[A-Z]/g, c => "-" + c.toLowerCase());
          const value = css.getPropertyValue(name);
          if (value) values[name] = value;
        }
        styles[key] = values;
      }
    });
    return { data: styles };
  }
  if (group === "effect" && ["opacity","reorder"].includes(a.op)) return effectEdit(doc, a);
  if (group !== "layer" && !(group === "export-svg" && board)) return edit(doc, command, input);
  if (["shape","pen","pencil"].includes(a.op)) return draw(doc, a);
  if (["group","frame"].includes(a.op)) return wrap(doc, a, board);
  if (a.op === "parent") return moveTo(doc, a, board);
  const handled = ["measure", "points", "point", "shape-count", "fill-rule", "flip", "rotate", "align", "flow", "padding", "gap", "layout-align", "sizing", "colors", "color-opacity", "radius", "replace-color"];
  if (group !== "export-svg" && !handled.includes(a.op)) return edit(doc, command, input);

  const layer = selected(doc, a.id), parent = doc.elements.find(l => l.id === layer.parent);
  const update = fn => { doc = editLayer(doc, layer, fn); };
  const style = patch => update(l => ({ ...l, style: { ...l.style, ...patch } }));
  const measure = () => measureHeadless(doc, layer, board);
  if (group === "export-svg") {
    validateMeasurement(doc, [layer], true);
    const warnings = new Set(), markup = exportSvg(doc, layer.id, measureSvg(doc, layer, board), warnings);
    return { data: { markup, ...(warnings.size && { warnings: [...warnings] }) } };
  }
  switch (a.op) {
    case "measure": {
      const box = measure().get(layer.id);
      return { data: parent ? box : { ...box, x: layer.x, y: layer.y } };
    }
    case "points": case "point": {
      requireValue(layer.path, "Choose a Vector layer.");
      const paths = editablePaths(layer.path.d);
      if (a.op === "points") return { data: paths };
      doc = editPoint(doc, layer, paths, a);
      break;
    }
    case "shape-count": update(l => setCount(l, a.count)); break;
    case "fill-rule":
      requireValue(layer.path && ["evenodd","nonzero"].includes(a.rule), "Choose a vector and a fill rule.");
      update(l => ({ ...l, path: { ...l.path, fillRule: a.rule } }));
      break;
    case "flip":
      requireValue(["horizontal","vertical"].includes(a.direction), "Choose horizontal or vertical.");
      // One layer turns about its own center, so no box is needed.
      doc = fitPaths(flipSelection(doc, [layer.id], a.direction === "horizontal", () => undefined), doc);
      break;
    case "rotate": style({ rotate: turnedTo(doc, layer, rotated(layer.style.rotate, a.angle)) }); break;
    case "align": {
      requireValue(parent && !usesFlow(parent), "Alignment requires a parent frame in Free layout.");
      const boxes = measure(), own = boxes.get(layer.id), inner = boxes.get(parent.id);
      const axis = ["left","center-x","right"].includes(a.edge) ? "x" : "y";
      const place = {left:"start", top:"start", "center-x":"center", "center-y":"center", right:"end", bottom:"end"}[a.edge];
      requireValue(place, "Unknown alignment.");
      const angle = degrees(layer.style.rotate);
      const offset = axis === "x" ? alignedOffset(place, inner.innerWidth, own.width, own.height, angle)
        : alignedOffset(place, inner.innerHeight, own.height, own.width, angle);
      update(l => ({ ...l, [axis]: offset }));
      break;
    }
    case "flow": {
      requireValue(layer.kind === "Frame" && ["free","grid","vertical","horizontal"].includes(a.mode), "Choose a frame and flow.");
      requireValue(a.columns == null || (a.mode === "grid" && a.columns >= 1 && a.columns <= 64), "Grid supports 1–64 columns.");
      const boxes = a.mode === "free" && usesFlow(layer) ? measure() : null;
      doc = switchFlow(doc, layer.id, a.mode, id => {
        const box = boxes?.get(id);
        return box && { x: box.x, y: box.y, w: box.width, h: box.height };
      });
      if (a.columns != null) style({ gridTemplateColumns: columnsValue(a.columns) });
      break;
    }
    case "padding": {
      requireValue(layer.kind === "Frame" && usesFlow(layer), "Choose an auto-layout frame.");
      const sides = { all: [0,1,2,3], horizontal: [1,3], vertical: [0,2], top: [0], right: [1], bottom: [2], left: [3] };
      requireValue(Object.hasOwn(sides, a.side), "Unknown padding side.");
      style(paddingPatch(layer.style, doc.tokens, sides[a.side], lengthField(a.value, "padding-left", "Spacing", doc.tokens)));
      break;
    }
    case "gap": {
      const flow = flowOf(layer.style), main = flow === "horizontal" ? 1 : 0;
      requireValue(layer.kind === "Frame" && usesFlow(layer), "Choose an auto-layout frame.");
      requireValue(["row","column","main"].includes(a.axis) && !(a.axis === "main" && flow === "grid"), "Choose a visible gap axis.");
      const axis = a.axis === "main" ? main : a.axis === "row" ? 0 : 1;
      const wraps = layer.style.flexWrap && layer.style.flexWrap !== "nowrap";
      requireValue(flow === "grid" || wraps || axis === main, "Enable wrapping to set the cross-axis gap.");
      requireValue(a.value.toLowerCase() !== "auto" || (flow !== "grid" && axis === main), "Auto gap requires the main flex axis.");
      const value = a.value.toLowerCase() === "auto" ? "auto" : lengthField(a.value, "column-gap", "Spacing", doc.tokens);
      const along = flow === "horizontal" ? "width" : "height";
      // A frame that hugs has no room to share out. Figma fixes its size when Gap turns to Auto.
      const px = value === "auto" && sizingOf(layer, along, parent && flowOf(parent.style)) === "hug" ? measure().get(layer.id)[along] : undefined;
      style({ ...gapPatch(layer.style, doc.tokens, axis, value), ...(px !== undefined && { [along]: widthFor(px) }) });
      break;
    }
    case "layout-align":
      requireValue(layer.kind === "Frame" && usesFlow(layer) && [a.horizontal,a.vertical].every(p => ["start","center","end"].includes(p)), "Choose a flow frame and a pad position.");
      style(padPatch(layer.style, flowOf(layer.style), a.horizontal, a.vertical));
      break;
    case "sizing": {
      const parentFlow = parent && flowOf(parent.style);
      requireValue(["width","height"].includes(a.axis), "Choose width or height.");
      const canHug = sizingOf(layer,a.axis,parentFlow) === "hug" || ["Text","React"].includes(layer.kind) || (layer.kind === "Frame" && usesFlow(layer));
      requireValue(a.mode === "fixed" || (a.mode === "hug" && canHug) || (a.mode === "fill" && parentFlow === "grid" && !layer.path), "Sizing mode unavailable for this layer.");
      const px = a.mode === "fixed" ? measure().get(layer.id)[a.axis] : undefined;
      update(l => withSizing(l, a.axis, a.mode, px));
      break;
    }
    case "radius":
      requireValue(!layer.path, "Corner radius is unavailable on a Vector.");
      update(l => {
        const style = { ...l.style, borderRadius: lengthField(a.value, "border-radius", "Radius", doc.tokens) };
        for (const corner of ["TopLeft","TopRight","BottomLeft","BottomRight"]) delete style["border"+corner+"Radius"];
        return { ...l, style };
      });
      break;
    case "colors": case "color-opacity": case "replace-color": {
      const children = new Map();
      for (const l of doc.elements) {
        if (!children.has(l.parent)) children.set(l.parent, []);
        children.get(l.parent).push(l);
      }
      const { ids, entries } = selectionPaint(children, layer);
      if (a.op === "colors") return { data: entries.map(({key,value,uses}) => ({key,value,uses})) };
      const old = a.old ?? a.color;
      const match = entries.find(e => e.key === (old.startsWith("@") ? old : colorKey(old)));
      if (!match) return { data: { id: layer.id } };
      const next = a.op === "color-opacity" ? alpha(match.value, a.percent, doc.tokens) : a.new;
      const validColor = next.startsWith("@")
        ? doc.tokens.some(t => t.kind === "Color" && "@" + t.id === next)
        : localCssValue(next) && CSS.supports("color", next);
      requireValue(validColor, "Choose a CSS color or an existing Color token.");
      doc = replacePaint(doc, ids, match.raws, next);
      break;
    }
  }
  return { doc, data: { id: layer.id } };
}

function runSound(raw, command, input, unmeasured) {
  const doc = readDocument(raw);
  const one = (doc, command, input) => {
    const locked = lockedIn(doc, command);
    return withLocks(locked, applyHeld(doc, command, input, null, unmeasured === true));
  };
  if (command.group !== "batch") return reply(raw, one(doc, command, input));
  const edits = batch(doc, command.args, JSON.parse(input));
  let step = edits.next();
  while (!step.done) {
    const { doc, command, input } = step.value;
    let outcome;
    try {
      outcome = one(doc, command, input);
    } catch (error) {
      if (error instanceof NeedsBoard) throw error;
      step = edits.throw(error);
      continue;
    }
    step = edits.next(outcome);
  }
  return reply(raw, step.value);
}

const adds = ({ group, args }) => group === "layer" && ["duplicate", "html", "media"].includes(args.op);

/** Weighing the document costs as much as saving it, so small additions wait for the last one. */
async function renderBatch(doc, args, inputs, board, location) {
  const last = args.edits.findLastIndex(({ command }) => adds(command));
  const edits = batch(doc, args, inputs);
  let step = edits.next(), added = 0;
  while (!step.done) {
    const { doc, command, input, index } = step.value;
    let outcome;
    try {
      const before = new Set(doc.elements);
      outcome = await renderEdit(doc, command, input, board);
      if (adds(command)) {
        added += JSON.stringify(outcome.doc.elements.filter(l => !before.has(l))).length;
        if (index === last || added > 1 << 20) {
          await checkCanvasImportSize(outcome.doc, location, true);
          added = 0;
        }
      }
    } catch (error) {
      step = edits.throw(error);
      continue;
    }
    step = edits.next(outcome);
  }
  return step.value;
}

async function renderEdit(doc, command, input, board) {
  const locked = lockedIn(doc, command);
  return withLocks(locked, await renderOne(doc, command, input, board));
}

async function renderOne(doc, command, input, board) {
  const { group, args } = command;
  // measureExport reads synchronously, so its first layout must already have the app's webfonts.
  const geometry = ["styles", "export-svg"].includes(group) || ["measure", "align", "sizing", "flow", "gap", "media", "group", "frame"].includes(args.op) || (args.op === "parent" && args.x == null)
    || textsSized(doc, command).length > 0;
  if (geometry) await loadBoardFonts(doc);
  if (group === "layer" && args.op === "html") return { doc, data: { ids: importHtml(doc, args) } };
  if (group === "layer" && args.op === "media") {
    const bytes = Uint8Array.fromBase64(input);
    const file = new File([bytes], args.path.split(/[\\/]/).pop());
    const { layers, root, dropped } = await importMedia(file, args.page, args.parent);
    const layer = layers.find(l => l.id === root);
    const parent = args.parent && selected(doc, args.parent);
    const box = parent && measureHeadless(doc, parent, board, "border").get(parent.id);
    const width = box?.width ?? board.clientWidth, height = box?.height ?? board.clientHeight;
    fitMedia(layer, box?.innerWidth ?? width, box?.innerHeight ?? height);
    layer.x = args.x ?? (width - parseFloat(layer.style.width)) / 2;
    layer.y = args.y ?? (height - parseFloat(layer.style.height)) / 2;
    doc.elements.push(...layers);
    return { doc, data: { id: root, layers: layers.map(l => l.id), dropped } };
  }
  return applyHeld(doc, command, input, board);
}

/**
 * What a command does to a canvas the layers list damaged: the same as to its repaired version, with
 * the repairs in its reply. A sound canvas never gets here, so it is read once, and an edit refused
 * for the same reason is thrown again.
 */
function retry(error, raw, attempt) {
  if (!maybeLayerDamage(error)) throw error;
  const { doc, repairs } = openDocument(raw);
  if (!repairs.length) throw error;
  const said = reply => typeof reply === "string" ? '{"repaired":' + jsonText(repairs) + "," + reply.slice(1) : { ...reply, repaired: wellFormed(repairs) };
  const reply = attempt(JSON.stringify(doc));
  return reply instanceof Promise ? reply.then(said) : said(reply);
}

/** Answers `measure` alone where an edit needs the board, for the server to ask `render` instead. */
export const run = (raw, command, input) => runCommand(raw, JSON.parse(command), input);

function runCommand(raw, ...rest) {
  try {
    try {
      return runSound(raw, ...rest);
    } catch (error) {
      return retry(error, raw, sound => runSound(sound, ...rest));
    }
  } catch (error) {
    if (error instanceof NeedsBoard) return JSON.stringify({ data: null, measure: true });
    throw readable(error);
  }
}

/** `run` where there is no browser to ask: a rotated text is edited all the same, and turns about its new center. */
export const runUnmeasured = (raw, command, input) => runCommand(raw, JSON.parse(command), input, true);

// An earlier edit can create or rotate the text, so choose by command before reading the canvas.
export function runInChromium(raw, command, input, ...board) {
  const parsed = JSON.parse(command);
  const measure = parsed.group === "batch" ? parsed.args.edits.some(edit => textTargets(edit.command)) : textTargets(parsed);
  return measure ? renderCommand(raw, parsed, input, ...board) : runCommand(raw, parsed, input);
}

export const render = (raw, command, ...rest) => renderCommand(raw, JSON.parse(command), ...rest);

async function renderCommand(raw, ...rest) {
  try {
    try {
      return await renderSound(raw, ...rest);
    } catch (error) {
      return await retry(error, raw, sound => renderSound(sound, ...rest));
    }
  } catch (error) {
    throw readable(error);
  }
}

async function renderSound(raw, command, input, size, location, font) {
  const doc = readDocument(raw);
  const { group, args } = command;
  const fonts = document.createElement("style");
  fonts.textContent = sansFaces + legacySansFaces + monoFaces;
  document.head.append(fonts);
  const board = document.createElement("div");
  board.style.font = font ?? '13px/1.5 "Carbon Sans Variable", sans-serif';
  requireValue(board.style.font, "Invalid board font shorthand.");
  board.style.fontSynthesis = "none";
  board.style.textRendering = "optimizeLegibility";
  Object.assign(board.style, { width: size[0]+"px", height: size[1]+"px", position: "relative" });
  document.body.append(board);
  if (group === "screenshot" || group === "export") {
    await loadBoardFonts(doc);
    return globalThis.CanvasCapture.prepare(doc, board, group, args);
  }
  if (group === "batch") return reply(raw, await renderBatch(doc, args, JSON.parse(input), board, location));
  const outcome = await renderEdit(doc, command, input, board);
  if (adds(command)) await checkCanvasImportSize(outcome.doc, location, true);
  return reply(raw, outcome);
}

async function loadBoardFonts(doc) {
  const text = new Set(" M");
  for (const layer of doc.elements) {
    if (layer.kind === "Text") for (const char of layer.text) text.add(char);
  }
  const sample = Array.from(text).join("");
  await Promise.all(["Carbon Sans Variable", "Geist Variable", "Geist Mono Variable"].map(family => document.fonts.load('16px "' + family + '"', sample)));
}
