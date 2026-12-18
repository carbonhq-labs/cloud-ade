// node scripts/canvas-bench/profile.mjs <results-dir> [--top N]
// Splits each Instruments Time Profiler trace the benchmark recorded (<canvas>-<scenario>-<process>.trace)
// into where the CPU went: JS, style, layout, paint, compositing (layer commit), hit testing, GC and
// the rest, by the innermost WebKit frame on each sampled stack. Style or layout reached from inside
// JS is a forced (synchronous) layout, and is counted apart. Writes profile.md beside the traces.
import { execFileSync } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const topN = Number(process.argv[process.argv.indexOf("--top") + 1]) || 8;
if (!dir) throw Error("usage: node scripts/canvas-bench/profile.mjs <results-dir>");

// Innermost match wins, so a paint that decodes an image is paint and a layout read from JS is layout.
const buckets = [
  ["gc", /JSC::(Heap|MarkedSpace|SlotVisitor|GCActivity|Collect|FullGC|EdenGC)|bmalloc|libpas|pas_/],
  ["hit-test", /HitTest|hitTest|elementFromPoint|EventHandler::(mouseMoved|handleMouseMove)/],
  ["style", /Style::|StyleResolver|resolveStyle|updateStyleIfNeeded|RenderTreeUpdater|ElementRuleCollector|SelectorChecker|CSSParser|CSSProperty|StyleProperties|MutableStyleProperties|CSSStyleDeclaration|setProperty|PropertyCascade|Style::Builder|invalidateStyle|StyleInvalidat/],
  ["layout", /LocalFrameView::layout|FrameView::layout|::layout\b|::layoutBlock|LayoutIntegration|Layout::|RenderBox::|RenderBlock|RenderFlexibleBox|RenderGrid|RenderText|LayoutContext|updateLayerPositions|RenderLayer::update|computeLogical|updateLayout|ResizeObserver|IntersectionObserver/],
  ["paint", /::paint|Paint|DisplayList|GraphicsContext|ImageDecoder|ImageSource|BitmapImage|drawImage|CGContext|CG::|ripc|RIP|argb32|vImage|AppleJPEG|JPEG|PNG|decode|CoreGraphics|QuartzCore.*Image|TextPainter|FontCascade|CTLine|CTFont|TBaseFont|GlyphDisplay/],
  ["composite", /RemoteLayerTree|RenderLayerCompositor|RenderLayerBacking|GraphicsLayer|PlatformCALayer|TileController|TileGrid|CA::|CALayer|CATransaction|commitLayers|flushLayers|LayerTreeContext|CompositingCoordinator|updateCompositingLayers|ScrollingTree|ScrollingCoordinator|RemoteImageBuffer|IPC::|encode/],
  ["js", /JSC::|llint|LLInt|jit|JIT|JSObject|JSValue|JSFunction|JSCell|Interpreter|js_|JSDOM|WebCore::JS|Bindings|op_|baseline|DFG|FTL|0x[0-9a-f]+$/],
];
const classify = (frames) => {
  for (const f of frames) for (const [name, re] of buckets) if (re.test(f)) return name;
  return "other";
};
const underJs = (frames) => frames.some((f) => /JSC::|llint|LLInt|JIT|0x[0-9a-f]{6,}$/.test(f));

/** Reads xctrace's XML, where any element may be written once with an id and later as a ref. */
function samples(xml) {
  const byId = new Map();
  const out = [];
  const rowRe = /<row>([\s\S]*?)<\/row>/g;
  const tagRe = /<(\w[\w-]*)\b([^>]*?)(\/?)>|<\/(\w[\w-]*)>/g;
  const attr = (s, k) => new RegExp(`\\b${k}="([^"]*)"`).exec(s)?.[1];
  for (const row of xml.matchAll(rowRe)) {
    // A tiny tree per row: enough to resolve refs and read thread, weight and backtrace frames.
    const stack = [{ tag: "row", kids: [] }];
    for (const m of row[1].matchAll(tagRe)) {
      if (m[4]) {
        const node = stack.pop();
        if (node.id) byId.set(node.id, node);
        continue;
      }
      const [, tag, attrs, selfClose] = m;
      const ref = attr(attrs, "ref");
      const node = ref ? byId.get(ref) ?? { tag, kids: [] } : { tag, attrs, id: attr(attrs, "id"), name: attr(attrs, "name"), fmt: attr(attrs, "fmt"), kids: [] };
      stack.at(-1).kids.push(node);
      if (!selfClose && !ref) stack.push(node);
      else if (!ref && node.id) byId.set(node.id, node);
    }
    const kids = stack[0].kids;
    const thread = kids.find((k) => k.tag === "thread");
    const weight = kids.find((k) => k.tag === "weight");
    const bt = kids.find((k) => k.tag === "backtrace" || k.tag === "tagged-backtrace");
    const ns = Number(/>(\d+)</.exec(row[1].slice(row[1].indexOf("<weight")))?.[1]) || 1e6;
    const frames = bt ? bt.kids.filter((k) => k.tag === "frame").map((f) => decode(f.name ?? f.fmt ?? "")) : [];
    out.push({ thread: decode(thread?.fmt ?? ""), ms: (weight?.fmt && parseWeight(weight.fmt)) || ns / 1e6, frames });
  }
  return out;
}
const decode = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
const parseWeight = (fmt) => {
  const m = /([\d.]+)\s*(ms|µs|us|s)\b/.exec(fmt);
  if (!m) return 0;
  return Number(m[1]) * (m[2] === "s" ? 1000 : m[2] === "ms" ? 1 : 0.001);
};

const lines = ["# Native profiles", "", "CPU time from Instruments' Time Profiler, by the innermost WebKit frame on each sample. `forced` is style or layout reached from inside JS. `main` is the main thread alone; other threads are summed beside it.", ""];
const traces = readdirSync(dir).filter((f) => f.endsWith(".trace")).sort();
const summary = [];
for (const trace of traces) {
  let xml;
  try {
    xml = execFileSync("xcrun", ["xctrace", "export", "--input", join(dir, trace), "--xpath", '/trace-toc/run[@number="1"]/data/table[@schema="time-profile"]'], { encoding: "utf8", maxBuffer: 2 ** 31 });
  } catch (e) {
    lines.push(`## ${trace}`, "", "export failed: " + String(e.message).split("\n")[0], "");
    continue;
  }
  const all = samples(xml);
  // The GPU process rasterizes on its own work queues, not its main thread, so it is read whole.
  const gpu = trace.includes("-gpu");
  const main = gpu ? all : all.filter((s) => /Main Thread/i.test(s.thread));
  const total = (xs) => xs.reduce((a, s) => a + s.ms, 0);
  const split = {};
  let forced = 0;
  for (const s of main) {
    const b = classify(s.frames);
    split[b] = (split[b] ?? 0) + s.ms;
    if ((b === "style" || b === "layout") && underJs(s.frames.slice(1))) forced += s.ms;
  }
  const leaf = new Map();
  for (const s of main) {
    const name = s.frames[0] ?? "?";
    leaf.set(name, (leaf.get(name) ?? 0) + s.ms);
  }
  const threads = new Map();
  for (const s of all) {
    const t = s.thread.replace(/\s*0x[0-9a-f]+.*$/, "");
    threads.set(t, (threads.get(t) ?? 0) + s.ms);
  }
  const r = (n) => Math.round(n);
  summary.push({ trace, main: r(total(main)), ...Object.fromEntries(Object.entries(split).map(([k, v]) => [k, r(v)])), forced: r(forced) });
  lines.push(
    `## ${trace}`,
    "",
    `main thread ${r(total(main))} ms of ${r(total(all))} ms sampled · ` + Object.entries(split).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${r(v)}`).join(" · ") + ` · forced style/layout ${r(forced)}`,
    "",
    "Hottest leaf frames on the main thread:",
    ...[...leaf].sort((a, b) => b[1] - a[1]).slice(0, topN).map(([n, v]) => `- ${r(v)} ms ${n.slice(0, 140)}`),
    "",
    "Threads: " + [...threads].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([t, v]) => `${t} ${r(v)}`).join(" · "),
    "",
    ...[...threads]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .flatMap(([t]) => {
        // Inclusive time per WebKit/JSC frame on this thread: says what a worker or queue was doing.
        const incl = new Map();
        for (const s of all.filter((x) => x.thread.replace(/\s*0x[0-9a-f]+.*$/, "") === t))
          for (const f of new Set(s.frames.filter((f) => /^(WebCore|WebKit|JSC|IPC|WTF)::/.test(f)).map((f) => f.replace(/\(.*$/, ""))))
            incl.set(f, (incl.get(f) ?? 0) + s.ms);
        const top = [...incl].sort((a, b) => b[1] - a[1]).slice(0, topN);
        return top.length ? [`Inclusive on ${t}:`, ...top.map(([n, v]) => `- ${r(v)} ms ${n.slice(0, 120)}`), ""] : [];
      }),
  );
}
const cols = ["main", "js", "style", "layout", "forced", "paint", "composite", "hit-test", "gc", "other"];
lines.splice(4, 0, "| trace | " + cols.join(" | ") + " |", "|" + " --- |".repeat(cols.length + 1), ...summary.map((s) => `| ${s.trace.replace(".trace", "")} | ${cols.map((c) => s[c] ?? 0).join(" | ")} |`), "");
writeFileSync(join(dir, "profile.md"), lines.join("\n"));
console.log(lines.slice(0, 6 + summary.length).join("\n"));
