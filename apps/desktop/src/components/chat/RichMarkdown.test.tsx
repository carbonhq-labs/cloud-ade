// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CustomRendererProps } from "streamdown";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";

const { render: mermaidRender } = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock("@streamdown/mermaid", () => ({
  createMermaidPlugin: () => ({
    name: "mermaid",
    type: "diagram",
    language: "mermaid",
    getMermaid: () => ({ initialize() {}, render: mermaidRender }),
  }),
}));
vi.mock("@/lib/transport", () => ({
  invoke: vi.fn(() => Promise.reject(new Error("no backend"))),
  fileSrc: (path: string) => path,
  qualify: (path: string) => path,
  serverOfSession: () => "local",
  splitPath: (path: string) => ({ server: "local", path }),
  displayPath: (path: string) => path,
}));

import { Markdown } from "./Markdown";
import { loadMath } from "./richMath";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  mermaidRender.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

async function draw(props: ComponentProps<typeof Markdown>) {
  await act(async () => {
    root.render(
      <TooltipProvider>
        <Markdown {...props} />
      </TooltipProvider>,
    );
  });
  // Lazy plugins and diagram renders settle over a few ticks.
  for (let i = 0; i < 5; i++) await act(() => new Promise((r) => setTimeout(r, 0)));
}

function button(name: string, scope: ParentNode = container) {
  const found = [...scope.querySelectorAll("button")].find((b) => b.textContent === name || b.getAttribute("aria-label") === name);
  if (!found) throw new Error(`no button ${name}`);
  return found;
}

const MERMAID = "```mermaid\ngraph TD\n  A --> B\n```";

describe("Markdown without rich", () => {
  it("keeps fences as code and dollars as text", async () => {
    await draw({ children: `${MERMAID}\n\nArea is $x^2$.` });
    expect(container.querySelector("[data-rich-block]")).toBeNull();
    expect(container.querySelector("[data-streamdown=code-block]")?.textContent).toContain("A --> B");
    expect(container.querySelector(".katex")).toBeNull();
    expect(container.textContent).toContain("$x^2$");
    expect(mermaidRender).not.toHaveBeenCalled();
  });
});

describe("rich math", () => {
  beforeEach(async () => {
    await loadMath();
  });

  it("typesets inline and display math with KaTeX", async () => {
    await draw({ rich: true, children: "Energy is $E = mc^2$.\n\n$$\n\\frac{a}{b}\n$$" });
    expect(container.querySelectorAll(".katex").length).toBe(2);
    expect(container.querySelector(".katex-display")).not.toBeNull();
  });

  it("reads prices as prices", async () => {
    await draw({ rich: true, children: "It costs $5 and $10, or $1,200 a year." });
    expect(container.querySelector(".katex")).toBeNull();
    expect(container.textContent).toContain("It costs $5 and $10, or $1,200 a year.");
  });

  it("keeps quoted shell examples literal alongside numeric equations and prices", async () => {
    await draw({ rich: true, children: "> ~~~sh\n> echo $HOME\n> ~~~\n\nPay $5 for $2 + 3$ items." });
    expect(container.querySelector("[data-streamdown=code-block]")?.textContent).toContain("echo $HOME");
    expect(container.textContent).toContain("Pay $5 for");
    expect(container.querySelector(".katex annotation")?.textContent).toBe("2 + 3");
  });

  it("shows a display equation still streaming as text, with no stray closer", async () => {
    await draw({ rich: true, streaming: true, children: "Here:\n\n$$\n\\frac{1}{" });
    expect(container.querySelector(".katex")).toBeNull();
    expect(container.textContent).toContain("$$");
    expect(container.textContent?.trim().endsWith("\\frac{1}{")).toBe(true);
  });

  it("keeps variables, paths and URL parameters literal alongside a formula", async () => {
    const link = "https://x.com/a?$top=5";
    await draw({ rich: true, children: "Set $FOO or use `$BAR`\n\nroutes/$id.tsx and routes/$slug.tsx\n\n" + link + " and $y^2$" });
    expect(container.querySelector("[data-streamdown=inline-code]")?.textContent).toBe("$BAR");
    expect(container.textContent).toContain("Set $FOO or use $BAR");
    expect(container.textContent).toContain("routes/$id.tsx and routes/$slug.tsx");
    expect(container.querySelector("a")?.getAttribute("href")).toBe(link);
    expect(container.querySelectorAll(".katex")).toHaveLength(1);
    expect(container.querySelector(".katex annotation")?.textContent).toBe("y^2");
  });

  it("leaves dollars in code alone", async () => {
    await draw({ rich: true, children: "Run `echo $HOME` then:\n\n```sh\necho $5 $x$\n```" });
    expect(container.querySelector(".katex")).toBeNull();
    expect(container.querySelector("[data-streamdown=inline-code]")?.textContent).toBe("echo $HOME");
    expect(container.querySelector("pre")?.textContent).toContain("echo $5 $x$");
    expect(container.textContent).not.toContain("\\$");
  });
});

describe("rich Mermaid", () => {
  it("shows an unfinished fence as source and never tries to draw it", async () => {
    await draw({ rich: true, streaming: true, children: "```mermaid\ngraph TD\n  A -->" });
    expect(mermaidRender).not.toHaveBeenCalled();
    expect(container.querySelector("[role=status]")).toBeNull();
    expect(container.textContent).toContain("A -->");
  });

  it("draws a finished diagram, switches to source, and expands with zoom", async () => {
    mermaidRender.mockResolvedValue({ svg: '<svg data-test="diagram"><text>A to B</text></svg>' });
    await draw({ rich: true, children: MERMAID });
    expect(mermaidRender).toHaveBeenCalledWith(expect.stringMatching(/^carbon-mermaid-/), "graph TD\n  A --> B\n");
    expect(container.querySelector("[data-mermaid-diagram] svg")).toBeNull();
    expect(container.querySelector("[data-mermaid-diagram] img")?.getAttribute("src")).toContain(encodeURIComponent("A to B"));

    await act(async () => button("Source").click());
    expect(container.querySelector("[data-mermaid-diagram]")).toBeNull();
    expect(container.querySelector("[data-streamdown=code-block]")?.textContent).toContain("A --> B");
    await act(async () => button("Diagram").click());

    await act(async () => button("Expand diagram").click());
    const zoomed = () => document.body.querySelector("[data-mermaid-zoom]");
    expect(zoomed()?.querySelector("img")?.getAttribute("src")).toContain(encodeURIComponent("A to B"));
    expect(zoomed()?.getAttribute("data-mermaid-zoom")).toBe("1");
    await act(async () => button("Zoom in", document.body).click());
    expect(zoomed()?.getAttribute("data-mermaid-zoom")).toBe("1.25");
    await act(async () => button("Zoom out", document.body).click());
    await act(async () => button("Zoom out", document.body).click());
    expect(zoomed()?.getAttribute("data-mermaid-zoom")).toBe("0.75");
  });

  it("encodes Mermaid HTML labels as XML for the SVG image", async () => {
    mermaidRender.mockResolvedValue({ svg: '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>Install<br>two&nbsp;deps</div></foreignObject></svg>' });
    await draw({ rich: true, children: "```mermaid\nflowchart LR\n A[Install<br/>two&nbsp;deps] --> B\n```" });
    const src = container.querySelector("[data-mermaid-diagram] img")?.getAttribute("src") ?? "";
    const xml = decodeURIComponent(src.slice(src.indexOf(",") + 1));
    expect(xml).toContain("Install");
    expect(xml).not.toContain("&nbsp;");
    expect(xml).not.toContain("<br>two");
  });

  it("falls back to the source when Mermaid refuses the diagram", async () => {
    mermaidRender.mockRejectedValue(new Error("Parse error"));
    await draw({ rich: true, children: "```mermaid\nnot a diagram at all\n```" });
    expect(container.querySelector("[role=status]")?.textContent).toMatch(/could not be drawn/);
    expect(container.querySelector("[data-streamdown=code-block]")?.textContent).toContain("not a diagram at all");
    expect(container.querySelector("[data-mermaid-diagram]")).toBeNull();
  });
});

describe("rich SVG and Markdown fences", () => {
  it("previews SVG only through an image, never as live markup", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><circle r="4"/></svg>';
    await draw({ rich: true, children: "```svg\n" + svg + "\n```" });
    const img = container.querySelector<HTMLImageElement>("[data-rich-block=svg] img");
    expect(img?.getAttribute("src")).toBe(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    expect(container.querySelector("svg[onload], circle, script")).toBeNull();
    await act(async () => button("Source").click());
    expect(container.querySelector("[data-rich-block=svg] img")).toBeNull();
    expect(container.querySelector("[data-streamdown=code-block]")?.textContent).toContain("<circle");
  });

  it("shows a Markdown fence as source until Preview renders it", async () => {
    await draw({ rich: true, children: "```markdown\n# Title\n\nSome **bold** text\n```" });
    expect(container.querySelector("[data-markdown-preview]")).toBeNull();
    expect(container.querySelector("[data-streamdown=code-block]")?.textContent).toContain("**bold**");
    await act(async () => button("Preview").click());
    for (let i = 0; i < 3; i++) await act(() => new Promise((r) => setTimeout(r, 0)));
    const preview = container.querySelector("[data-markdown-preview]");
    expect(preview?.querySelector("[data-streamdown=strong]")?.textContent).toBe("bold");
    expect(preview?.querySelector("h1")?.textContent).toBe("Title");
  });

  it("keeps HTML fences and raw HTML as they were", async () => {
    await draw({ rich: true, children: '```html\n<div class="x">hi</div>\n```\n\n[Docs](https://example.com)' });
    expect(container.querySelector("div.x")).toBeNull();
    expect(container.querySelector("[data-streamdown=code-block]")?.textContent).toContain('<div class="x">hi</div>');
    const link = container.querySelector("a");
    expect(link?.getAttribute("href")).toBe("https://example.com/");
    expect(link?.className).toContain("text-primary");
  });
});

describe("caller renderers", () => {
  it("win a language the rich set also claims", async () => {
    const Artifact = ({ code }: CustomRendererProps) => <div data-artifact="">{code}</div>;
    const renderers = [{ language: "mermaid", component: Artifact }];
    await draw({ rich: true, renderers, children: MERMAID });
    expect(container.querySelector("[data-artifact]")?.textContent).toBe("graph TD\n  A --> B\n");
    expect(mermaidRender).not.toHaveBeenCalled();
  });

  it("apply without rich too", async () => {
    const Artifact = ({ code }: CustomRendererProps) => <div data-artifact="">{code}</div>;
    await draw({ renderers: [{ language: "chart", component: Artifact }], children: "```chart\n{}\n```" });
    expect(container.querySelector("[data-artifact]")?.textContent).toBe("{}\n");
  });
});

describe("animated", () => {
  it("is forwarded to Streamdown while streaming", async () => {
    await draw({ streaming: true, animated: { animation: "fadeIn" }, children: "Hello there world" });
    expect(container.querySelector("[data-sd-animate]")).not.toBeNull();
    await draw({ streaming: true, children: "Hello there world" });
    expect(container.querySelector("[data-sd-animate]")).toBeNull();
  });
});
