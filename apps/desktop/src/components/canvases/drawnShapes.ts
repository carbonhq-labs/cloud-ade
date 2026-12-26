// What a layer draws, as shapes whose outer bounds stay exact when they turn, flip or grow by a blur.

/** An ellipse around a point, its half axes `(a, b)` and `(c, d)`, with `r` more on every side. */
export type Dot = { x: number; y: number; a: number; b: number; c: number; d: number; r: number };
/** The convex hull of its dots. */
export type Shape = Dot[];
export type Edges = { left: number; top: number; right: number; bottom: number };
/** `x' = a·x + c·y + e` and `y' = b·x + d·y + f`, as CSS writes a matrix. */
export type Matrix = [number, number, number, number, number, number];
type Point = [number, number];

export const dot = (x: number, y: number, r = 0): Dot => ({ x, y, a: 0, b: 0, c: 0, d: 0, r });

/** A box with elliptical corners, given as `cornerRadii` gives them. */
export function boxShape({ left, top, right, bottom }: Edges, corners?: Point[]): Shape {
  const radii = corners ?? [[0, 0], [0, 0], [0, 0], [0, 0]];
  const even = radii.every(([h, v]) => h === radii[0][0] && v === radii[0][1]);
  return radii.flatMap(([h, v], i) => {
    const across = i === 0 || i === 3 ? -1 : 1, down = i < 2 ? -1 : 1;
    const x = across < 0 ? left + h : right - h, y = down < 0 ? top + v : bottom - v;
    // Where the corners match, a whole ellipse stays inside the box. A corner of its own size may reach far past it.
    if (even || !h || !v) return [{ x, y, a: h, b: 0, c: 0, d: v, r: 0 }];
    // Points within a hundredth of a pixel of the arc, the two that touch the box exact.
    const steps = Math.ceil(5.6 * Math.sqrt(Math.max(h, v, 1)));
    return Array.from({ length: steps + 1 }, (_, k) => {
      const angle = (k / steps) * (Math.PI / 2);
      return dot(x + across * h * (k === steps ? 0 : Math.cos(angle)), y + down * v * Math.sin(angle));
    });
  });
}

/** The convex hull of points. */
export function hull(points: Point[]): Shape {
  const sorted = [...points].sort((p, q) => p[1] - q[1] || p[0] - q[0]);
  return [1, -1].flatMap((way) => {
    const side: Point[] = [];
    for (const p of sorted) {
      for (; side.length > 1; side.pop()) {
        const [a, b] = side.slice(-2);
        if (((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) * way > 0) break;
      }
      side.push(p);
    }
    return side.map(([x, y]) => dot(x, y));
  });
}

export const grown = (shape: Shape, by: number): Shape => (by ? shape.map((p) => ({ ...p, r: p.r + by })) : shape);
export const moved = (shape: Shape, x: number, y: number): Shape => shape.map((p) => ({ ...p, x: p.x + x, y: p.y + y }));

export function transformed(shape: Shape, [a, b, c, d, e, f]: Matrix): Shape {
  const scale = Math.sqrt(Math.abs(a * d - b * c));
  return shape.map((p) => ({
    x: a * p.x + c * p.y + e, y: b * p.x + d * p.y + f,
    a: a * p.a + c * p.b, b: b * p.a + d * p.b, c: a * p.c + c * p.d, d: b * p.c + d * p.d,
    r: p.r * scale,
  }));
}

export const multiply = ([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix =>
  [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];

export function inverse([a, b, c, d, e, f]: Matrix): Matrix {
  const by = 1 / (a * d - b * c);
  return [d * by, -b * by, -c * by, a * by, (c * f - d * e) * by, (b * e - a * f) * by];
}

export function edgesOf(shapes: Shape[]): Edges {
  const edges = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const shape of shapes) for (const { x, y, a, b, c, d, r } of shape) {
    const w = Math.hypot(a, c) + r, h = Math.hypot(b, d) + r;
    edges.left = Math.min(edges.left, x - w);
    edges.top = Math.min(edges.top, y - h);
    edges.right = Math.max(edges.right, x + w);
    edges.bottom = Math.max(edges.bottom, y + h);
  }
  return edges;
}

/** The part of a shape inside a box, or null where nothing is. A curve that is cut becomes a polygon. */
export function clipped(shape: Shape, box: Edges): Shape | null {
  const own = edgesOf([shape]);
  if (own.left >= box.left && own.top >= box.top && own.right <= box.right && own.bottom <= box.bottom) return shape;
  if (own.left >= box.right || own.top >= box.bottom || own.right <= box.left || own.bottom <= box.top) return null;
  // The hull's furthest point each way around, so its corners come out exact.
  const steps = 128;
  let points: Point[] = Array.from({ length: steps }, (_, i) => {
    const n = [Math.cos((2 * Math.PI * i) / steps), Math.sin((2 * Math.PI * i) / steps)];
    let best: Point = [0, 0], furthest = -Infinity;
    for (const p of shape) {
      const u = p.a * n[0] + p.b * n[1], v = p.c * n[0] + p.d * n[1], length = Math.hypot(u, v);
      const reach = p.x * n[0] + p.y * n[1] + length + p.r;
      if (reach <= furthest) continue;
      furthest = reach;
      best = [p.x + p.r * n[0], p.y + p.r * n[1]];
      if (length) best = [best[0] + (p.a * u + p.c * v) / length, best[1] + (p.b * u + p.d * v) / length];
    }
    return best;
  });
  for (const [axis, limit, sign] of [[0, box.left, 1], [1, box.top, 1], [0, box.right, -1], [1, box.bottom, -1]]) {
    const inside = (p: Point) => (p[axis] - limit) * sign;
    points = points.flatMap((p, i) => {
      const last = points[(i || points.length) - 1], from = inside(last), to = inside(p);
      const cut: Point[] = from * to < 0 ? [[0, 1].map((k) => last[k] + ((p[k] - last[k]) * from) / (from - to)) as Point] : [];
      return to >= 0 ? [...cut, p] : cut;
    });
  }
  return points.length ? points.map(([x, y]) => dot(x, y)) : null;
}

export type StrokeLook = { width: number; cap: string; join: string; dash: string };
const mitreLimit = 4;

const sub = (p: Point, q: Point): Point => [p[0] - q[0], p[1] - q[1]];
const unit = ([x, y]: Point): Point | null => {
  const length = Math.hypot(x, y);
  return length > 1e-9 ? [x / length, y / length] : null;
};

/** Where a cubic runs square to a direction, as fractions along it. */
function turns(curve: Point[], [nx, ny]: Point) {
  const [p, q, r, s] = curve.map(([x, y]) => x * nx + y * ny);
  const a = s - 3 * r + 3 * q - p, b = 2 * (r - 2 * q + p), c = q - p;
  const root = Math.sqrt(b * b - 4 * a * c);
  const found = Math.abs(a) < 1e-9 ? [-c / b] : [(-b + root) / (2 * a), (-b - root) / (2 * a)];
  return found.filter((t) => t > 0 && t < 1);
}

/**
 * What a saved path covers, filled or with a stroke centred on it. `axes` turns the path to how it is
 * looked at: the bounds are exact along those axes and along the path's own.
 */
export function pathShape(d: string, axes: Matrix, stroke?: StrokeLook): Shape {
  const half = (stroke?.width ?? 0) / 2, shape: Shape = [];
  const sides = ([x, y]: Point, [tx, ty]: Point) => shape.push(dot(x - ty * half, y + tx * half), dot(x + ty * half, y - tx * half));
  const directions: Point[] = [[1, 0], [0, 1], [axes[0], axes[2]], [axes[1], axes[3]]];
  // A dash may end anywhere along the path, and its cap reaches out from there.
  const loose = stroke?.dash.trim() && stroke.cap !== "butt" ? half * (stroke.cap === "square" ? Math.SQRT2 : 1) : 0;

  function subpath(start: Point, curves: Point[][], closed: boolean) {
    const drawn = curves.flatMap((points) => {
      const from = points.slice(1).map((p) => unit(sub(p, points[0]))).find(Boolean);
      const to = points.slice(0, -1).reverse().map((p) => unit(sub(points[points.length - 1], p))).find(Boolean);
      return from && to ? [{ points, from, to }] : [];
    });
    if (!half) {
      // A fill along one line covers nothing.
      const across = drawn.length ? drawn[0].from : [0, 0];
      const flat = curves.flat().every((p) => Math.abs((p[0] - start[0]) * across[1] - (p[1] - start[1]) * across[0]) < 1e-6);
      if (flat) return;
      for (const points of curves) for (const [x, y] of [points[0], points[points.length - 1]]) shape.push(dot(x, y));
      for (const point of extremes) shape.push(dot(...point));
      return;
    }
    if (!drawn.length) {
      if (stroke!.cap === "round") shape.push(dot(...start, half));
      else if (stroke!.cap === "square") shape.push(...boxShape({ left: start[0] - half, top: start[1] - half, right: start[0] + half, bottom: start[1] + half }));
      return;
    }
    drawn.forEach(({ points, from, to }, i) => {
      const end = points[points.length - 1], next = drawn[i + 1] ?? (closed ? drawn[0] : undefined);
      sides(points[0], from);
      sides(end, to);
      if (loose) shape.push(dot(...points[0], loose), dot(...end, loose));
      if (!next) return;
      if (stroke!.join === "round") shape.push(dot(...end, half));
      const cos = to[0] * next.from[0] + to[1] * next.from[1];
      if (stroke!.join !== "miter" || 2 / (1 + cos) > mitreLimit ** 2) return;
      // The mitre points away from the turn.
      const away = to[0] * next.from[1] - to[1] * next.from[0] > 0 ? half : -half;
      shape.push(dot(end[0] + (away * (to[1] + next.from[1])) / (1 + cos), end[1] - (away * (to[0] + next.from[0])) / (1 + cos)));
    });
    if (closed || stroke!.cap === "butt") return;
    const last = drawn[drawn.length - 1];
    for (const [[x, y], [tx, ty]] of [[drawn[0].points[0], drawn[0].from.map((n) => -n) as Point], [last.points[last.points.length - 1], last.to]]) {
      if (stroke!.cap === "round") shape.push(dot(x, y, half));
      else sides([x + tx * half, y + ty * half], [tx, ty]);
    }
  }

  let at: Point = [0, 0], start = at, curves: Point[][] = [], extremes: Point[] = [];
  const end = (closed: boolean) => {
    if (curves.length || closed) subpath(start, curves, closed);
    curves = [];
    extremes = [];
  };
  for (const [, op, values] of d.matchAll(/([MLCZ])([^MLCZ]*)/g)) {
    const n = values.trim().split(/\s+/).map(Number);
    if (op === "Z") {
      if (at[0] !== start[0] || at[1] !== start[1]) curves.push([at, start]);
      end(true);
      at = start;
      continue;
    }
    const to: Point = [n[n.length - 2], n[n.length - 1]];
    if (op === "M") {
      end(false);
      start = to;
    } else if (op === "L") curves.push([at, to]);
    else {
      const curve: Point[] = [at, [n[0], n[1]], [n[2], n[3]], to];
      curves.push(curve);
      for (const direction of directions) for (const t of turns(curve, direction)) {
        const s = 1 - t, mix = (i: 0 | 1) => s ** 3 * curve[0][i] + 3 * s * s * t * curve[1][i] + 3 * s * t * t * curve[2][i] + t ** 3 * curve[3][i];
        const point: Point = [mix(0), mix(1)], length = Math.hypot(...direction);
        extremes.push(point);
        if (loose) shape.push(dot(...point, loose));
        // Square to the direction here, so the stroke reaches half its width along it.
        if (half) sides(point, [direction[1] / length, -direction[0] / length]);
      }
    }
    at = to;
  }
  end(false);
  return shape;
}
