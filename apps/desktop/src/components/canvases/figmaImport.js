import { newEffect, newLayer, uid } from "./model.js";
import { normalizePath, rebasePath } from "./vectorPath.js";

const px = (value) => (value ?? 0) + "px";
const channel = (value) =>
  Math.round(Math.max(0, Math.min(1, value)) * 255)
    .toString(16)
    .padStart(2, "0");
const color = ({ r, g, b, a = 1 }) => "#" + [r, g, b, a].map(channel).join("");
const alignment = {
  MIN: "flex-start",
  CENTER: "center",
  MAX: "flex-end",
  SPACE_BETWEEN: "space-between",
  BASELINE: "baseline",
};

const sideNames = ["Top", "Right", "Bottom", "Left"];
const shown = (item) => item.visible !== false;
const paddings = (n) => [n.paddingTop, n.paddingRight, n.paddingBottom, n.paddingLeft].map((v) => v ?? 0);
const childBoxes = (n) => (n.children ?? []).filter(shown).map((child) => child.absoluteBoundingBox).filter(Boolean);
const strokedOutward = (n) => !!n.strokes?.some(shown) && (n.strokeAlign ?? "INSIDE") !== "INSIDE";

function strokeWidths(n) {
  const each = n.individualStrokeWeights;
  return each ? [each.top, each.right, each.bottom, each.left].map((w) => w ?? 0) : Array(4).fill(n.strokeWeight ?? 1);
}

/** Whether a child reaches into the band of this width along the inside of the frame's edge. */
function reachesEdge(n, box, band) {
  return childBoxes(n).some((c) => c.x < box.x + band || c.y < box.y + band ||
    c.x + c.width > box.x + box.width - band || c.y + c.height > box.y + box.height - band);
}

/**
 * How far off, for each child, an auto layout frame's places and hugging size are from what these paddings
 * would make. Texts a fraction wider than their slots add up over a row, so a total is shared out.
 */
function layoutError(n, box, hugs, [top, right, bottom, left]) {
  const boxes = childBoxes(n);
  if (!boxes.length || n.layoutWrap === "WRAP") return 0;
  const across = { pos: "x", size: "width", start: left, end: right, hugs: hugs.width && !n.minWidth && !n.maxWidth },
    down = { pos: "y", size: "height", start: top, end: bottom, hugs: hugs.height && !n.minHeight && !n.maxHeight };
  const [main, cross] = n.layoutMode === "HORIZONTAL" ? [across, down] : [down, across];
  const lead = (align, free) => (align === "CENTER" ? free / 2 : align === "MAX" ? free : 0);
  const room = (axis) => box[axis.size] - axis.start - axis.end;
  let gap = n.itemSpacing ?? 0;
  const free = room(main) - boxes.reduce((sum, c) => sum + c[main.size], gap * (boxes.length - 1));
  if (n.primaryAxisAlignItems === "SPACE_BETWEEN" && boxes.length > 1) gap = Math.max(0, gap + free / (boxes.length - 1));
  let at = box[main.pos] + main.start + lead(n.primaryAxisAlignItems, free),
    error = main.hugs ? Math.abs(free) / boxes.length : 0;
  // A baseline row's height and places come from its texts' baselines, which the file doesn't give.
  const baseline = n.counterAxisAlignItems === "BASELINE";
  if (cross.hugs && !baseline) error = Math.max(error, Math.abs(room(cross) - Math.max(...boxes.map((c) => c[cross.size]))));
  for (const [i, c] of boxes.entries()) {
    const packed = i === 0 && lead(n.primaryAxisAlignItems, 1);
    error = Math.max(error, Math.abs(c[main.pos] - at) / (packed ? boxes.length : 1));
    at = c[main.pos] + c[main.size] + gap;
    if (baseline) continue;
    const side = box[cross.pos] + cross.start + lead(n.counterAxisAlignItems, room(cross) - c[cross.size]);
    error = Math.max(error, Math.abs(c[cross.pos] - side));
  }
  return error;
}

/**
 * How a "space between" frame's gap and alignment are written, and whether its hugging main axis is
 * fixed. Figma keeps the number set before Auto in `itemSpacing` and draws no minimum from it.
 */
function autoSpacing(n, box, hugs, insets) {
  const row = n.layoutMode === "HORIZONTAL";
  const [pos, size, start, end] = row ? ["x", "width", insets[3], insets[1]] : ["y", "height", insets[0], insets[2]];
  const boxes = childBoxes(n), between = boxes.length - 1, plain = Math.max(0, n.itemSpacing ?? 0);
  if (n.layoutWrap === "WRAP") {
    const across = px(n.counterAxisSpacing);
    return { gap: across === "0px" ? across : row ? across + " 0px" : "0px " + across };
  }
  if (!between) {
    // Older auto layout centers an only child, and the updated one starts with it.
    const [child] = boxes, off = child[pos] - box[pos] - start, free = box[size] - start - end - child[size];
    return Math.abs(free) > 1 && Math.abs(off - free / 2) < Math.abs(off) ? { gap: px(plain), centered: true } : { gap: "0px" };
  }
  if (!hugs || between < 0) return { gap: "0px" };
  // Hugging leaves no room to share, so children that stand apart have the plain gap, or a minimum size's room.
  const last = boxes[between];
  const room = last[pos] + last[size] - boxes[0][pos] - boxes.reduce((sum, c) => sum + c[size], 0);
  const miss = (gap) => Math.abs(room - gap * between);
  const gap = miss(plain) < miss(0) ? plain : 0;
  // Texts can be a fraction wider than their slots, which adds up over a row.
  const texts = (row ? n.minWidth : n.minHeight) ? 0 : n.children.filter((child) => shown(child) && child.type === "TEXT").length;
  return miss(gap) <= 1 + texts / 2 ? { gap: px(gap) } : { gap: "0px", fixed: true };
}

/**
 * The paddings that keep the children still once a border of these widths takes its room, and the
 * hugging axes that must be `measured` for it, or null where nothing does.
 */
function insideBorder(n, box, border, padding, hugs) {
  const left = padding.map((p, i) => p - border[i]),
    measured = [];
  for (const [axis, start, end] of [["width", 3, 1], ["height", 0, 2]]) {
    if (!hugs) left[start] = left[end] = 0;
    else if (left[start] < 0 || left[end] < 0) {
      const main = (axis === "width") === (n.layoutMode === "HORIZONTAL");
      const align = (main ? n.primaryAxisAlignItems : n.counterAxisAlignItems) ?? "MIN";
      if (n.layoutWrap === "WRAP") return null;
      if (hugs[axis]) measured.push(axis);
      // Only the difference between the two sides moves a centred child.
      if (align === "CENTER") {
        const more = left[start] - left[end];
        left[start] = Math.max(0, more);
        left[end] = Math.max(0, -more);
      } else if (align === "MIN" && left[start] >= 0) left[end] = 0;
      else if (align === "MAX" && left[end] >= 0) left[start] = 0;
      else return null;
    }
    const taken = border[start] + border[end] + left[start] + left[end];
    if ((!hugs?.[axis] || measured.includes(axis)) && taken > box[axis]) return null;
  }
  return { padding: left, measured };
}

/**
 * How to draw the stroke of a box so that nothing inside moves: a Figma stroke takes no room and a
 * Border does. `hugs` says which axes of an auto layout hug, and is absent without one. Answers the
 * effect's kind, its width or one for each side, the `border` it takes from the children, the paddings
 * left, the axes `measured` instead of hugging, and `still` where the auto layout can't be kept.
 */
function boxStroke(n, box, hugs) {
  const none = [0, 0, 0, 0];
  let padding = hugs ? paddings(n) : none, still = false;
  const painted = !!n.strokes?.some(shown), widths = painted ? strokeWidths(n) : none;
  const align = n.strokeAlign ?? "INSIDE";
  if (hugs) {
    // The frame says whether its inside stroke counts. Figma's updated auto layout counts no others, but
    // a file from before it may, a child's too, and nothing says which it is, so the places decide.
    const included = !!n.strokesIncludedInLayout, outward = strokedOutward(n);
    const shares = !painted || !included ? [0] : outward ? [0, 0.5, 1] : [1];
    const [best, error] = shares
      .map((share) => padding.map((p, i) => p + widths[i] * share))
      .map((p) => [p, layoutError(n, box, hugs, p)])
      .reduce((a, b) => (b[1] < a[1] - 0.01 ? b : a));
    padding = best;
    still = included && error > 0.5 &&
      (outward || !!n.children?.some((child) => shown(child) && strokedOutward(child)));
  }
  const even = widths.every((w) => w === widths[0]), [width] = widths;
  const outline = { kind: "Outline", parts: [{ width }], border: none, padding, measured: [], still };
  if (!n.strokes?.some((p) => shown(p) && p.type === "SOLID")) return outline;
  if (even && align === "OUTSIDE") return { ...outline, offset: 0 };
  if (even && align === "CENTER") {
    const covered = n.clipsContent && reachesEdge(n, box, width / 2);
    return {
      ...outline,
      offset: -width / 2,
      warning: covered && "Center strokes on clipped frames are drawn under the layers that reach them",
    };
  }
  const kept = still ? null : insideBorder(n, box, widths, padding, hugs);
  // Browsers round a border to whole device pixels, which would move the children by the rest.
  const rounded = !!n.children?.length && widths.some((w) => w % 1);
  // Clipping puts a Figma stroke over the children, as it does a Border. An Outline stays under them.
  if (even && (!kept || kept.measured.length || rounded) && !(n.clipsContent && reachesEdge(n, box, width)))
    return { ...outline, offset: -width };
  return {
    kind: "Border",
    parts: even ? [{ width }] : widths.map((w, i) => ({ width: w, side: sideNames[i] })).filter((part) => part.width),
    border: widths,
    padding: kept?.padding ?? padding,
    measured: kept?.measured ?? [],
    still: still || !kept,
    warning: align !== "INSIDE" && "Center and outside strokes that differ by side are drawn inside the layer",
  };
}

export function importFigma(
  { node, images = {}, variables = {} },
  { page, parent = null, x = 0, y = 0 },
) {
  const layers = [],
    tokens = [],
    warnings = new Set(),
    bindings = new Map();
  function bound(alias, kind, value) {
    if (Array.isArray(alias)) {
      if (alias.some((entry) => entry.id !== alias[0]?.id)) {
        warnings.add("Mixed variable bindings use their resolved values");
        return value;
      }
      alias = alias[0];
    }
    if (!alias) return value;
    const variable = variables[alias.id];
    if (!variable) {
      warnings.add("Unavailable variables use their resolved values");
      return value;
    }
    const key = JSON.stringify([alias.id, kind, value]);
    if (!bindings.has(key)) {
      const id = uid();
      tokens.push({ id, kind, name: variable.name, value });
      bindings.set(key, "@" + id);
    }
    return bindings.get(key);
  }
  function visit(n, parentId, origin) {
    if (n.visible === false) return;
    const box = n.absoluteBoundingBox;
    if (!box) {
      warnings.add("Skipped layer without bounds: " + n.name);
      return;
    }
    const outlined = !n.fillGeometry?.length && !!n.strokeGeometry?.length;
    const paths = outlined ? n.strokeGeometry : (n.fillGeometry ?? []);
    const kind =
      n.type === "TEXT"
        ? "Text"
        : Array.isArray(n.children)
          ? "Frame"
          : paths.length && n.type !== "RECTANGLE"
            ? "Vector"
            : "Rectangle";
    const layer = newLayer(kind, page, parentId, box.x - origin.x, box.y - origin.y);
    layers.push(layer);
    layer.name = n.name;
    const s = layer.style;
    Object.assign(s, {
      width: px(box.width),
      height: px(box.height),
      opacity: (n.opacity ?? 1) * 100 + "%",
      borderRadius: bound(n.boundVariables?.topLeftRadius, "Radius", px(n.cornerRadius)),
      overflow: n.clipsContent ? "hidden" : "visible",
    });
    if (n.rectangleCornerRadii) {
      const corners = ["TopLeft", "TopRight", "BottomRight", "BottomLeft"];
      corners.forEach((corner, i) => {
        const field = corner[0].toLowerCase() + corner.slice(1) + "Radius";
        s["border" + corner + "Radius"] = bound(
          n.boundVariables?.[field],
          "Radius",
          px(n.rectangleCornerRadii[i]),
        );
      });
    }
    if (kind === "Vector") {
      layer.path = {
        d: normalizePath(paths.map((p) => p.path).join(" ")),
        width: Math.max(1, n.size?.x ?? box.width),
        height: Math.max(1, n.size?.y ?? box.height),
        fillRule: paths[0].windingRule === "EVENODD" ? "evenodd" : "nonzero",
      };
      if (outlined) {
        const bounds = rebasePath(layer.path.d);
        layer.x += bounds.x;
        layer.y += bounds.y;
        Object.assign(layer.path, { d: bounds.d, width: bounds.width, height: bounds.height });
      }
      s.width = px(layer.path.width);
      s.height = px(layer.path.height);
    }
    const flow = n.layoutMode === "HORIZONTAL" || n.layoutMode === "VERTICAL";
    const mixed =
      flow &&
      n.children?.some(
        (child) => child.visible !== false && child.layoutPositioning === "ABSOLUTE",
      );
    if (mixed) warnings.add("Frames with absolutely positioned children use fixed positions");
    const row = n.layoutMode === "HORIZONTAL";
    const mainSize = row ? "width" : "height";
    const hug = (mode, main) =>
      mode === "HUG" || (!mode && (main ? n.primaryAxisSizingMode : n.counterAxisSizingMode) === "AUTO");
    const hugs = flow && !mixed
      ? { width: hug(n.layoutSizingHorizontal, row), height: hug(n.layoutSizingVertical, !row) }
      : undefined;
    const stroke = kind === "Vector" || kind === "Text"
      ? {
          kind: kind === "Vector" ? "Stroke" : "Text stroke",
          parts: [{ width: n.strokeWeight ?? 1 }],
          border: [0, 0, 0, 0],
          measured: [],
          warning: (n.strokeAlign ?? "CENTER") !== "CENTER" &&
            "Inside and outside strokes on vectors and text are drawn centered",
        }
      : boxStroke(n, box, hugs);
    const fixed = mixed || (flow && stroke.still);
    if (fixed && !mixed) warnings.add("Auto layout frames that cannot hold their strokes use fixed positions");
    const auto = flow && !fixed && n.primaryAxisAlignItems === "SPACE_BETWEEN" &&
      autoSpacing(n, box, hugs[mainSize] && !stroke.measured.includes(mainSize), stroke.padding.map((p, i) => p + stroke.border[i]));
    if (flow && !fixed) {
      Object.assign(s, {
        display: "flex",
        flexDirection: n.layoutMode === "HORIZONTAL" ? "row" : "column",
        gap: auto ? auto.gap : bound(n.boundVariables?.itemSpacing, "Spacing", px(n.itemSpacing)),
        padding: stroke.padding.map(px).join(" "),
        alignItems: alignment[n.counterAxisAlignItems] ?? "flex-start",
        justifyContent: auto?.centered ? "center" : alignment[n.primaryAxisAlignItems] ?? "flex-start",
      });
    }
    if (!fixed && kind !== "Vector") {
      const horizontal = n.layoutMode === "HORIZONTAL";
      const sizing = [
        [
          "width",
          n.layoutSizingHorizontal,
          horizontal ? n.primaryAxisSizingMode : n.counterAxisSizingMode,
        ],
        [
          "height",
          n.layoutSizingVertical,
          horizontal ? n.counterAxisSizingMode : n.primaryAxisSizingMode,
        ],
      ];
      for (const [axis, mode, legacy] of sizing) {
        if (mode === "HUG" || (!mode && flow && legacy === "AUTO")) s[axis] = kind === "Text" && axis === "width" ? "max-content" : "fit-content";
        if (mode === "FILL") warnings.add("Fill-container sizing uses measured dimensions");
      }
    }
    if (!fixed)
      for (const axis of stroke.measured) {
        s[axis] = px(box[axis]);
        warnings.add("Hugging frames that cannot hold their strokes use measured dimensions");
      }
    if (auto?.fixed) {
      s[mainSize] = px(box[mainSize]);
      warnings.add("Hugging frames with room between their children use measured dimensions");
    }
    if (flow && !fixed && n.layoutWrap === "WRAP") s.flexWrap = "wrap";
    if (kind === "Text") {
      layer.text = n.characters ?? "";
      const t = n.style ?? {};
      Object.assign(s, {
        fontFamily: t.fontFamily ?? s.fontFamily,
        fontSize: bound(n.boundVariables?.fontSize, "Font size", px(t.fontSize ?? 16)),
        fontWeight: String(t.fontWeight ?? 400),
        lineHeight: t.lineHeightPx ? px(t.lineHeightPx) : "normal",
        textAlign: t.textAlignHorizontal?.toLowerCase() ?? "left",
      });
      if (t.italic) s.fontStyle = "italic";
      if (t.letterSpacing != null)
        s.letterSpacing = bound(
          n.boundVariables?.letterSpacing,
          "Letter spacing",
          px(t.letterSpacing),
        );
      if (n.characterStyleOverrides?.length) warnings.add("Mixed text styles use the layer style");
    }
    layer.effects = [];
    for (const p of (outlined && kind === "Vector" ? n.strokes : n.fills) ?? []) {
      if (p.visible === false) continue;
      const fill = newEffect("Fill");
      if (p.type === "SOLID")
        fill.fields.color = bound(p.boundVariables?.color, "Color", color(p.color));
      else if (
        ["GRADIENT_LINEAR", "GRADIENT_RADIAL", "GRADIENT_ANGULAR"].includes(p.type) &&
        p.gradientStops?.length >= 2
      ) {
        const stops = p.gradientStops.map((stop) => ({
          id: uid(),
          color: bound(stop.boundVariables?.color, "Color", color(stop.color)),
          at: stop.position * 100 + "%",
        }));
        const first = stops[0],
          last = stops[stops.length - 1];
        Object.assign(fill.fields, {
          type: { GRADIENT_LINEAR: "Linear", GRADIENT_RADIAL: "Radial", GRADIENT_ANGULAR: "Conic" }[
            p.type
          ],
          color: first.color,
          startAt: first.at,
          end: last.color,
          endAt: last.at,
        });
        fill.stops = stops.slice(1, -1);
        const [start, end] = p.gradientHandlePositions ?? [];
        if (start && end)
          fill.fields.angle =
            (Math.atan2((end.x - start.x) * box.width, (start.y - end.y) * box.height) * 180) /
              Math.PI +
            "deg";
      } else if (p.type === "IMAGE" && images[p.imageRef])
        Object.assign(fill.fields, {
          type: "Image",
          image: images[p.imageRef],
          fit: p.scaleMode === "FIT" ? "contain" : "cover",
        });
      else {
        warnings.add("Skipped fill: " + p.type);
        continue;
      }
      fill.fields.opacity = (p.opacity ?? 1) * 100 + "%";
      layer.effects.push(fill);
    }
    for (const p of (outlined && kind === "Vector" ? [] : n.strokes) ?? []) {
      if (p.visible === false) continue;
      if (p.type !== "SOLID") {
        warnings.add("Skipped stroke: " + p.type);
        continue;
      }
      if (stroke.warning) warnings.add(stroke.warning);
      if (n === node && stroke.kind === "Outline" && stroke.offset > -stroke.parts[0].width)
        warnings.add("PNG and PDF exports of the imported frame cut off the part of its stroke outside it");
      if (n.strokeDashes?.length) warnings.add("Dashed strokes are drawn solid");
      const paint = bound(p.boundVariables?.color, "Color", color({ ...p.color, a: p.opacity ?? 1 }));
      for (const { width, side } of stroke.parts) {
        const effect = newEffect(stroke.kind);
        Object.assign(effect.fields, { color: paint, width: px(width) });
        if (side) effect.fields.sides = side;
        if (stroke.offset) effect.fields.offset = px(stroke.offset);
        layer.effects.push(effect);
      }
    }
    if (n.rotation) warnings.add("Rotated layers use their bounding boxes");
    if (n.isMask) warnings.add("Mask clipping was omitted");
    if (n.layoutMode === "GRID") warnings.add("Grid layouts use fixed positions");
    for (const p of n.effects ?? []) {
      if (p.visible === false) continue;
      if (p.type === "DROP_SHADOW" || p.type === "INNER_SHADOW") {
        const shadow = newEffect(p.type === "DROP_SHADOW" ? "Shadow" : "Inner shadow");
        Object.assign(shadow.fields, {
          x: px(p.offset.x),
          y: px(p.offset.y),
          blur: px(p.radius),
          spread: px(p.spread),
          color: color(p.color),
        });
        layer.effects.push(shadow);
      } else if (p.type === "LAYER_BLUR" || p.type === "BACKGROUND_BLUR") {
        const blur = newEffect(p.type === "LAYER_BLUR" ? "Filter" : "Backdrop filter");
        blur.fields.amount = px(p.radius);
        layer.effects.push(blur);
      } else warnings.add("Skipped effect: " + p.type);
    }
    // A frame's children count from inside its border.
    const [top, , , left] = stroke.border;
    for (const child of n.children ?? []) visit(child, layer.id, { x: box.x + left, y: box.y + top });
  }
  if (!node.absoluteBoundingBox) throw Error("Choose a Figma frame with bounds.");
  visit(node, parent, { x: node.absoluteBoundingBox.x - x, y: node.absoluteBoundingBox.y - y });
  if (!layers.length) throw Error("The selected Figma frame is hidden.");
  return { root: layers[0].id, layers, tokens, warnings: [...warnings] };
}
