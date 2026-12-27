// @vitest-environment happy-dom
import guard from "./artifactGuard.js?raw";
import { Window as HappyWindow } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ARTIFACT_CSP, ARTIFACT_SANDBOX, MAX_ARTIFACT_HEIGHT, MIN_ARTIFACT_HEIGHT, artifactDocument, artifactRuntime, artifactShell,
  artifactShellRuntime, clampHeight, isArtifactMessage,
} from "./htmlArtifactDocument";
import { readArtifactTheme, safeColor, type ArtifactTheme } from "./htmlArtifactTheme";

const theme: ArtifactTheme = {
  scheme: "dark",
  colors: { background: "#111", foreground: "#eee", "muted-foreground": "#999", border: "rgb(255 255 255 / 0.1)", primary: "oklch(0.9 0.02 250)" },
};

describe("the frame document", () => {
  it("runs with scripts alone and an opaque origin", () => {
    expect(ARTIFACT_SANDBOX).toBe("allow-scripts");
  });

  it("forbids every way out: network, forms, frames, workers, plugins and base changes", () => {
    const directives = Object.fromEntries(ARTIFACT_CSP.split("; ").map(d => [d.split(" ")[0], d.split(" ").slice(1).join(" ")]));
    expect(directives).toEqual({
      "default-src": "'none'",
      "script-src": "'unsafe-inline' 'unsafe-eval'",
      "style-src": "'unsafe-inline'",
      "img-src": "data: blob:",
      "font-src": "data:",
      "media-src": "data: blob:",
      "connect-src": "'none'",
      "form-action": "'none'",
      "frame-src": "'none'",
      "child-src": "'none'",
      "worker-src": "'none'",
      "object-src": "'none'",
      "manifest-src": "'none'",
      "base-uri": "'none'",
    });
    expect(ARTIFACT_CSP).not.toMatch(/https?:|\*|'self'/);
  });

  it("puts the doctype, CSP and runtime ahead of the visual's own markup", () => {
    const html = '<!doctype html><html lang="en"><head><script src="https://cdn.example/x.js"></script></head><body>hi</body></html>';
    const doc = artifactDocument(html, theme);
    expect(doc.startsWith("<!doctype html>")).toBe(true);
    const csp = doc.indexOf(`<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">`);
    const runtime = doc.indexOf("<script>(");
    expect(csp).toBeGreaterThan(0);
    expect(csp).toBeLessThan(runtime);
    expect(doc.indexOf(guard)).toBeGreaterThan(runtime);
    expect(doc.indexOf("\\u003c!doctype html>")).toBeGreaterThan(doc.indexOf(guard));
    expect(doc).not.toContain(html);
    expect(doc.match(/<\/script>/g)).toHaveLength(1);
    expect(doc).toContain('<meta http-equiv="x-dns-prefetch-control" content="off">');
  });

  it("parses with the CSP in the head even when the visual brings its own document", () => {
    const win = new HappyWindow({ settings: { disableJavaScriptEvaluation: true } });
    const parsed = new win.DOMParser().parseFromString(artifactDocument('<!doctype html><html lang="en"><head><title>T</title></head><body><p id="v">v</p></body></html>', theme), "text/html");
    const metas = [...parsed.head.querySelectorAll("meta[http-equiv]")];
    expect(metas[0].getAttribute("http-equiv")).toBe("Content-Security-Policy");
    expect(metas[1].getAttribute("content")).toContain("require-trusted-types-for");
    expect(parsed.querySelector("script")?.textContent).toContain("\\u003chtml lang=");
    expect(parsed.getElementById("v")).toBeNull();
    win.close();
  });

  it("cannot be broken out of through the theme", () => {
    const hostile = { scheme: "dark", colors: { ...theme.colors, background: "red;}</style></script><script>alert(1)</script>" } } as ArtifactTheme;
    const doc = artifactDocument("", hostile);
    expect(doc.match(/<\/script>/g)).toHaveLength(1);
    expect(doc).toContain("\\u003c/style>");
  });
});

describe("the shell around the visual's frame", () => {
  let win: HappyWindow;
  afterEach(() => win?.close());

  it("carries the CSP and the visual only as an escaped string", () => {
    const visual = artifactDocument('<script>"</script><script>parent.x=1</script>"</script><!--<script>', theme);
    const shell = artifactShell(visual, "dark", "Chart </script>");
    expect(shell.startsWith("<!doctype html>")).toBe(true);
    expect(shell).toContain(`<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">`);
    expect(shell.match(/<\/script>/g)).toHaveLength(1);
    expect(shell.match(/<script/gi)).toHaveLength(1);
    expect(shell).toContain(JSON.stringify(visual).replace(/</g, "\\u003c"));
  });

  function boot() {
    win = new HappyWindow({ settings: { disableJavaScriptEvaluation: true } });
    win.document.write("<!doctype html><html><head></head><body></body></html>");
    const host = { postMessage: vi.fn() };
    new Function("win", "host", `(${artifactShellRuntime.toString()})(win, "<p>v</p>", "dark", "Revenue", host)`)(win, host);
    const frame = win.document.querySelector("iframe")!;
    return { host, frame, inner: frame.contentWindow! };
  }

  it("runs the visual in a scripts-only frame of its own", () => {
    const { frame } = boot();
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("title")).toBe("Revenue");
    expect(frame.srcdoc).toBe("<p>v</p>");
    expect(win.document.documentElement.style.colorScheme).toBe("dark");
  });

  it("passes the visual's messages up with known fields alone", () => {
    const { host, inner } = boot();
    win.dispatchEvent(new win.MessageEvent("message", { data: { carbonArtifact: true, type: "size", height: 200, extra: "x" }, source: inner as never }));
    win.dispatchEvent(new win.MessageEvent("message", { data: { type: "size", height: 300 }, source: inner as never }));
    win.dispatchEvent(new win.MessageEvent("message", { data: { carbonArtifact: true, type: "size", height: 400 }, source: win as never }));
    expect(host.postMessage.mock.calls).toEqual([[{ carbonArtifact: true, type: "size", height: 200 }, "*"]]);
  });

  it("passes themes down from the app alone, and follows their scheme", () => {
    const { host, inner } = boot();
    const post = vi.spyOn(inner, "postMessage");
    const light = { scheme: "light", colors: {} };
    win.dispatchEvent(new win.MessageEvent("message", { data: { carbonArtifact: true, type: "theme", theme: light }, source: inner as never }));
    expect(post).not.toHaveBeenCalled();
    win.dispatchEvent(new win.MessageEvent("message", { data: { carbonArtifact: true, type: "theme", theme: light }, source: host as never }));
    expect(post).toHaveBeenCalledExactlyOnceWith({ carbonArtifact: true, type: "theme", theme: light }, "*");
    expect(win.document.documentElement.style.colorScheme).toBe("light");
  });

  it("reports a second load of the visual as leaving", () => {
    const { host, frame } = boot();
    host.postMessage.mockClear();
    frame.dispatchEvent(new win.Event("load"));
    expect(host.postMessage).not.toHaveBeenCalled();
    frame.dispatchEvent(new win.Event("load"));
    expect(host.postMessage).toHaveBeenCalledExactlyOnceWith({ carbonArtifact: true, type: "leaving" }, "*");
  });
});

describe("the runtime inside the frame", () => {
  let win: HappyWindow;
  afterEach(() => win?.close());

  function boot(body = "") {
    win = new HappyWindow();
    win.document.write(`<!doctype html><html><head></head><body>${body}</body></html>`);
    const host = { postMessage: vi.fn() };
    // Run from source text, as the frame does: a reference to anything outside the function fails here.
    new Function("win", "theme", "host", `(${artifactRuntime.toString()})(win, theme, host)`)(win, theme, host);
    const sent = () => host.postMessage.mock.calls.map(([message, origin]) => {
      expect(origin).toBe("*");
      expect(message.carbonArtifact).toBe(true);
      return message;
    });
    return { host, sent, style: () => win.document.head.querySelector("style")!.textContent };
  }

  it("paints the theme as low-priority CSS variables", () => {
    const { style } = boot();
    expect(style()).toBe(":where(:root){color-scheme:dark;--background:#111;--foreground:#eee;--muted-foreground:#999;--border:rgb(255 255 255 / 0.1);--primary:oklch(0.9 0.02 250)}");
  });

  it("takes a new theme from its parent alone, and drops unsafe values", () => {
    const { host, style } = boot();
    const light = { scheme: "light", colors: { background: "white", foreground: "black;} body{display:none" } };
    win.dispatchEvent(new win.MessageEvent("message", { data: { carbonArtifact: true, type: "theme", theme: light }, source: win as never }));
    expect(style()).toContain("color-scheme:dark");
    win.dispatchEvent(new win.MessageEvent("message", { data: { carbonArtifact: true, type: "theme", theme: light }, source: host as never }));
    expect(style()).toBe(":where(:root){color-scheme:light;--background:white}");
    win.dispatchEvent(new win.MessageEvent("message", { data: { carbonArtifact: true, type: "theme", theme: { scheme: "sepia" } }, source: host as never }));
    expect(style()).toBe(":where(:root){color-scheme:light;--background:white}");
  });

  it("keeps links from navigating the frame and says so", () => {
    const { sent } = boot('<a id="out" href="https://example.com">out</a><svg><a id="svg" href="https://example.com"><text>t</text></a></svg>');
    for (const id of ["out", "svg"]) {
      const click = new win.MouseEvent("click", { bubbles: true, cancelable: true });
      win.document.getElementById(id)!.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(true);
    }
    expect(sent().filter(m => m.type === "link")).toHaveLength(2);
  });

  it("scrolls fragment links itself, since inside srcdoc they resolve against the app's URL", () => {
    const { sent } = boot('<a id="jump" href="#end">jump</a><p id="end">end</p>');
    const target = win.document.getElementById("end")!;
    const scroll = vi.fn();
    target.scrollIntoView = scroll;
    const click = new win.MouseEvent("click", { bubbles: true, cancelable: true });
    win.document.getElementById("jump")!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(scroll).toHaveBeenCalledOnce();
    expect(sent().some(m => m.type === "link")).toBe(false);
  });

  it("leaves clicks that are not on links alone", () => {
    boot('<button id="b">b</button>');
    const click = new win.MouseEvent("click", { bubbles: true, cancelable: true });
    win.document.getElementById("b")!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
  });

  it("reports leaving, Escape, errors and blocked requests", () => {
    const { sent } = boot();
    win.dispatchEvent(new win.Event("pagehide"));
    win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" }));
    const handled = new win.KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    handled.preventDefault();
    win.dispatchEvent(handled);
    win.dispatchEvent(new win.ErrorEvent("error", { message: "x is not defined" }));
    win.dispatchEvent(new win.ErrorEvent("error", { message: "Script error." }));
    const violation = new win.Event("securitypolicyviolation");
    Object.assign(violation, { effectiveDirective: "connect-src" });
    win.document.dispatchEvent(violation);
    expect(sent().map(m => m.type)).toEqual(["leaving", "escape", "error", "error", "blocked"]);
    expect(sent()[2].message).toBe("x is not defined");
    expect(sent()[3].message).toBe("");
    expect(sent()[4].directive).toBe("connect-src");
  });

  it("removes peer connections, which reach STUN hosts whatever the CSP says", () => {
    win = new HappyWindow();
    Object.assign(win, { RTCPeerConnection: class {}, webkitRTCPeerConnection: class {} });
    const write = vi.spyOn(win.document, "write").mockImplementation(() => {});
    const run = new Function("win", "html", `(${guard})(win, html)`);
    run(win, '<LINK rel=preconnect><iframe srcdoc="nested"></iframe><meta http-equiv=refresh><p>Chart</p>');
    expect(write.mock.calls[0][0]).toBe('<carbon-LINK rel=preconnect><carbon-iframe srcdoc="nested"></carbon-iframe><carbon-meta http-equiv=refresh><p>Chart</p>');
    expect(win.document.createElement("iframe").localName).toBe("carbon-iframe");
    expect(win.document.createElement("link").localName).toBe("carbon-link");
    expect(win.document.createElement("canvas").localName).toBe("canvas");
    expect("RTCPeerConnection" in win).toBe(false);
    expect("webkitRTCPeerConnection" in win).toBe(false);
  });

  it("reports its height once the document is parsed", () => {
    const { sent } = boot("<p>hello</p>");
    win.document.dispatchEvent(new win.Event("DOMContentLoaded"));
    const messages = sent();
    expect(messages.find(m => m.type === "size")?.height).toEqual(expect.any(Number));
    expect(messages.at(-1)?.type).toBe("ready");
  });
});

describe("messages from the frame", () => {
  it.each([
    [{ carbonArtifact: true, type: "ready" }, true],
    [{ carbonArtifact: true, type: "leaving" }, true],
    [{ carbonArtifact: true, type: "size", height: 240 }, true],
    [{ carbonArtifact: true, type: "error", message: "boom" }, true],
    [{ carbonArtifact: true, type: "blocked", directive: "img-src" }, true],
    [{ carbonArtifact: true, type: "size", height: Infinity }, false],
    [{ carbonArtifact: true, type: "size", height: -1 }, false],
    [{ carbonArtifact: true, type: "size", height: "240" }, false],
    [{ carbonArtifact: true, type: "error", message: 1 }, false],
    [{ carbonArtifact: true, type: "invoke", cmd: "save" }, false],
    [{ carbonArtifact: "true", type: "ready" }, false],
    [{ type: "ready" }, false],
    ["ready", false],
    [null, false],
  ])("accepts %j: %s", (data, ok) => {
    expect(isArtifactMessage(data)).toBe(ok);
  });

  it("clamps a reported height", () => {
    expect(clampHeight(0)).toBe(MIN_ARTIFACT_HEIGHT);
    expect(clampHeight(250.4)).toBe(250);
    expect(clampHeight(1e9)).toBe(MAX_ARTIFACT_HEIGHT);
  });
});

describe("theme", () => {
  it.each([
    ["oklch(0.145 calc(0.02 * 0.8) 250)", true],
    ["oklch(1 0 0 / 10%)", true],
    ["#fafafa", true],
    ["color-mix(in oklab, #fff 15%, #000)", true],
    ["red;}body{display:none", false],
    ["</style>", false],
    ['"red"', false],
    ["url(https://x)", false],
    ["", false],
  ])("treats %j as safe: %s", (value, ok) => {
    vi.stubGlobal("CSS", { supports: () => true });
    expect(safeColor(value) !== null).toBe(ok);
    vi.unstubAllGlobals();
  });

  it("falls back per mode when the app's variables are unreadable", () => {
    const root = document.createElement("html");
    root.classList.add("dark");
    const values: Record<string, string> = { "--primary": " #ff0000 ", "--background": "red;}body{display:none" };
    vi.spyOn(window, "getComputedStyle").mockReturnValue({ getPropertyValue: (name: string) => values[name] ?? "" } as CSSStyleDeclaration);
    const read = readArtifactTheme(root);
    expect(read.scheme).toBe("dark");
    expect(read.colors.primary).toBe("#ff0000");
    expect(read.colors.background).toBe("#1c1c1c");
    expect(read.colors.foreground).toBe("#fafafa");
    vi.restoreAllMocks();
  });
});
