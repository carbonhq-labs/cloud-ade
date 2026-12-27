import policy from "./artifactPolicy.txt?raw";
import baseStyle from "./artifactBase.css?raw";
import type { ArtifactTheme } from "./htmlArtifactTheme";

/** The only `sandbox` a visual's frame gets: scripts, and an opaque origin since `allow-same-origin` is absent. */
export const ARTIFACT_SANDBOX = "allow-scripts";

// The CLI preview uses the same policy and base styles.
export const ARTIFACT_CSP = policy.trim();

/** Past this the visual is not run inline; source and export still work. */
export const MAX_ARTIFACT_CHARS = 2_000_000;
export const DEFAULT_ARTIFACT_HEIGHT = 320;
export const MIN_ARTIFACT_HEIGHT = 96;
export const MAX_ARTIFACT_HEIGHT = 960;

/**
 * Runs inside the frame before any of the visual's own markup. Serialized with `toString`, so it
 * names nothing outside itself. It paints the theme, keeps the frame where it is, and reports its
 * height. Registered first, its capture listeners run before anything the visual adds.
 */
export function artifactRuntime(win: Window, theme: unknown, host: Window = win.parent) {
  const doc = win.document;
  const keys = ["background", "foreground", "muted-foreground", "border", "primary"];
  const safe = /^[#a-z0-9 .,%()/+*-]{1,160}$/i;
  const post = (message: Record<string, unknown>) => {
    try {
      host.postMessage({ ...message, carbonArtifact: true }, "*");
    } catch {
      // A parent that is gone has nothing left to tell.
    }
  };

  const style = doc.createElement("style");
  const paint = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    const next = value as { scheme?: unknown; colors?: Record<string, unknown> | null };
    if (next.scheme !== "light" && next.scheme !== "dark") return;
    let rules = "color-scheme:" + next.scheme;
    for (const key of keys) {
      const color = next.colors && typeof next.colors === "object" ? next.colors[key] : undefined;
      if (typeof color === "string" && safe.test(color)) rules += ";--" + key + ":" + color;
    }
    style.textContent = ":where(:root){" + rules + "}";
  };
  paint(theme);
  (doc.head || doc.documentElement).appendChild(style);
  win.addEventListener("message", (event) => {
    const data = event.data;
    if (host !== win && event.source === host && data && data.carbonArtifact === true && data.type === "theme") paint(data.theme);
  });

  // A peer connection reaches any STUN host whatever the CSP says.
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
    try {
      Reflect.deleteProperty(win, name);
    } catch {
      // Not configurable in this engine; the CSP still covers every other channel.
    }
  }

  // A link would navigate the frame away from its CSP. `#id` resolves against the app's URL
  // inside `srcdoc`, so even a fragment link is scrolled here rather than followed.
  win.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const link = target && typeof target.closest === "function" ? target.closest("a, area") : null;
    const href = link && (link.getAttribute("href") ?? link.getAttribute("xlink:href"));
    if (href == null) return;
    event.preventDefault();
    if (href.charAt(0) !== "#") return post({ type: "link" });
    let id = href.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      // Keep the raw fragment.
    }
    const element = id ? doc.getElementById(id) : null;
    if (element) element.scrollIntoView();
    else if (!id) win.scrollTo(0, 0);
  }, true);
  win.addEventListener("pagehide", () => post({ type: "leaving" }), true);
  win.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented) post({ type: "escape" });
  });
  // An opaque origin mutes its own errors to "Script error." in WebKit; that says nothing, so it goes as "".
  win.addEventListener("error", (event) => {
    const text = String((event.error && event.error.message) || event.message || "");
    post({ type: "error", message: text === "Script error." ? "" : text.slice(0, 300) });
  });
  win.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    post({ type: "error", message: String((reason && reason.message) || reason || "Unhandled rejection").slice(0, 300) });
  });
  doc.addEventListener("securitypolicyviolation", (event) => post({ type: "blocked", directive: String(event.effectiveDirective || "").slice(0, 40) }));

  let last = -1;
  const measure = () => {
    const body = doc.body;
    let height = doc.documentElement.getBoundingClientRect().height;
    if (body) {
      const margin = parseFloat(win.getComputedStyle(body).marginBottom) || 0;
      height = Math.max(height, body.getBoundingClientRect().bottom + win.scrollY + margin, body.scrollHeight);
    }
    height = Math.ceil(height);
    if (height !== last && Number.isFinite(height)) {
      last = height;
      post({ type: "size", height });
    }
  };
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
  observer?.observe(doc.documentElement);
  doc.addEventListener("DOMContentLoaded", () => {
    if (doc.body) observer?.observe(doc.body);
    measure();
    post({ type: "ready" });
  });
  win.addEventListener("load", measure);
  doc.fonts?.ready.then(measure, () => {});
}

const json = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");
const RUNTIME = "(" + artifactRuntime.toString().replace(/<\/script/gi, "<\\/script") + ")";

/**
 * The `srcdoc` for a visual: the CSP, theme and runtime first, then its HTML as written. The
 * doctype leads so the page lays out in standards mode, and the visual's own doctype, `<html>`
 * and `<head>` then fold into these.
 */
export function artifactDocument(html: string, theme: ArtifactTheme): string {
  return (
    '<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
    `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">` +
    '<meta http-equiv="x-dns-prefetch-control" content="off">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    "<style>" + baseStyle + "</style>" +
    "<script>" + RUNTIME + "(window," + json(theme) + ");</script>" +
    html
  );
}

/**
 * Runs in the shell frame around the visual's own frame, and is all the shell runs. The shell's
 * `frame-src 'none'` is what stops the visual navigating itself: a frame's navigation answers to
 * its parent's CSP, never its own, and the app's document has none. Messages pass through with
 * known fields only; themes go down from the app alone.
 */
export function artifactShellRuntime(win: Window, srcdoc: string, scheme: string, title: string, host: Window = win.parent) {
  const doc = win.document;
  const fields = ["type", "height", "message", "directive"];
  const paintScheme = (value: unknown) => {
    if (value === "light" || value === "dark") doc.documentElement.style.colorScheme = value;
  };
  paintScheme(scheme);
  const frame = doc.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("title", title);
  frame.setAttribute("referrerpolicy", "no-referrer");
  let loads = 0;
  // The first load is the visual; any later one is a navigation the CSP refused into an error page.
  frame.addEventListener("load", () => {
    loads += 1;
    if (loads > 1) host.postMessage({ carbonArtifact: true, type: "leaving" }, "*");
  });
  win.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || typeof data !== "object" || data.carbonArtifact !== true) return;
    if (event.source === frame.contentWindow) {
      const message: Record<string, unknown> = { carbonArtifact: true };
      for (const key of fields) if (key in data) message[key] = data[key];
      host.postMessage(message, "*");
    } else if (event.source === host && host !== win && data.type === "theme") {
      paintScheme(data.theme && data.theme.scheme);
      frame.contentWindow?.postMessage({ carbonArtifact: true, type: "theme", theme: data.theme }, "*");
    }
  });
  frame.srcdoc = srcdoc;
  (doc.body || doc.documentElement).appendChild(frame);
}

const SHELL = "(" + artifactShellRuntime.toString().replace(/<\/script/gi, "<\\/script") + ")";

/**
 * The `srcdoc` the app mounts: a shell under the same CSP, holding the visual's document as a
 * JSON string so nothing in it is parsed until the inner frame loads it.
 */
export function artifactShell(srcdoc: string, scheme: ArtifactTheme["scheme"], title: string, standalone = false): string {
  return (
    '<!doctype html><html><head><meta charset="utf-8"><base href="about:blank"><meta name="referrer" content="no-referrer">' +
    `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">` +
    '<meta http-equiv="x-dns-prefetch-control" content="off">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    "<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}" +
    (standalone ? "html{background:Canvas}" : "") +
    "iframe{display:block;width:100%;height:100%;border:0;background:transparent}</style>" +
    "</head><body><script>" + SHELL + "(window," + json(srcdoc) + "," + json(scheme) + "," + json(title) + ");</script></body></html>"
  );
}

/** What a frame says back. Checked against the sending window before it is trusted. */
export type ArtifactMessage =
  | { carbonArtifact: true; type: "ready" | "escape" | "leaving" | "link" }
  | { carbonArtifact: true; type: "size"; height: number }
  | { carbonArtifact: true; type: "error"; message: string }
  | { carbonArtifact: true; type: "blocked"; directive: string };

export function isArtifactMessage(data: unknown): data is ArtifactMessage {
  if (!data || typeof data !== "object") return false;
  const message = data as Record<string, unknown>;
  if (message.carbonArtifact !== true) return false;
  switch (message.type) {
    case "ready":
    case "escape":
    case "leaving":
    case "link":
      return true;
    case "size":
      return typeof message.height === "number" && Number.isFinite(message.height) && message.height >= 0;
    case "error":
      return typeof message.message === "string";
    case "blocked":
      return typeof message.directive === "string";
    default:
      return false;
  }
}

/** A reported height as the inline frame takes it. */
export function clampHeight(height: number): number {
  return Math.round(Math.min(MAX_ARTIFACT_HEIGHT, Math.max(MIN_ARTIFACT_HEIGHT, height)));
}
