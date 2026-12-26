import { segments, gradientStops } from "./textRuns.js";
import { exportBoxes } from "./svgLayout.js";
import { resolve } from "./model.js";
import { pathFill } from "./vectorNetwork.js";
import { boxShape, ringPath, savedStrokes, strokePlan } from "./svgStrokes.js";

const escape = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c],
  );
const attrs = (fields) =>
  Object.entries(fields)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => " " + k + '="' + escape(v) + '"')
    .join("");
const element = (tag, fields, body) =>
  "<" + tag + attrs(fields) + (body === undefined ? "/>" : ">" + body + "</" + tag + ">");
function textLines(layer, defs, wraps = []) {
  const lines = [""];
  // A soft hyphen shows only where the text breaks, and an SVG never shows one.
  const shown = wraps.reduce((text, at) => (text[at - 1] === "\u00ad" ? text.slice(0, at - 1) + "-" + text.slice(at) : text), layer.text);
  for (const {start, end, text, style} of segments({ ...layer, text: shown })) {
    const attrs = Object.fromEntries(Object.entries(style ?? {}).map(([key, value]) => [
      key === "color" ? "fill" : key.replace(/[A-Z]/g, c => "-" + c.toLowerCase()), value,
    ]));
    // Browsers read this one from a style alone.
    if (style?.textTransform) {
      attrs.style = "text-transform:" + style.textTransform;
      delete attrs["text-transform"];
    }
    const stroke = /^(\S+)\s+(.+)$/.exec(style?.WebkitTextStroke ?? "");
    if (stroke) {
      attrs["stroke-width"] = stroke[1];
      attrs.stroke = stroke[2];
    }
    if (style?.backgroundImage) {
      const id = "gradient" + defs.length;
      const [start, end] = gradientStops(style.backgroundImage);
      defs.push(element("linearGradient", {id}, element("stop", {offset: "0%", "stop-color": start}) +
        element("stop", {offset: "100%", "stop-color": end})));
      attrs.fill = "url(#" + id + ")";
      delete attrs["background-image"];
    }
    const cuts = [start, ...wraps.filter(at => at >= start && at < end), end];
    const wrapped = cuts.slice(1).map((cut, i) => text.slice(cuts[i] - start, cut - start)).join("\n");
    wrapped.split("\n").forEach((line, i) => {
      if (i) lines.push("");
      lines[lines.length-1] += style && line ? element("tspan", attrs, escape(line)) : escape(line);
    });
  }
  return lines.map((line, i) => element("tspan", {x: 0, dy: i ? "1.2em" : "1em"}, line)).join("");
}
function degrees(s) {
  const n = parseFloat(s) || 0;
  return n * (s?.endsWith("turn") ? 360 : s?.endsWith("grad") ? 0.9 : s?.endsWith("rad") ? 180 / Math.PI : 1);
}
function shadowRoom({ x, y, blur }, width, height) {
  const [dx, dy, soft] = [x, y, blur].map((v) => parseFloat(v) || 0);
  const left = Math.min(0, dx - 1.5 * soft), top = Math.min(0, dy - 1.5 * soft);
  return { x: left, y: top, width: Math.max(width, width + dx + 1.5 * soft) - left, height: Math.max(height, height + dy + 1.5 * soft) - top };
}
export function vectorStrokeOutset(layer, tokens) {
  const stroke = layer.path && layer.effects.find(effect => effect.enabled && effect.kind === "Stroke");
  return stroke ? (parseFloat(resolve(stroke.fields.width, tokens)) || 0) / 2 : 0;
}

/** Places a gradient's stops, made for `area`, on the line it takes across the larger box `onto`. */
function movedStops(stops, area, onto, along) {
  if (!onto) return stops;
  const { from, length } = along(area), whole = along(onto);
  return stops.map(([at, color]) => {
    const n = parseFloat(at) / (at.endsWith("%") ? 100 : length);
    return [decimal(((from - whole.from + n * length) / whole.length) * 100) + "%", color];
  });
}

const decimal = (n) => Number(n.toFixed(3)) || 0;
const compose = ([a, b, c, d, e, f], [g, h, i, j, k, l]) =>
  [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
/** The room a box takes once moved by a matrix, as left, top, right and bottom. */
function extent([a, b, c, d, e, f], { x, y, width, height }) {
  const points = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]].map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
  const [xs, ys] = [0, 1].map((axis) => points.map((p) => p[axis]));
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
const overlap = (a, b) => b ? [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])] : a;

/** `warnings` is a Set that takes a sentence for each thing the SVG shows differently. */
export function exportSvg(doc, layerId, measured, warnings = new Set()) {
  const root = doc.elements.find((l) => l.id === layerId);
  if (!root) throw Error("Unknown layer.");
  const defs = [],
    children = new Map();
  for (const l of doc.elements) {
    if (!children.has(l.parent)) children.set(l.parent, []);
    children.get(l.parent).push(l);
  }
  const resolved = (fields) =>
    Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, resolve(v, doc.tokens)]));
  const rootStyle = resolved(root.style);
  const boxes = measured ?? exportBoxes(doc, root, children, value => resolve(value, doc.tokens));
  const reaches = [];
  function draw(layer, within = { matrix: [1, 0, 0, 1, 0, 0] }) {
    const box = boxes.get(layer.id);
    const style = resolved(layer.style);
    const { width: w, height: h } = box;
    const effect = (k) => layer.effects.find((e) => e.enabled && e.kind === k);
    const fill = effect("Fill"),
      f = resolved(fill?.fields ?? {}),
      s = resolved(effect("Stroke")?.fields ?? {});
    const lined = !layer.path && layer.effects.some((e) => e.enabled && ["Border", "Outline"].includes(e.kind));
    const plan = lined ? strokePlan(box.strokes ?? savedStrokes(layer, value => resolve(value, doc.tokens), box), box) : null;
    // CSS sizes a gradient and an image to the box inside the border, where a text's own content starts too.
    const area = plan ? { ...plan.padding, ...(layer.kind === "Text" && { x: 0, y: 0 }) } : { x: 0, y: 0, width: w, height: h };
    const onto = plan?.bordered && plan.hides && layer.kind !== "Text" ? plan.fillOn : undefined;
    let paint = f.color ?? "none";
    if (["Linear", "Radial"].includes(f.type)) {
      const id = "gradient" + defs.length;
      let stops = [
        [f.startAt || "0%", f.color],
        ...(fill.stops ?? []).map((stop) => [stop.at, resolve(stop.color, doc.tokens)]),
        [f.endAt || "100%", f.end],
      ];
      const angle = (degrees(f.angle) * Math.PI) / 180,
        dx = Math.sin(angle),
        dy = -Math.cos(angle),
        reach = ({ width, height }) => Math.abs(dx) * width + Math.abs(dy) * height;
      const line = onto ?? area, len = reach(line);
      let radial;
      if (f.type === "Linear") {
        stops = movedStops(stops, area, onto, (box) =>
          ({ from: dx * (box.x + box.width / 2) + dy * (box.y + box.height / 2) - reach(box) / 2, length: reach(box) }));
      } else if (plan) {
        // An import fits the gradient to the whole shape, so the stops carry the difference in size.
        const share = onto ? Math.sqrt((area.width * area.height) / (onto.width * onto.height)) || 1 : 1;
        stops = movedStops(stops, area, onto, () => ({ from: 0, length: 1 })).map(([at, color]) => [decimal(parseFloat(at) * share) + "%", color]);
        const scale = [area.width, area.height].map((n) => decimal((n * Math.SQRT1_2) / share));
        radial = { gradientUnits: "userSpaceOnUse", cx: 0, cy: 0, r: 1,
          gradientTransform: `translate(${decimal(area.x + area.width / 2)} ${decimal(area.y + area.height / 2)}) scale(${scale.join(" ")})` };
      }
      defs.push(
        element(
          f.type === "Linear" ? "linearGradient" : "radialGradient",
          {
            id,
            ...(f.type === "Linear" && {
              gradientUnits: "userSpaceOnUse",
              x1: line.x + (line.width - len * dx) / 2,
              y1: line.y + (line.height - len * dy) / 2,
              x2: line.x + (line.width + len * dx) / 2,
              y2: line.y + (line.height + len * dy) / 2,
            }),
            ...radial,
          },
          stops.map(([offset, color]) => element("stop", { offset, "stop-color": color })).join(""),
        ),
      );
      paint = "url(#" + id + ")";
    }
    if (f.type === "Image" && f.image) {
      const id = "image" + defs.length;
      const fit = f.fit === "cover" ? "xMidYMid slice" : f.fit === "100% 100%" ? "none" : "xMidYMid meet";
      defs.push(element("pattern", { id, width: w, height: h, patternUnits: "userSpaceOnUse" },
        element("image", { x: area.x || undefined, y: area.y || undefined, width: area.width, height: area.height, href: f.image, preserveAspectRatio: fit })));
      paint = "url(#" + id + ")";
    }
    const angle = degrees(style.rotate);
    const [sx, sy] = (style.scale ?? "1 1").split(" ").map(Number);
    const common = {
      transform:
        (layer === root ? "" : `translate(${box.x} ${box.y})`) +
        (angle ? ` rotate(${angle} ${w / 2} ${h / 2})` : "") +
        (style.scale ? ` translate(${sx < 0 ? w : 0} ${sy < 0 ? h : 0}) scale(${sx} ${sy})` : ""),
      visibility: style.visibility,
      opacity: style.opacity,
    };
    let matrix = compose(within.matrix, [1, 0, 0, 1, layer === root ? 0 : box.x, layer === root ? 0 : box.y]);
    if (angle) {
      const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
      matrix = compose(matrix, [cos, sin, -sin, cos, (w - cos * w + sin * h) / 2, (h - sin * w - cos * h) / 2]);
    }
    if (style.scale) matrix = compose(matrix, [sx, 0, 0, sy, sx < 0 ? w : 0, sy < 0 ? h : 0]);
    const hidden = ["hidden", "collapse"].includes(style.visibility ?? (within.hidden ? "hidden" : "visible"));
    if (plan && !hidden) for (const box of plan.reaches) reaches.push(overlap(extent(matrix, box), within.clip));
    const clips = style.overflow === "hidden";
    const inside = { matrix, hidden, clip: clips ? overlap(extent(matrix, area), within.clip) : within.clip };
    const shadow = effect("Shadow");
    if (shadow) {
      const id = "shadow" + defs.length,
        sh = resolved(shadow.fields);
      defs.push(
        element(
          "filter",
          // The default room leaves out strokes, and would cut a wide one.
          plan ? { id, filterUnits: "userSpaceOnUse", ...shadowRoom(sh, w, h) } : { id },
          element("feDropShadow", {
            dx: parseFloat(sh.x),
            dy: parseFloat(sh.y),
            stdDeviation: parseFloat(sh.blur) / 2,
            "flood-color": sh.color,
          }),
        ),
      );
      common.filter = "url(#" + id + ")";
    }
    const fillAttrs = { fill: paint, "fill-opacity": f.opacity };
    if (plan) return drawLined(layer, box, plan, { style, fill, f, fillAttrs, common, area, inside });
    if (layer.path) {
      const strokeAttrs = {
        stroke: s.color,
        "stroke-width": s.width,
        "stroke-linecap": s.cap,
        "stroke-linejoin": s.join,
        "stroke-dasharray": s.dash,
      };
      const filled = pathFill(layer.path);
      if (filled.d === layer.path.d)
        return element("path", { ...common, ...fillAttrs, d: filled.d, "fill-rule": filled.rule, ...strokeAttrs });
      // A network fills its regions, which need not follow the stroked path.
      return element(
        "g",
        common,
        (filled.d ? element("path", { ...fillAttrs, d: filled.d, "fill-rule": filled.rule }) : "") +
          element("path", { d: layer.path.d, fill: "none", ...strokeAttrs }),
      );
    }
    const rect = {
      width: w,
      height: h,
      rx: parseFloat(style.borderRadius) || 0,
    };
    if (layer.kind === "Video") {
      if (!layer.poster) throw Error("This video has no still preview to export.");
      return element("image", { ...common, width: w, height: h, href: layer.poster });
    }
    // A component only exists while its frame runs, so export keeps its box and paint.
    if (layer.kind === "React") return element("rect", { ...common, ...fillAttrs, ...rect });
    if (layer.kind === "Rectangle") return element("rect", { ...common, ...fillAttrs, ...rect });
    if (layer.kind === "Text")
      return element(
        "text",
        {
          ...common,
          ...fillAttrs,
          "xml:space": "preserve",
          "font-family": style.fontFamily,
          "font-size": style.fontSize,
          "font-weight": style.fontWeight,
        },
        textLines(layer, defs, box.wraps),
      );
    let contents = (children.get(layer.id) ?? []).map(child => draw(child, inside)).join("");
    if (style.overflow === "hidden") {
      const id = "clip" + defs.length;
      defs.push(element("clipPath", { id }, element("rect", rect)));
      contents = element("g", { "clip-path": "url(#" + id + ")" }, contents);
    }
    return element("g", common, (fill ? element("rect", { ...fillAttrs, ...rect }) : "") + contents);
  }
  /** A layer with a border or an outline, whose fill, border and outline can each need a shape. */
  function drawLined(layer, box, plan, { style, fill, f, fillAttrs, common, area, inside }) {
    if (plan.dashed && box.strokes?.webkit) warnings.add("Dashes and dots are spaced as in a PNG export, which differs from this board");
    else if (plan.uneven) warnings.add("Dashes around rounded corners can shift where the sides differ in width");
    if (common.filter && !fill && layer.kind !== "Video") warnings.add("The shadow of a layer with no fill is drawn from its border alone");
    if (plan.closed && box.strokes?.webkit) warnings.add("Outlines moved in past the middle are drawn as in a PNG export, which differs from this board");
    if (plan.automatic) warnings.add("Automatic outlines are drawn solid");
    const parts = [];
    const { padding } = plan, translate = padding.x || padding.y ? `translate(${padding.x} ${padding.y})` : undefined;
    const cut = plan.bordered && !plan.hides;
    if (layer.kind === "Text") {
      parts.push(["text", { transform: translate, ...fillAttrs, "xml:space": "preserve", "font-family": style.fontFamily,
        "font-size": style.fontSize, "font-weight": style.fontWeight }, textLines(layer, defs, box.wraps)]);
    } else if (layer.kind === "Video") {
      if (!layer.poster) throw Error("This video has no still preview to export.");
      parts.push(["image", { x: padding.x || undefined, y: padding.y || undefined, width: area.width, height: area.height, href: layer.poster }]);
    } else if (plan.stroke || fill) {
      const shapeOf = (shape, attributes) => {
        const [tag, size] = boxShape(shape);
        parts.push([tag, { ...size, ...attributes }]);
      };
      const paint = fill ? fillAttrs : { fill: "none" };
      if (cut && f.type === "Image" && f.fit === "cover") warnings.add("Image fills stop at the inner edge of a see-through border");
      if (cut && ["Linear", "Radial"].includes(f.type)) {
        // CSS repeats a gradient under the border. A plain shape carries the rest, since an import skips patterns.
        shapeOf(padding, paint);
        const id = "tile" + defs.length, { x, y, width, height } = padding;
        defs.push(element("pattern", { id, x, y, width, height, patternUnits: "userSpaceOnUse" },
          element("rect", { x, y, width, height, fill: paint.fill, transform: `translate(${-x} ${-y})` })));
        parts.push(["path", { d: ringPath(plan.fillOn, padding), ...paint, fill: "url(#" + id + ")", "fill-rule": "evenodd" }]);
      } else shapeOf(plan.fillOn, { ...paint, ...plan.stroke });
    }
    if (["Text", "Video"].includes(layer.kind) && plan.stroke) {
      const [tag, size] = boxShape(plan.fillOn);
      parts.push([tag, { ...size, fill: "none", ...plan.stroke }]);
    }
    parts.push(...plan.border);
    let contents = (children.get(layer.id) ?? []).map(child => draw(child, inside)).join("");
    if (contents && style.overflow === "hidden") {
      const id = "clip" + defs.length;
      defs.push(element("clipPath", { id }, element(...boxShape(padding))));
      contents = element("g", { "clip-path": "url(#" + id + ")" }, contents);
    }
    const total = parts.length + plan.outline.length;
    // A shadow is the box's, so an outline that is alone here must not take its filter.
    if (total === 1 && !contents && (parts.length || !common.filter)) {
      const [tag, attributes, body] = [...parts, ...plan.outline][0];
      return element(tag, { ...common, ...attributes, transform: [common.transform, attributes.transform].filter(Boolean).join(" ") }, body);
    }
    const { filter, ...rest } = common, draws = (list) => list.map((part) => element(...part)).join("");
    // On the board a shadow is the box's alone, not its outline's or its children's.
    const own = filter && parts.length ? element("g", { filter }, draws(parts)) : draws(parts);
    return element("g", rest, own + draws(plan.outline) + contents);
  }
  const body = draw(root);
  const { width: w, height: h } = boxes.get(root.id);
  const angle = (degrees(rootStyle.rotate) * Math.PI) / 180;
  const bleed = 2 * vectorStrokeOutset(root, doc.tokens);
  let width = Math.abs(Math.cos(angle)) * w + Math.abs(Math.sin(angle)) * h + bleed;
  let height = Math.abs(Math.sin(angle)) * w + Math.abs(Math.cos(angle)) * h + bleed;
  let x = (w - width) / 2, y = (h - height) / 2;
  // As in Figma, the picture grows to hold an outline that reaches past the layer's edge.
  for (const [left, top, right, bottom] of reaches) {
    if (!(right > left && bottom > top) || (left >= x - 1e-3 && top >= y - 1e-3 && right <= x + width + 1e-3 && bottom <= y + height + 1e-3)) continue;
    const [x0, y0] = [Math.min(x, left), Math.min(y, top)];
    [width, height] = [decimal(Math.max(x + width, right) - x0), decimal(Math.max(y + height, bottom) - y0)];
    [x, y] = [decimal(x0), decimal(y0)];
  }
  return element(
    "svg",
    {
      xmlns: "http://www.w3.org/2000/svg",
      width,
      height,
      viewBox: `${x} ${y} ${width} ${height}`,
    },
    (defs.length ? element("defs", {}, defs.join("")) : "") + body,
  );
}
