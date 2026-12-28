/** How Carbon read and drew a canvas before Design, frozen for `convert.ts`: files saved then never change. */
// src/canvasConvert/textRuns.js
var hex = "(#[0-9a-f]{3,4}|#[0-9a-f]{6}|#[0-9a-f]{8})";
var gradientPattern = new RegExp("^linear-gradient\\(90deg,\\s*" + hex + ",\\s*" + hex + "\\)$", "i");
function gradientStops(value) {
	return gradientPattern.exec(value)?.slice(1);
}
function spanStyle(style) {
	return style?.backgroundImage ? {
		...style,
		backgroundClip: "text",
		color: "transparent"
	} : style;
}
var inlineKeys = [
	"backgroundImage",
	"color",
	"fontFamily",
	"fontWeight",
	"fontStyle",
	"fontSize",
	"letterSpacing",
	"lineHeight",
	"textTransform",
	"textDecoration",
	"WebkitTextStroke"
];
/** Whether `at` falls between the two halves of one emoji. */
var splitsEmoji = (text, at) => (text.charCodeAt(at - 1) & 64512) === 55296 && (text.charCodeAt(at) & 64512) === 56320;
function validRuns(text, runs) {
	let end = 0;
	const boundary = (i) => Number.isInteger(i) && i >= 0 && i <= text.length && !splitsEmoji(text, i);
	return Array.isArray(runs) && runs.every((run) => {
		if (!run || !boundary(run.start) || !boundary(run.end) || run.start < end || run.end <= run.start) return false;
		end = run.end;
		return run.style && typeof run.style === "object" && !Array.isArray(run.style) && Object.entries(run.style).every(([key, value]) => inlineKeys.includes(key) && typeof value === "string" && localCssValue(value) && (key !== "backgroundImage" || gradientStops(value)) && !/[;{}]/.test(value));
	});
}
function segments({ text, runs = [] }) {
	const result = [];
	let offset = 0;
	for (const { start, end, style } of runs) {
		if (offset < start) result.push({
			start: offset,
			end: start,
			text: text.slice(offset, start)
		});
		result.push({
			start,
			end,
			style,
			text: text.slice(start, end)
		});
		offset = end;
	}
	if (offset < text.length) result.push({
		start: offset,
		end: text.length,
		text: text.slice(offset)
	});
	return result;
}
// src/canvasConvert/vectorNetwork.js
var near = 1e-6;
var add = (a, b) => ({
	x: a.x + b.x,
	y: a.y + b.y
});
var sub = (a, b) => ({
	x: a.x - b.x,
	y: a.y - b.y
});
var scale = (p, k) => ({
	x: p.x * k,
	y: p.y * k
});
var len = (p) => Math.hypot(p.x, p.y);
var unit = (p) => scale(p, 1 / (len(p) || 1));
var dot = (a, b) => a.x * b.x + a.y * b.y;
var mix = (a, b, t) => add(a, scale(sub(b, a), t));
/** A short fingerprint of a path string, so a network can tell whether `d` is still its own. */
function pathHash(d) {
	let h = 2166136261;
	for (let i = 0; i < d.length; i++) {
		h ^= d.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return (h >>> 0).toString(36) + ":" + d.length;
}
var checked = /* @__PURE__ */ new WeakMap();
/**
* Whether the stored network belongs to this `d` and is well formed. The file is anyone's to
* write, so indices are checked before anything walks them.
*/
function current(path) {
	const net = path.network;
	if (!net || typeof net !== "object" || net.hash !== pathHash(path.d)) return false;
	let ok = checked.get(net);
	if (ok === void 0) {
		const finite = (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y);
		const count = Array.isArray(net.vertices) ? net.vertices.length : -1;
		const index = (i, n) => Number.isInteger(i) && i >= 0 && i < n;
		ok = count >= 0 && net.vertices.every(finite) && Array.isArray(net.segments) && net.segments.every((g) => g && index(g.a, count) && index(g.b, count) && (g.ta === null || finite(g.ta)) && (g.tb === null || finite(g.tb))) && Array.isArray(net.regions) && net.regions.every((r) => Array.isArray(r?.loops) && r.loops.every((l) => Array.isArray(l) && l.every((e) => Array.isArray(e) && index(e[0], net.segments.length))));
		checked.set(net, ok);
	}
	return ok;
}
var fills = /* @__PURE__ */ new WeakMap();
/**
* What a vector's fill paints: the network's regions when it is current, else `d`. Both go by the
* layer's fill rule, so an even-odd star keeps its empty centre once edited.
*/
function pathFill(path) {
	const net = path.network;
	if (!current(path)) return {
		d: path.d,
		rule: path.fillRule
	};
	let fill = fills.get(net);
	if (fill === void 0) fills.set(net, fill = toPath(net).fill);
	return {
		d: fill,
		rule: path.fillRule ?? "nonzero"
	};
}
/** A segment walked one way: from, to, and the control points at each end (null when straight). */
function step(net, s, rev) {
	const g = net.segments[s];
	return rev ? {
		s,
		from: g.b,
		to: g.a,
		c0: g.tb,
		c1: g.ta
	} : {
		s,
		from: g.a,
		to: g.b,
		c0: g.ta,
		c1: g.tb
	};
}
/** How many segment ends meet at each vertex. */
function degrees$1(net) {
	const deg = net.vertices.map(() => 0);
	for (const g of net.segments) {
		deg[g.a]++;
		deg[g.b]++;
	}
	return deg;
}
var fmt = (n) => String(Number(n.toFixed(3)));
var xy = (p) => fmt(p.x) + " " + fmt(p.y);
/**
* Writes a run of segments as path commands, rounding each straight corner whose vertex has a
* radius and exactly two segments. The radius shrinks where the corner's segments are too short,
* half of each being the most one corner may take, so two rounded neighbours never overlap.
*/
function emit(net, steps, closed, deg, out) {
	if (!steps.length) return;
	const V = net.vertices;
	const n = steps.length;
	const loops = closed && steps.at(-1).to === steps[0].from;
	const curves = steps.map((st) => ({
		c: [
			V[st.from],
			st.c0 ?? V[st.from],
			st.c1 ?? V[st.to],
			V[st.to]
		],
		straight: !st.c0 && !st.c1,
		u0: 0,
		u1: 1
	}));
	const corners = [];
	for (let i = 0; i < n; i++) {
		const a = steps[i], b = i + 1 < n ? steps[i + 1] : loops ? steps[0] : null;
		const v = a.to, r = V[v].radius;
		if (!b || !r || deg[v] !== 2) continue;
		const ca = curves[i], cb = curves[(i + 1) % n];
		const toIn = sub(len(sub(ca.c[2], V[v])) > near ? ca.c[2] : ca.c[1], V[v]), toOut = sub(len(sub(cb.c[1], V[v])) > near ? cb.c[1] : cb.c[2], V[v]);
		if (len(toIn) < near || len(toOut) < near) continue;
		const theta = Math.acos(Math.max(-1, Math.min(1, dot(unit(toIn), unit(toOut)))));
		if (theta < .001 || theta > Math.PI - .001) continue;
		const chord = (c) => len(sub(c.c[3], c.c[0]));
		const t = Math.min(r / Math.tan(theta / 2), chord(ca) / 2, chord(cb) / 2);
		ca.u1 = reach(ca.c, V[v], t, true);
		cb.u0 = reach(cb.c, V[v], t, false);
		corners[i] = {
			k: 4 / 3 * Math.tan((Math.PI - theta) / 4) * t * Math.tan(theta / 2),
			a: ca,
			b: cb
		};
	}
	const parts = curves.map(({ c, u0, u1 }) => part(c, u0, u1));
	let cur = parts[0][0];
	out.push("M" + xy(cur));
	curves.forEach((curve, i) => {
		const [, c0, c1, end] = parts[i];
		const corner = corners[i];
		if (loops && i === n - 1 && !corner && curve.straight) return;
		out.push(curve.straight ? "L" + xy(end) : "C" + xy(c0) + " " + xy(c1) + " " + xy(end));
		cur = end;
		if (corner) {
			const B = parts[(i + 1) % n][0];
			const dirA = unit(derivative(...corner.a.c, corner.a.u1)), dirB = unit(derivative(...corner.b.c, corner.b.u0));
			out.push("C" + xy(add(end, scale(dirA, corner.k))) + " " + xy(sub(B, scale(dirB, corner.k))) + " " + xy(B));
			cur = B;
		}
	});
	if (closed) out.push("Z");
}
/** The parameter where a cubic comes within `distance` of `corner`, searching from its end or its start. */
function reach(c, corner, distance, fromEnd) {
	let lo = 0, hi = 1;
	for (let i = 0; i < 32; i++) {
		const mid = (lo + hi) / 2;
		if (len(sub(cubic(...c, mid), corner)) > distance === fromEnd) lo = mid;
		else hi = mid;
	}
	return (lo + hi) / 2;
}
/** The control points of a cubic between parameters `u0` and `u1`, by de Casteljau. */
function part(c, u0, u1) {
	const split = ([a, b, d, e], t) => {
		const ab = mix(a, b, t), bd = mix(b, d, t), de = mix(d, e, t);
		const abd = mix(ab, bd, t), bde = mix(bd, de, t);
		const m = mix(abd, bde, t);
		return [[
			a,
			ab,
			abd,
			m
		], [
			m,
			bde,
			de,
			e
		]];
	};
	const left = u1 < 1 ? split(c, u1)[0] : c;
	return u0 > 0 ? split(left, u0 / u1)[1] : left;
}
/** Splits the segments into runs that meet only at vertices with other than two segments, and closed loops. */
function chains(net, deg) {
	const at = net.vertices.map(() => []);
	net.segments.forEach((g, s) => {
		at[g.a].push({
			s,
			rev: false
		});
		at[g.b].push({
			s,
			rev: true
		});
	});
	const used = new Uint8Array(net.segments.length);
	const walk = (first) => {
		const steps = [];
		for (let cur = first; cur;) {
			used[cur.s] = 1;
			const st = step(net, cur.s, cur.rev);
			steps.push(st);
			if (deg[st.to] !== 2) break;
			cur = at[st.to].find((e) => !used[e.s]);
		}
		return steps;
	};
	const result = [];
	at.forEach((list, v) => {
		if (deg[v] === 2) return;
		for (const e of list) if (!used[e.s]) result.push({
			steps: walk(e),
			closed: false
		});
	});
	net.segments.forEach((_, s) => {
		if (used[s]) return;
		const steps = walk({
			s,
			rev: false
		});
		result.push({
			steps,
			closed: steps.at(-1).to === steps[0].from
		});
	});
	return result;
}
/** The network's stroke path `d` and its fill path, corners rounded in both. */
function toPath(net) {
	const deg = degrees$1(net);
	const stroke = [];
	for (const { steps, closed } of chains(net, deg)) emit(net, steps, closed, deg, stroke);
	const fill = [];
	for (const region of net.regions) for (const loop of region.loops) emit(net, loop.map(([s, rev]) => step(net, s, rev)), true, deg, fill);
	return {
		d: normalizePath(stroke.join(" ")),
		fill: normalizePath(fill.join(" "))
	};
}
function cubic(a, c0, c1, b, t) {
	const u = 1 - t;
	return {
		x: u * u * u * a.x + 3 * u * u * t * c0.x + 3 * u * t * t * c1.x + t * t * t * b.x,
		y: u * u * u * a.y + 3 * u * u * t * c0.y + 3 * u * t * t * c1.y + t * t * t * b.y
	};
}
function derivative(a, c0, c1, b, t) {
	const u = 1 - t;
	return {
		x: 3 * u * u * (c0.x - a.x) + 6 * u * t * (c1.x - c0.x) + 3 * t * t * (b.x - c1.x),
		y: 3 * u * u * (c0.y - a.y) + 6 * u * t * (c1.y - c0.y) + 3 * t * t * (b.y - c1.y)
	};
}
// src/canvasConvert/vectorPath.js
var numeric = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
var arity = {
	M: 2,
	L: 2,
	H: 1,
	V: 1,
	C: 6,
	S: 4,
	Q: 4,
	T: 2,
	A: 7
};
function format(n) {
	if (!Number.isFinite(n)) throw Error("Path coordinates must be finite.");
	return String(Number(n.toFixed(3)));
}
function command(op, values) {
	return op + values.map(format).join(" ");
}
function arc(x, y, [rx, ry, degrees, large, sweep, endX, endY]) {
	if (rx < 0 || ry < 0) throw Error("Arc radii must be non-negative.");
	if (x === endX && y === endY) return [];
	if (!rx || !ry) return [command("L", [endX, endY])];
	const phi = degrees * Math.PI / 180, cos = Math.cos(phi), sin = Math.sin(phi);
	const dx = (x - endX) / 2, dy = (y - endY) / 2;
	const u = cos * dx + sin * dy, v = -sin * dx + cos * dy;
	const ratio = Math.hypot(u / rx, v / ry);
	const scale = Math.max(1, ratio);
	rx *= scale;
	ry *= scale;
	const factor = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (scale / ratio) ** 2 - 1));
	const cx = factor * rx * v / ry, cy = -factor * ry * u / rx;
	let start = Math.atan2((v - cy) / ry, (u - cx) / rx);
	let delta = Math.atan2((-v - cy) / ry, (-u - cx) / rx) - start;
	if (sweep && delta < 0) delta += 2 * Math.PI;
	if (!sweep && delta > 0) delta -= 2 * Math.PI;
	const count = Math.ceil(Math.abs(delta) / (Math.PI / 2)), step = delta / count;
	const map = (a, b) => [(x + endX) / 2 + cos * (cx + rx * a) - sin * (cy + ry * b), (y + endY) / 2 + sin * (cx + rx * a) + cos * (cy + ry * b)];
	const result = [];
	for (let i = 0; i < count; i++) {
		const end = start + step, k = 4 / 3 * Math.tan(step / 4);
		result.push(command("C", [
			...map(Math.cos(start) - k * Math.sin(start), Math.sin(start) + k * Math.cos(start)),
			...map(Math.cos(end) + k * Math.sin(end), Math.sin(end) - k * Math.cos(end)),
			...i + 1 === count ? [endX, endY] : map(Math.cos(end), Math.sin(end))
		]));
		start = end;
	}
	return result;
}
function normalizePath(d) {
	if (typeof d !== "string" || d.length > 5e5) throw Error("Invalid or oversized SVG path.");
	let i = 0, op = "", x = 0, y = 0, mx = 0, my = 0, previous = "", hx = 0, hy = 0;
	const result = [];
	const space = () => {
		while (i < d.length && /[ \t\r\n]/.test(d[i])) i++;
	};
	const fail = () => {
		throw Error("Invalid SVG path at character " + i + ".");
	};
	space();
	while (i < d.length) {
		const explicit = /[a-z]/i.test(d[i]);
		if (explicit) op = d[i++];
		if (!op) fail();
		const k = op.toUpperCase(), rel = k !== op;
		if (!result.length && k !== "M") fail();
		if (previous === "Z" && k !== "Z" && k !== "M") result.push(command("M", [x, y]));
		if (k === "Z") {
			if (previous !== "Z") result.push("Z");
			x = mx;
			y = my;
			op = "";
		} else {
			if (!Object.hasOwn(arity, k)) fail();
			const p = [];
			for (let j = 0; j < arity[k]; j++) {
				space();
				if ((j || !explicit) && d[i] === ",") {
					i++;
					space();
				}
				numeric.lastIndex = i;
				if (k === "A" && (j === 3 || j === 4)) {
					if (d[i] !== "0" && d[i] !== "1") fail();
					p.push(Number(d[i++]));
				} else {
					const m = numeric.exec(d);
					if (!m || !Number.isFinite(Number(m[0]))) fail();
					i = numeric.lastIndex;
					p.push(Number(m[0]));
				}
			}
			if (rel) {
				if (k === "H") p[0] += x;
				else if (k === "V") p[0] += y;
				else for (let j = k === "A" ? 5 : 0; j < p.length; j += 2) {
					p[j] += x;
					p[j + 1] += y;
				}
			}
			if (k === "H") p.push(y);
			if (k === "V") p.unshift(x);
			if (k === "S" || k === "T") {
				const reflect = k === "S" ? ["C", "S"].includes(previous) : ["Q", "T"].includes(previous);
				p.unshift(reflect ? 2 * x - hx : x, reflect ? 2 * y - hy : y);
			}
			if (k === "Q" || k === "T") {
				[hx, hy] = p;
				result.push(command("C", [
					x + (hx - x) * 2 / 3,
					y + (hy - y) * 2 / 3,
					p[2] + (hx - p[2]) * 2 / 3,
					p[3] + (hy - p[3]) * 2 / 3,
					...p.slice(-2)
				]));
			} else if (k === "A") result.push(...arc(x, y, p));
			else {
				result.push(command({
					H: "L",
					V: "L",
					S: "C"
				}[k] ?? k, p));
				if (k === "C" || k === "S") [hx, hy] = p.slice(2, 4);
			}
			[x, y] = p.slice(-2);
			if (k === "M") {
				mx = x;
				my = y;
				op = rel ? "l" : "L";
			}
		}
		previous = k;
		space();
	}
	return result.join(" ");
}
var saved = "(?:0|-?(?:[1-9]\\d{0,11}(?:\\.\\d{0,2}[1-9])?|0\\.\\d{0,2}[1-9]))";
var savedPath = new RegExp(`^M${saved} ${saved}(?: [ML]${saved} ${saved}| C${saved}(?: ${saved}){5}| Z(?= M|$))*$`);
/** Whether `normalizePath` would return `d` as it is, told without rebuilding it where it can be. */
function isNormalizedPath(d) {
	return typeof d === "string" && d.length <= 5e5 && savedPath.test(d) || normalizePath(d) === d;
}
// src/canvasConvert/model.js
var tokenDefaults = {
	Color: "#1612f3",
	Opacity: "100%",
	Radius: "4px",
	Spacing: "8px",
	Container: "1024px",
	Breakpoint: "768px",
	"Font family": "Inter, sans-serif",
	"Font weight": "400",
	"Font size": "16px",
	"Line height": "1.5",
	"Letter spacing": "0px"
};
var effectTypes = [
	"Fill",
	"Stroke",
	"Outline",
	"Border",
	"Shadow",
	"Inner shadow",
	"Filter",
	"Backdrop filter",
	"Text stroke"
];
var mirrorScales = /* @__PURE__ */ new Set([
	"-1 1",
	"1 -1",
	"-1 -1"
]);
var styleKeys = /* @__PURE__ */ new Set([
	"width",
	"height",
	"rotate",
	"scale",
	"visibility",
	"opacity",
	"borderRadius",
	"borderTopLeftRadius",
	"borderTopRightRadius",
	"borderBottomLeftRadius",
	"borderBottomRightRadius",
	"mixBlendMode",
	"overflow",
	"display",
	"flexDirection",
	"alignItems",
	"justifyContent",
	"flexWrap",
	"gridTemplateColumns",
	"justifyItems",
	"gap",
	"padding",
	"fontFamily",
	"fontSize",
	"fontWeight",
	"lineHeight",
	"letterSpacing",
	"textAlign",
	"fontStyle",
	"textDecoration",
	"textTransform"
]);
var embeddedImage = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
function localCssValue(value) {
	return !/[\\]|\/\*|(?:url|src|image|image-set|paint|element|var|attr)\s*\(/i.test(value);
}
var uid = () => crypto.randomUUID();
function newEffect(kind) {
	let fields;
	switch (kind) {
		case "Fill":
			fields = {
				type: "Solid",
				opacity: "100%",
				color: "#dddddd",
				end: "#666666",
				angle: "90deg",
				image: "",
				fit: "cover"
			};
			break;
		case "Stroke":
			fields = {
				color: "#000000",
				width: "1px",
				cap: "butt",
				join: "miter",
				dash: ""
			};
			break;
		case "Filter":
		case "Backdrop filter":
			fields = {
				type: "blur",
				amount: "4px"
			};
			break;
		case "Border":
		case "Outline":
		case "Text stroke":
			fields = {
				color: "#222222",
				width: "1px",
				style: "solid",
				offset: "0px"
			};
			break;
		default: fields = {
			x: "0px",
			y: "4px",
			blur: "12px",
			spread: "0px",
			color: "#00000040"
		};
	}
	return {
		id: uid(),
		kind,
		enabled: true,
		fields
	};
}
function validReactSource(source) {
	if (typeof source !== "string" || source.length > 524288) return false;
	if (source.length * 3 <= 524288) return true;
	let bytes = 0;
	for (const char of source) {
		const cp = char.codePointAt(0);
		bytes += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
		if (bytes > 524288) return false;
	}
	return true;
}
function newLayer(kind, page, parent, x, y) {
	const fill = newEffect("Fill");
	fill.fields.color = kind === "Text" ? parent ? "#202020" : "#fafafa" : kind === "Frame" ? "#ffffff" : "#b9b9be";
	const vector = kind === "Vector";
	const react = kind === "React";
	if (vector) fill.fields.color = "#d9d9d9";
	return {
		...vector && { path: {
			d: "",
			width: 1,
			height: 1,
			fillRule: "nonzero"
		} },
		...react && { code: "export default function Component() {\n  return (\n    <div className=\"flex h-full items-center justify-center bg-white text-neutral-900\">\n      Hello from React\n    </div>\n  );\n}\n" },
		id: uid(),
		page,
		parent,
		kind,
		name: kind,
		text: kind === "Text" ? "Text" : "",
		x,
		y,
		effects: vector ? [fill, newEffect("Stroke")] : react ? [] : [fill],
		style: {
			width: vector ? "1px" : kind === "Frame" ? "375px" : react ? "320px" : "120px",
			height: vector ? "1px" : kind === "Frame" ? "300px" : kind === "Text" ? "fit-content" : react ? "200px" : "80px",
			rotate: "0deg",
			opacity: "100%",
			borderRadius: "0px",
			mixBlendMode: "normal",
			overflow: kind === "Frame" || react ? "hidden" : "visible",
			display: "block",
			flexDirection: "column",
			alignItems: "flex-start",
			justifyContent: "flex-start",
			gap: "0px",
			padding: "0px",
			fontFamily: "system-ui",
			fontSize: "16px",
			fontWeight: "400",
			lineHeight: "1.4",
			letterSpacing: "0px",
			textAlign: "left"
		}
	};
}
function flowDisplay(display) {
	if (display === "flex" || display === "inline-flex") return "flex";
	if (display === "grid" || display === "inline-grid") return "grid";
	return null;
}
function pixels(value) {
	return typeof value === "string" && /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?px$/i.test(value) ? Number(value.slice(0, -2)) : NaN;
}
function validDash(value) {
	return value === "" || typeof value === "string" && value.split(/ +/).every((v) => /^(?:\d+\.?\d*|\.\d+)$/.test(v) && Number.isFinite(Number(v)));
}
function validStroke(f) {
	return Object.keys(f).every((k) => [
		"width",
		"cap",
		"join",
		"color",
		"dash"
	].includes(k)) && Number.isFinite(pixels(f.width)) && [
		"butt",
		"round",
		"square"
	].includes(f.cap) && [
		"miter",
		"round",
		"bevel"
	].includes(f.join) && validDash(f.dash) && !!f.color;
}
function validPath(l, normalized) {
	if (l.kind !== "Vector") return !Object.hasOwn(l, "path");
	const p = l.path;
	return p && [p.width, p.height].every((n) => Number.isFinite(n) && n > 0) && pixels(l.style.width) === p.width && pixels(l.style.height) === p.height && ["nonzero", "evenodd"].includes(p.fillRule) && (normalized.has(p.d) || isNormalizedPath(p.d) && !!normalized.add(p.d));
}
function readDocument(raw) {
	return checkDocument(JSON.parse(raw));
}
function addPages(doc) {
	doc.pages ??= [{
		id: "page-1",
		name: "Page 1",
		background: "#282828"
	}];
	doc.tokens ??= [];
}
function addPinFields(doc) {
	for (const page of doc.pages) for (const pin of page.comments ?? []) {
		pin.status ??= "open";
		pin.replies ??= [];
		pin.author ??= null;
		pin.timestamp ??= null;
	}
}
/** Throws unless the document is sound. Of the layers, only `unchecked` are looked into one by one. */
function checkDocument(doc, unchecked = doc?.elements) {
	if (doc?.version !== 1 || !Array.isArray(doc.elements)) throw Error("Unsupported canvas format.");
	addPages(doc);
	const validId = (id) => typeof id === "string" && id.length > 0;
	const strings = (record) => record != null && typeof record === "object" && !Array.isArray(record) && Object.values(record).every((v) => typeof v === "string");
	const unique = (items) => new Set(items.map((i) => i.id)).size === items.length;
	const normalized = /* @__PURE__ */ new Set();
	const localStyle = (style) => {
		if (style == null || typeof style !== "object" || Array.isArray(style)) return false;
		for (const key in style) if (typeof style[key] !== "string" || !styleKeys.has(key) || !localCssValue(style[key])) return false;
		return true;
	};
	const validEffect = (e) => e && validId(e.id) && effectTypes.includes(e.kind) && typeof e.enabled === "boolean" && strings(e.fields) && (e.kind !== "Stroke" || validStroke(e.fields)) && Object.entries(e.fields).every(([key, value]) => key === "image" ? !value || embeddedImage.test(value) : localCssValue(value)) && (e.stops === void 0 || Array.isArray(e.stops) && e.stops.every((s) => s && validId(s.id) && typeof s.color === "string" && typeof s.at === "string" && localCssValue(s.color) && localCssValue(s.at)) && unique(e.stops));
	if (!Array.isArray(doc.pages) || !doc.pages.length || !Array.isArray(doc.tokens) || !doc.pages.every((p) => p && validId(p.id) && (p.icon === void 0 || pageIcons.includes(p.icon)) && typeof p.name === "string" && typeof p.background === "string" && localCssValue(p.background) && (p.strokes === void 0 || Array.isArray(p.strokes) && p.strokes.every((s) => s && validId(s.id) && Array.isArray(s.points) && s.points.length > 0 && s.points.every((pt) => Array.isArray(pt) && pt.length === 2 && pt.every(Number.isFinite))) && unique(p.strokes)) && (p.comments === void 0 || Array.isArray(p.comments) && p.comments.every((c) => c && validId(c.id) && Number.isFinite(c.x) && Number.isFinite(c.y) && typeof c.text === "string" && (c.status === void 0 || ["open", "resolved"].includes(c.status)) && (c.author == null || typeof c.author === "string") && (c.timestamp == null || typeof c.timestamp === "string") && (c.replies === void 0 || Array.isArray(c.replies) && c.replies.every((r) => r && typeof r.text === "string" && typeof r.author === "string" && typeof r.timestamp === "string"))) && unique(p.comments)) && (p.opacity === void 0 || typeof p.opacity === "string" && localCssValue(p.opacity))) || !doc.tokens.every((t) => t && validId(t.id) && Object.hasOwn(tokenDefaults, t.kind) && typeof t.value === "string" && localCssValue(t.value) && typeof t.name === "string") || !unchecked.every((l) => l && validId(l.id) && (l.parent === null || validId(l.parent)) && typeof l.name === "string" && typeof l.text === "string" && (l.group === void 0 || l.group === true && l.kind === "Frame") && (l.runs === void 0 || l.kind === "Text" && validRuns(l.text, l.runs)) && Number.isFinite(l.x) && Number.isFinite(l.y) && [
		"Frame",
		"Rectangle",
		"Text",
		"Vector",
		"Video",
		"React"
	].includes(l.kind) && (l.kind === "React" ? validReactSource(l.code) : l.code === void 0) && (l.css === void 0 || l.kind === "React" && validReactSource(l.css)) && (l.kind === "Video" ? typeof l.video === "string" && /^data:video\/(?:mp4|webm|quicktime);base64,[A-Za-z0-9+/]+={0,2}$/.test(l.video) : l.video === void 0) && (l.poster === void 0 || l.kind === "Video" && typeof l.poster === "string" && embeddedImage.test(l.poster)) && (l.shape === void 0 || l.kind === "Vector" && ["Polygon", "Star"].includes(l.shape?.kind) && Number.isInteger(l.shape.count) && l.shape.count >= 3 && l.shape.count <= 1024) && (l.locked === void 0 || typeof l.locked === "boolean") && (l.lockedRatio === void 0 || Number.isFinite(l.lockedRatio) && l.lockedRatio > 0) && localStyle(l.style) && (l.style.scale === void 0 || !l.path && mirrorScales.has(l.style.scale)) && validPath(l, normalized) && Array.isArray(l.effects) && l.effects.every(validEffect) && unique(l.effects)) || !unique(doc.tokens)) throw Error("This canvas contains unsupported data.");
	const layers = new Map(doc.elements.map((l) => [l.id, l]));
	const pages = new Set(doc.pages.map((p) => p.id));
	if (doc.dividers !== void 0 && !(Array.isArray(doc.dividers) && unique(doc.dividers) && doc.dividers.every((d, i) => d && validId(d.id) && !pages.has(d.id) && Number.isSafeInteger(d.index) && d.index >= 0 && (!i || d.index > doc.dividers[i - 1].index)))) throw Error("Invalid canvas page dividers.");
	if (layers.size !== doc.elements.length || pages.size !== doc.pages.length) throw Error("Duplicate canvas identifiers.");
	for (const layer of layers.values()) {
		if (!pages.has(layer.page)) throw Error("Missing canvas page.");
		const visited = /* @__PURE__ */ new Set([layer.id]);
		let parent = layer.parent;
		while (parent != null) {
			const container = layers.get(parent);
			if (visited.has(parent) || container?.kind !== "Frame" || container.page !== layer.page) throw Error("Invalid layer hierarchy.");
			visited.add(parent);
			parent = container.parent;
		}
	}
	addPinFields(doc);
	return doc;
}
var pageIcons = [
	"flag",
	"globe",
	"pen"
];
function resolve(value, tokens) {
	return value?.startsWith("@") ? tokens.find((t) => "@" + t.id === value)?.value ?? "" : value;
}
function percent(value) {
	return value.endsWith("%") ? value : Number.isFinite(Number(value)) ? Number(value) * 100 + "%" : value;
}
// src/canvasConvert/document.ts
function degrees(value = "0deg") {
	const n = parseFloat(value) || 0;
	if (value.endsWith("turn")) return n * 360;
	if (value.endsWith("grad")) return n * .9;
	if (value.endsWith("rad")) return n * 180 / Math.PI;
	return n;
}
function usesFlow(layer) {
	return !!flowDisplay(layer?.style.display);
}
function fillPaint(color, opacity) {
	return opacity === "100%" ? color : `color-mix(in srgb, ${color} ${opacity}, transparent)`;
}
var paintedFills = /* @__PURE__ */ new Set([
	"Image",
	"Linear",
	"Radial",
	"Conic"
]);
/** A text layer's colour when its only fill is solid, else undefined. */
function solidTextColor(layer, tokens) {
	const fills = layer.effects.filter((e) => e.enabled && e.kind === "Fill");
	if (layer.kind !== "Text" || fills.length !== 1) return;
	const f = Object.fromEntries(Object.entries(fills[0].fields).map(([k, v]) => [k, resolve(v, tokens)]));
	if (paintedFills.has(f.type) || !f.color) return;
	return fillPaint(f.color, percent(f.opacity || "100%"));
}
/** Whether a colour is certainly opaque; anything this can't read counts as not. */
function opaque(color) {
	const c = color.trim().toLowerCase();
	const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(c)?.[1];
	if (hex) return hex.length === 3 || hex.length === 6 || /^(f|ff)$/.test(hex.slice(hex.length === 4 ? 3 : 6));
	const fn = /^(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(([^()]*)\)$/.exec(c);
	if (fn) {
		if (/\bfrom\b/.test(fn[2])) return false;
		const alpha = fn[2].includes("/") ? fn[2].split("/")[1] : fn[2].split(",")[3];
		return alpha === void 0 || ["1", "100%"].includes(alpha.trim());
	}
	return /^[a-z]+$/.test(c) && !notOpaque.has(c);
}
var notOpaque = /* @__PURE__ */ new Set([
	"transparent",
	"currentcolor",
	"inherit",
	"initial",
	"unset",
	"revert"
]);
var colourGlyphs = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u{FE0F}\u{20E3}]/u;
var paintedOverFill = /* @__PURE__ */ new Set([
	"Text stroke",
	"Inner shadow",
	"Border"
]);
/**
* The colour a text layer can paint its glyphs with directly, else undefined and the fill stays
* clipped to the text. That clip costs WebKit an offscreen mask and a transparency layer per text
* run, each tile it repaints. Only where both look the same: an opaque fill, since the mask merges
* overlapping glyphs that a see-through colour would darken; no run with its own colour, paint or
* stroke, since the fill also paints beneath that run's antialiased edges or over its stroke; and
* no colour glyph, which the clip drew as a silhouette.
*/
function plainTextColor(layer, tokens) {
	if (layer.runs?.some((run) => run.style.color || run.style.backgroundImage || run.style.WebkitTextStroke)) return;
	if (colourGlyphs.test(layer.text)) return;
	if (layer.effects.some((e) => e.enabled && paintedOverFill.has(e.kind))) return;
	const color = solidTextColor(layer, tokens);
	if (color && opaque(color) && (typeof CSS === "undefined" || CSS.supports("color", color))) return color;
}
/**
* A layer's paint as CSS. `clipText` keeps every text fill clipped to the text, the paint from
* before `plainTextColor`: for a text being edited, whose selection highlight and caret sit
* differently under glyphs painted as `color`, and for renders nobody sees whose styles are read.
*/
function layerAppearance(layer, tokens, clipText = false) {
	const css = Object.fromEntries(Object.entries(layer.style).map(([k, v]) => [k === "borderRadius" ? "--ce-layer-radius" : k, resolve(v, tokens)]));
	if (flowDisplay(css.display) === "grid") {
		css.gridTemplateColumns ??= "repeat(3, minmax(0, 1fr))";
		css.alignContent = "start";
	}
	const fills = [], shadows = [], filters = [], backdrop = [];
	for (const effect of layer.effects.filter((e) => e.enabled)) {
		const f = Object.fromEntries(Object.entries(effect.fields).map(([k, v]) => [k, resolve(v, tokens)]));
		if (layer.kind === "Vector" && !["Filter", "Backdrop filter"].includes(effect.kind)) continue;
		switch (effect.kind) {
			case "Fill":
				{
					const opacity = percent(f.opacity || "100%");
					const paint = (color) => fillPaint(color, opacity);
					const stops = [
						paint(f.color) + " " + (f.startAt || "0%"),
						...(effect.stops ?? []).map((stop) => paint(resolve(stop.color, tokens)) + " " + stop.at),
						paint(f.end) + " " + (f.endAt || "100%")
					].join(", ");
					if (f.type === "Image") {
						if (f.image?.startsWith("data:image/")) {
							const image = "url(\"" + f.image + "\")";
							const source = opacity === "100%" ? image : `-webkit-cross-fade(linear-gradient(transparent, transparent), ${image}, ${opacity})`;
							fills.push(source + " center / " + f.fit + " no-repeat");
						}
					} else if (f.type === "Linear") fills.push(`linear-gradient(${f.angle}, ${stops})`);
					else if (f.type === "Radial") fills.push(`radial-gradient(${stops})`);
					else if (f.type === "Conic") fills.push(`conic-gradient(from ${f.angle}, ${stops})`);
					else fills.push(`linear-gradient(${paint(f.color)}, ${paint(f.color)})`);
				}
				break;
			case "Shadow":
			case "Inner shadow":
				shadows.push([
					effect.kind === "Inner shadow" ? "inset" : "",
					f.x,
					f.y,
					f.blur,
					f.spread,
					f.color
				].join(" ").trim());
				break;
			case "Filter":
			case "Backdrop filter":
				(effect.kind === "Filter" ? filters : backdrop).push(`${f.type}(${f.amount})`);
				break;
			case "Border": {
				const stroke = `${f.width} ${f.style} ${f.color}`;
				for (const side of [
					"Top",
					"Right",
					"Bottom",
					"Left"
				]) if (!f.sides || f.sides === "All" || f.sides === side) css[`border${side}`] ??= stroke;
				break;
			}
			case "Outline":
				css.outline = `${f.width} ${f.style} ${f.color}`;
				css.outlineOffset = f.offset;
				break;
			case "Text stroke": css.WebkitTextStroke = `${f.width} ${f.color}`;
		}
	}
	if (layer.kind === "Vector") {
		css.pointerEvents = "none";
		for (const key of Object.keys(css)) if (key.endsWith("Radius") || key === "--ce-layer-radius") Reflect.deleteProperty(css, key);
	}
	css.background = fills.join(", ");
	if (layer.kind === "Text") {
		const plain = !clipText && plainTextColor(layer, tokens);
		if (plain) {
			css.background = "";
			css.color = plain;
			if (!css.overflow || css.overflow === "visible") css.overflow = "clip";
		} else {
			css.backgroundClip = "text";
			css.WebkitBackgroundClip = "text";
			css.color = "transparent";
		}
		css.whiteSpace = "pre-wrap";
	}
	css.boxShadow = shadows.join(", ");
	css.filter = filters.join(" ");
	css.backdropFilter = css.WebkitBackdropFilter = backdrop.join(" ");
	return css;
}
function vectorShadowFilter(layer, tokens) {
	return layer.effects.filter((e) => e.enabled && e.kind === "Shadow").map(({ fields }) => {
		const [x, y, blur, color] = [
			"x",
			"y",
			"blur",
			"color"
		].map((k) => resolve(fields[k], tokens));
		const radius = !blur || blur === "0" ? 0 : pixels(blur);
		return `drop-shadow(${x} ${y} ${Number.isFinite(radius) ? `${radius / 2}px` : `calc(${blur} / 2)`} ${color})`;
	}).join(" ");
}
function boardLayerStyle(layer, tokens, inFlow, clipText = false) {
	return {
		...layerAppearance(layer, tokens, clipText),
		position: inFlow ? "relative" : "absolute",
		left: inFlow ? void 0 : layer.x,
		top: inFlow ? void 0 : layer.y,
		flexShrink: 0,
		boxSizing: "border-box"
	};
}
// src/canvasConvert/layerCss.js
/** The one solid paint a layer's fills reduce to, or null when they need a gradient or an image. */
function solidPaint(layer, tokens) {
	const fills = layer.effects.filter((e) => e.enabled && e.kind === "Fill");
	if (fills.length !== 1 || [
		"Linear",
		"Radial",
		"Conic",
		"Image"
	].includes(fills[0].fields.type)) return null;
	const color = resolve(fills[0].fields.color, tokens);
	const opacity = percent(resolve(fills[0].fields.opacity || "100%", tokens));
	return opacity === "100%" ? color : `color-mix(in srgb, ${color} ${opacity}, transparent)`;
}
/** Tidies a board style into code: a single solid fill as a color, no empty values, one border shorthand. */
function codeStyle(layer, tokens, boardStyle) {
	const style = { ...boardStyle };
	const solid = solidPaint(layer, tokens);
	if (solid !== null && layer.kind === "Text") {
		delete style.background;
		delete style.backgroundClip;
		delete style.WebkitBackgroundClip;
		style.color = solid;
		if (style.overflow === "clip") style.overflow = resolve(layer.style?.overflow, tokens);
	} else if (layer.kind === "Text" && !style.background) style.background = "none";
	else if (solid !== null && layer.kind !== "Vector") style.background = solid;
	if (style.WebkitBackdropFilter === style.backdropFilter) delete style.WebkitBackdropFilter;
	const sides = [
		"borderTop",
		"borderRight",
		"borderBottom",
		"borderLeft"
	].map((k) => style[k]);
	if (sides[0] && sides.every((s) => s === sides[0])) {
		for (const k of [
			"borderTop",
			"borderRight",
			"borderBottom",
			"borderLeft"
		]) delete style[k];
		style.border = sides[0];
	}
	for (const [k, v] of Object.entries(style)) if (v === "" || v === void 0 || v === null) delete style[k];
	const defaults = newLayer(layer.kind, "", null, 0, 0).style;
	const flows = [
		"flex",
		"inline-flex",
		"grid",
		"inline-grid"
	].includes(style.display);
	for (const k of Object.keys(style)) {
		if (style[k] !== defaults[k]) continue;
		if (initial.has(k) || k === "overflow" && style[k] === "visible" || layer.kind !== "Frame" && !flows && flowOnly.has(k)) delete style[k];
	}
	return style;
}
var initial = /* @__PURE__ */ new Set([
	"rotate",
	"opacity",
	"mixBlendMode",
	"borderRadius",
	"gap",
	"padding"
]);
var flowOnly = /* @__PURE__ */ new Set([
	"flexDirection",
	"alignItems",
	"justifyContent",
	"flexWrap",
	"gridTemplateColumns",
	"justifyItems"
]);
// src/canvasConvert/openable.ts
var TWICE = "Duplicate canvas identifiers.";
var DAMAGE = [
	TWICE,
	"Invalid layer hierarchy.",
	"This canvas contains unsupported data."
];
/** Whether the layers list may be behind a refused read. Only `openDocument` can tell. */
var maybeLayerDamage = (error) => error instanceof Error && DAMAGE.includes(error.message);
/**
* A saved canvas, repaired where the layers list damaged it (#223), and what was repaired. Any other
* file reads as `readDocument` reads it, and is refused with the same error.
*/
function openDocument(raw) {
	try {
		return {
			doc: readDocument(raw),
			repairs: []
		};
	} catch (error) {
		if (!maybeLayerDamage(error)) throw error;
		try {
			const repaired = repair(JSON.parse(raw));
			if (repaired) return {
				doc: readDocument(JSON.stringify(repaired.doc)),
				repairs: repaired.repairs
			};
		} catch {}
		throw error;
	}
}
var named = (layer) => `“${layer.name}”`;
/** What a copy looks like: all but its place, and the effect ids an ⌥ drag draws anew. */
var look = (layer) => JSON.stringify({
	...layer,
	parent: void 0,
	x: void 0,
	y: void 0
}, (key, value) => key === "effects" || key === "stops" ? value.map((item) => ({
	...item,
	id: ""
})) : value);
var unplaced = (layer) => layer.parent === void 0;
var minted = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/**
* Whether two layers with one id are copies the layers list left, rather than two layers or two
* edits of one. It moved a copy without shifting it on the page, and a rename or a move went to both.
*/
function sameLayer(a, b) {
	if (a.kind !== b.kind || a.page !== b.page || a.name !== b.name || a.group !== b.group) return false;
	if (unplaced(a) || unplaced(b)) return minted.test(a.id);
	const together = a.parent === b.parent;
	if (together && Math.hypot(a.x - b.x, a.y - b.y) > .01) return false;
	if (!a.effects.length && !b.effects.length) return true;
	return a.effects.some((e) => b.effects.some((o) => o.id === e.id)) || minted.test(a.id) && (together || look(a) === look(b));
}
/** Undoes what the layers list did wrong. Null where the file shows other damage. */
function repair(doc) {
	if (doc.elements.some(unplaced)) {
		const placed = {
			...doc,
			elements: doc.elements.map((l) => unplaced(l) ? {
				...l,
				parent: null
			} : l)
		};
		try {
			checkDocument(placed);
			return null;
		} catch (error) {
			if (!(error instanceof Error) || error.message !== TWICE) return null;
		}
	}
	const copies = /* @__PURE__ */ new Map();
	doc.elements.forEach((layer, i) => {
		const seen = copies.get(layer.id);
		if (!seen) copies.set(layer.id, {
			all: [layer],
			first: i,
			last: i
		});
		else {
			seen.all.push(layer);
			seen.last = i;
		}
	});
	const under = /* @__PURE__ */ new Map();
	for (const { id, parent } of doc.elements) {
		const list = under.get(parent);
		if (list) list.push(id);
		else under.set(parent, [id]);
	}
	const drawn = /* @__PURE__ */ new Set([null]);
	for (const id of drawn) for (const child of under.get(id) ?? []) drawn.add(child);
	const doubled = [...copies.values()].filter(({ all }) => all.length > 1 && all[0].kind === "Frame");
	const layers = /* @__PURE__ */ new Map();
	const apart = /* @__PURE__ */ new Map();
	for (const [id, { all }] of copies) {
		let kept = all.at(-1);
		const text = JSON.stringify(kept);
		const others = all.filter((copy) => copy !== kept && JSON.stringify(copy) !== text);
		if (others.length && !doubled.length) return null;
		if (!others.every((copy) => sameLayer(copy, kept))) return null;
		if (!drawn.has(kept.parent)) {
			const placed = others.filter((copy) => drawn.has(copy.parent)).at(-1) ?? [...others, kept].filter((copy) => !unplaced(copy)).at(-1);
			if (!placed) return null;
			kept = {
				...kept,
				parent: placed.parent,
				x: placed.x,
				y: placed.y
			};
		}
		layers.set(id, kept);
		apart.set(id, others);
	}
	const children = /* @__PURE__ */ new Map();
	for (const layer of layers.values()) {
		const list = children.get(layer.parent);
		if (list) list.push(layer);
		else children.set(layer.parent, [layer]);
	}
	const repairs = [];
	const holderOf = (id) => id === null ? "on the page" : layers.has(id) ? "in " + named(layers.get(id)) : "in a layer that is gone from the file";
	for (const [id, { all }] of copies) {
		if (all.length === 1) continue;
		const kept = layers.get(id), others = apart.get(id);
		const within = kept.parent !== null && copies.get(kept.parent);
		if (!others.length && within && within.all.length > 1) continue;
		const holders = new Set([...all.filter((copy) => !unplaced(copy)), kept].map((copy) => copy.parent));
		const held = children.get(id)?.some((l) => copies.get(l.id).all.length > 1);
		const times = all.length === 2 ? "twice" : all.length + " times";
		const where = holders.size > 1 ? `, ${[...holders].map(holderOf).join(" and ")}` : held ? ", with layers inside it" : "";
		const differs = others.some((copy) => look(copy) !== look(kept));
		repairs.push(`${named(kept)} was in the file ${times}${where}. The copy ${holders.size > 1 || all.some(unplaced) ? holderOf(kept.parent) : "in front"} is kept${differs ? ", with the look of the last one" : ""}.`);
	}
	/** The doubled frame whose layers are stored round place `i`, for one whose own parent is gone. */
	const spans = doubled.map(({ all: [frame] }) => {
		const inside = /* @__PURE__ */ new Set([frame.id]);
		let from = Infinity, to = 0;
		for (const id of inside) {
			from = Math.min(from, copies.get(id).first);
			to = Math.max(to, copies.get(id).last);
			for (const l of children.get(id) ?? []) inside.add(l.id);
		}
		return {
			frame,
			from,
			to
		};
	}).sort((a, b) => a.to - a.from - (b.to - b.from));
	const frameAround = (i, page) => spans.find((s) => s.frame.page === page && s.from < i && i < s.to)?.frame.id ?? null;
	const beside = /* @__PURE__ */ new Map();
	const kept = [];
	for (const [i, { id }] of doc.elements.entries()) {
		if (copies.get(id).last !== i) continue;
		const layer = layers.get(id);
		let { x, y, parent } = layer;
		const passed = /* @__PURE__ */ new Set();
		let holder = parent === null ? void 0 : layers.get(parent);
		const direct = holder;
		while (holder && holder.kind !== "Frame") {
			if (passed.has(holder) || holder.page !== layer.page) return null;
			passed.add(holder);
			x += holder.x;
			y += holder.y;
			parent = holder.parent;
			holder = parent === null ? void 0 : layers.get(parent);
		}
		if (parent !== null && !holder) {
			if (!doubled.length) return null;
			parent = frameAround(i, layer.page);
			if (!passed.size) repairs.push(`${named(layer)} was inside a layer that is gone from the file, and is now ${holderOf(parent)}.`);
		}
		const placed = parent === layer.parent ? layer : {
			...layer,
			parent,
			x,
			y
		};
		if (!direct || !passed.size) {
			kept.push(placed);
			continue;
		}
		repairs.push(`${named(layer)} was inside ${named(direct)}, which is not a frame, and is now in front of it.`);
		const list = beside.get(direct.id);
		if (list) list.push(placed);
		else beside.set(direct.id, [placed]);
	}
	if (doubled.length) repairs.push("An older version of Carbon could lose a layer when it saved a frame twice, so one may be missing.");
	const withBeside = (layer) => [layer, ...(beside.get(layer.id) ?? []).flatMap(withBeside)];
	return {
		doc: {
			...doc,
			elements: kept.flatMap(withBeside)
		},
		repairs
	};
}
export { boardLayerStyle, codeStyle, degrees, openDocument, pathFill, percent, resolve, segments, spanStyle, usesFlow, vectorShadowFilter };
