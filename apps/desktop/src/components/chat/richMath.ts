import type { MathPlugin } from "streamdown";

// Keep prices and unfinished display equations literal without altering code.
export function guardMath(markdown: string): { text: string; math: boolean } {
  if (!markdown.includes("$")) return { text: markdown, math: false };
  let math = false;
  const out: string[] = [];
  let prose: string[] = [];
  let fence: { char: string; size: number } | null = null;
  const flush = () => {
    if (!prose.length) return;
    const guarded = guardProse(prose.join("\n"));
    math ||= guarded.math;
    out.push(guarded.text);
    prose = [];
  };
  for (const line of markdown.split("\n")) {
    const marker = /^\s*(?:>\s*|(?:[-*+]|\d+[.)])\s+)*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      out.push(line);
      if (marker && marker[0] === fence.char && marker.length >= fence.size && !line.slice(line.indexOf(marker) + marker.length).trim()) fence = null;
      continue;
    }
    if (marker && !(marker[0] === "`" && line.slice(line.indexOf(marker) + marker.length).includes("`"))) {
      flush();
      fence = { char: marker[0], size: marker.length };
      out.push(line);
      continue;
    }
    if (/^(?:    |\t)/.test(line) && !prose.at(-1)?.trim()) {
      flush();
      out.push(line);
      continue;
    }
    prose.push(line);
  }
  flush();
  return { text: out.join("\n"), math };
}

function guardProse(text: string): { text: string; math: boolean } {
  let math = false;
  const url = /(?:https?:\/\/|www\.)[^\s<>`]+/iy;
  let out = "";
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === "\\") {
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (char === "`") {
      const run = runOf(text, i, "`");
      const close = closingTicks(text, i + run, run);
      const end = close === -1 ? i + run : close + run;
      out += text.slice(i, end);
      i = end;
      continue;
    }
    // GFM includes a backslash in a bare link's destination.
    if (/[hw]/i.test(char)) {
      url.lastIndex = i;
      const link = url.exec(text);
      if (link) {
        out += link[0];
        i = url.lastIndex;
        continue;
      }
    }
    if (char !== "$") {
      out += char;
      i++;
      continue;
    }
    const run = runOf(text, i, "$");
    if (run >= 2) {
      const close = nextDollar(text, i + run, false, run);
      if (close === -1) {
        out += "\\$".repeat(run);
        i += run;
      } else {
        out += text.slice(i, close + run);
        i = close + run;
        math = true;
      }
      continue;
    }
    const close = closesInline(text, i);
    if (close === -1) {
      out += "\\$";
      i++;
    } else {
      out += text.slice(i, close + 1);
      i = close + 1;
      math = true;
    }
  }
  return { text: out, math };
}

/// Where the single `$` at `open` closes, or -1 where it is no math at all.
function closesInline(text: string, open: number): number {
  const first = text[open + 1];
  if (!first || /\s/.test(first) || text[open - 1] === "/") return -1;
  const close = nextDollar(text, open + 1, true, 1);
  if (close === -1 || text[close + 1] === "$") return -1;
  if (/\s/.test(text[close - 1]) || /[\p{L}\d_]/u.test(text[close + 1] ?? "")) return -1;
  // A price can precede a formula. Keep "$5 for $x$" separate while accepting "$2 + 3$".
  if (/\d/.test(first) && /^[\d,.]+\s+[\p{L}\d]/u.test(text.slice(open + 1, close))) return -1;
  return close;
}

/// The next unescaped run of at least `size` dollars, -1 past a blank line
/// when `paragraph` holds the search to one paragraph.
function nextDollar(text: string, from: number, paragraph: boolean, size: number): number {
  for (let i = from; i < text.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (text[i] === "`") return -1;
    if (paragraph && text[i] === "\n" && /^\n[ \t]*(?:\n|$)/.test(text.slice(i, i + 80))) return -1;
    if (text[i] === "$" && runOf(text, i, "$") >= size) return i;
  }
  return -1;
}

function runOf(text: string, at: number, char: string): number {
  let end = at;
  while (text[end] === char) end++;
  return end - at;
}

function closingTicks(text: string, from: number, size: number): number {
  for (let i = from; i < text.length; ) {
    if (text[i] !== "`") {
      i++;
      continue;
    }
    const run = runOf(text, i, "`");
    if (run === size) return i;
    i += run;
  }
  return -1;
}

let mathPlugin: MathPlugin | undefined;
let mathLoad: Promise<MathPlugin> | null = null;

/// The KaTeX plugin once loaded, `undefined` before.
export function loadedMath(): MathPlugin | undefined {
  return mathPlugin;
}

/// KaTeX loads on the first message holding math, never with the app. Single
/// dollars are on, since `guardMath` has already escaped the ones that are prices.
export function loadMath(): Promise<MathPlugin> {
  mathLoad ??= Promise.all([import("@streamdown/math"), import("katex-streamdown/dist/katex.min.css")]).then(([{ createMathPlugin }]) => {
    const plugin = createMathPlugin({ singleDollarTextMath: true });
    const [rehype, options] = plugin.rehypePlugin as [unknown, Record<string, unknown>];
    mathPlugin = { ...plugin, rehypePlugin: [rehype, { ...options, trust: false, strict: "ignore" }] } as MathPlugin;
    return mathPlugin;
  });
  mathLoad.catch(() => {
    mathLoad = null;
  });
  return mathLoad;
}
