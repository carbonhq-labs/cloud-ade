import { Plug, AppWindow, ChartNoAxesColumn, FileDiff, FileText, Image, PenTool, Sheet } from "lucide-react";

export const items = {
  browser: { name: "Task viewer", icon: AppWindow, kind: "Browser" },
  canvas: { name: "Retry flow", icon: PenTool, kind: "Canvas" },
  access: { name: "Connection check", icon: Plug, kind: "Artifact" },
  checks: { name: "Viewer checks", icon: ChartNoAxesColumn, kind: "Artifact" },
  csv: { name: "checks.csv", icon: Sheet, kind: "Spreadsheet" },
  guide: { name: "summarize.md", icon: FileText, kind: "Markdown" },
  diagram: { name: "summarize.svg", icon: Image, kind: "Image" },
  changes: { name: "Changes", icon: FileDiff, kind: "Thread" },
};

export type PageId = `page-${number}`;
export type Output = keyof typeof items | PageId;
export type Page = { title: string; markdown: string; previous?: string };
export type Pages = Record<PageId, Page>;
export type Tabs = { open: Output[]; active?: Output };
export const emptyTabs: Tabs = { open: [] };

export function isPage(id: Output): id is PageId {
  return id.startsWith("page-");
}

export function describe(id: Output, pages: Pages) {
  return isPage(id) ? { name: pages[id].title || "Untitled", kind: "Page", icon: FileText } : items[id];
}

export function activate(tabs: Tabs, active?: Output): Tabs {
  const open = active !== undefined && !tabs.open.includes(active) ? [...tabs.open, active] : tabs.open;
  return { open, active };
}

export function closeOutput(tabs: Tabs, id: Output): Tabs {
  const index = tabs.open.indexOf(id);
  const open = tabs.open.filter(key => key !== id);
  return { open, active: tabs.active === id ? open[index] ?? open[index - 1] : tabs.active };
}

const intro = `The last request returned **429** with a Retry-After header. Keep the public API unchanged.

## Pick up the fix

- [ ] Review the staged diff
- [ ] Run the retry tests
- [ ] Check that the client waits before sending a second request

## Offline example

Run \`node examples/summarize.mjs\` from the checkout root. The sample contains two messages and requests three services. It needs no credentials.`;

const evidence = `## Viewer checks

Switch to Messages and filter by Assistant. Only the 429 response should remain. A search for \`timeout\` should return no matches. Clear the search to recover the previous filter.`;

export const handoffPage: Page = { title: "Retry handoff", markdown: intro + "\n\n" + evidence, previous: intro };

export function pageFromRequest(text: string, previous?: Page, summary?: string): Page {
  const quoted = text.match(/["“]([^"”]+)["”]/)?.[1];
  if (previous && /\b(update|revise|append|add to|edit)\b/i.test(text)) {
    const addition = quoted || summary || (previous.markdown.includes(evidence) ? "## Next run\n\nCapture the response headers and record the time between attempts." : evidence);
    return { ...previous, previous: previous.markdown, markdown: previous.markdown + "\n\n" + addition };
  }
  const title = quoted || text.match(/\b(?:called|titled|named|about|for)\s+(.+?)\.?$/i)?.[1];
  return { title: title || (summary ? "Crew update" : "Viewer QA"), markdown: summary || evidence + "\n\n" + intro };
}

export function requestedOutputs(prompt: string): Output[] {
  if (/\bthreads?\b/i.test(prompt) && /\b(start|launch|spawn|run)\b/i.test(prompt)) return [];
  const outputs: Output[] = [];
  if (/\b(connections|integrations)\b/i.test(prompt)) outputs.push("access");
  if (/\b(browser|browse|webpage|web page|website|viewer|html)\b/i.test(prompt)) outputs.push("browser");
  if (/\b(canvas|draw|flowchart)\b/i.test(prompt)) outputs.push("canvas");
  if (/\b(artifact|chart|interactive|dashboard)\b/i.test(prompt)) outputs.push("checks");
  if (/\b(csv|spreadsheet)\b/i.test(prompt)) outputs.push("csv");
  if (/\b(changes|diff)\b/i.test(prompt)) outputs.push("changes");
  if (/\b(guide|quickstart|markdown)\b/i.test(prompt)) outputs.push("guide");
  if (/\b(image|svg|diagram)\b/i.test(prompt) && !outputs.includes("canvas")) outputs.push("diagram");
  if (/\b(page|document|report|doc)\b/i.test(prompt) && !/\b(web page|html page)\b/i.test(prompt)) outputs.push("page-0");
  return outputs;
}
