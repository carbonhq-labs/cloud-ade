import manifest from "../../src-tauri/src/analytics-events.json";
import { invoke } from "@/lib/transport";
import { webAnalyticsLevel, type AnalyticsPreference } from "@/lib/analyticsPreference";
import type { AnalyticsLevel } from "@/types/events";

const KEY = import.meta.env.VITE_POSTHOG_KEY || null;
const HOST = import.meta.env.VITE_POSTHOG_HOST || "https://us.i.posthog.com";
const ID_KEY = "carbon.analytics.webClientId";
const DAY_KEY = "carbon.analytics.webClientActiveDay";

export type Properties = Record<string, string | number | boolean | null | undefined>;

const tags = new Set(["feature", "view", "shortcut", "setting", "delivery", "slash_command", "length", "target"]);
const counts = new Set(["files", "images", "mentions", "react_code", "value"]);
const flags = new Set(["slash", "value"]);
const harnesses = new Set(["claude_code", "codex", "pi", "fx", "vibe", "grok"]);

/// Browser events never pass through the Rust property filter.
export function closedProperties(properties: Properties): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (Object.keys(out).length >= 16) break;
    if (typeof value === "boolean" && flags.has(key)) out[key] = value;
    else if (typeof value === "number" && counts.has(key) && Number.isFinite(value)) out[key] = value;
    else if (typeof value === "string") {
      if (key === "model" || key === "model_id") out[key] = "unknown";
      else if (key === "harness") out[key] = harnesses.has(value) ? value : "unknown";
      else if (tags.has(key) && /^[A-Za-z0-9_.:-]{1,64}$/.test(value)) out[key] = value;
    }
  }
  return out;
}

function allowed(level: AnalyticsLevel, event: string) {
  return level === "full" ||
    (level === "minimal" && ["app_started", "active_day", "session_started"].includes(event));
}

export function sendFromWebClient(event: string, properties: Properties = {}) {
  void report(event, properties);
}

/// Check both ends before minting an id, recording a day or sending a request.
async function report(event: string, properties: Properties) {
  if (!KEY || !Object.hasOwn(manifest, event) || !allowed(webAnalyticsLevel(), event)) return;
  const fields: string[] = manifest[event as keyof typeof manifest];
  const scoped = Object.fromEntries(Object.entries(properties).filter(([key]) => fields.includes(key)));
  try {
    const server = await invoke<AnalyticsPreference>("analytics_preference");
    const local = webAnalyticsLevel();
    if (server.locked || !allowed(server.level, event) || !allowed(local, event)) return;
    const today = new Date().toLocaleDateString("en-CA");
    if (event === "active_day" && localStorage.getItem(DAY_KEY) === today) return;
    let id = localStorage.getItem(ID_KEY);
    if (!id || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id)) {
      id = crypto.randomUUID();
      localStorage.setItem(ID_KEY, id);
    }
    if (event === "active_day") localStorage.setItem(DAY_KEY, today);
    await fetch(`${HOST}/i/v0/e/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      referrerPolicy: "no-referrer",
      body: JSON.stringify({
        api_key: KEY,
        event,
        distinct_id: id,
        properties: {
          ...(local === "full" && server.level === "full" ? closedProperties(scoped) : {}),
          source: "web_client",
          app_version: __APP_VERSION__,
          $lib: "carbon-web",
          $raw_user_agent: navigator.userAgent,
        },
      }),
      keepalive: true,
    });
  } catch {
    // An older server, unavailable storage or a failed request means no report.
  }
}

export function webClientActiveDay() {
  return sendFromWebClient("active_day");
}
