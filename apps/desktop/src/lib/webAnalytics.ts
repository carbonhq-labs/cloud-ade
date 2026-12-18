/// The web client's own reporter: the frontend opened in a browser against a
/// `carbon-serve`, where no Rust of ours runs to send for it.
///
/// It posts PostHog's capture API directly, the one request `analytics.rs`
/// makes, under an id of its own kept in local storage and `source:
/// "web_client"`, so it never counts as the server's install or as the app.
/// A build without `VITE_POSTHOG_KEY` sends nothing, the same rule as the app.

const KEY = import.meta.env.VITE_POSTHOG_KEY || null;
const HOST = import.meta.env.VITE_POSTHOG_HOST || "https://us.i.posthog.com";
const ID_KEY = "carbon.analytics.webClientId";
const DAY_KEY = "carbon.analytics.webClientActiveDay";

export type Properties = Record<string, string | number | boolean | null | undefined>;

/// The Rust rule (`closed_properties` in analytics.rs), restated because the
/// web client never passes through it: booleans, finite numbers and strings of
/// 64 or fewer `[A-Za-z0-9_.:-]`, under lowercase keys, at most 16.
export function closedProperties(properties: Properties): Record<string, string | number | boolean> {
  const reserved = new Set(["app_version", "os", "arch", "is_debug", "source"]);
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (Object.keys(out).length >= 16) break;
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(key) || reserved.has(key)) continue;
    if (typeof value === "boolean") out[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    else if (typeof value === "string" && /^[A-Za-z0-9_.:-]{1,64}$/.test(value)) out[key] = value;
  }
  return out;
}

function distinctId(): string | null {
  try {
    let id = localStorage.getItem(ID_KEY);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(ID_KEY, id);
    }
    return id;
  } catch {
    // No storage, no stable id: a fresh one per event would fabricate people.
    return null;
  }
}

/// Sends one event from the browser. Never throws.
export function sendFromWebClient(event: string, properties: Properties = {}) {
  if (!KEY) return;
  const id = distinctId();
  if (!id) return;
  const body = {
    api_key: KEY,
    event,
    distinct_id: id,
    properties: {
      ...closedProperties(properties),
      source: "web_client",
      app_version: __APP_VERSION__,
      $lib: "carbon-web",
      // PostHog classifies bots off this property, never the header.
      $raw_user_agent: navigator.userAgent,
    },
  };
  void fetch(`${HOST}/i/v0/e/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    keepalive: true,
  }).catch(() => {});
}

/// The web client's `active_day`, once per local date per browser. Persisted,
/// unlike the app's, since a reload is a new process here and reloads are cheap.
export function webClientActiveDay() {
  const today = new Date().toLocaleDateString("en-CA");
  try {
    if (localStorage.getItem(DAY_KEY) === today) return;
    localStorage.setItem(DAY_KEY, today);
  } catch {
    return;
  }
  sendFromWebClient("active_day");
}
