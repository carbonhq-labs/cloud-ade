import { invoke, isWebClient } from "@/lib/transport";
import { sendFromWebClient, webClientActiveDay, type Properties } from "@/lib/webAnalytics";

/// The events the frontend reports. Rust holds the same closed list
/// (`AppEvent`) and drops any property that is not a boolean, a number or a
/// short identifier, so nothing typed by the reader can leave through here.
export type AppEvent = "feature_used" | "message_sent" | "view_opened" | "shortcut_used" | "setting_changed";

/// Reports one event. The app sends it through Rust; the web client, which has
/// no Rust of ours behind it, posts it itself.
///
/// **Never throws.** A failed report is swallowed whole, since the one thing
/// worse than a missing event is a feature failing because counting it did.
export function track(event: AppEvent, properties: Properties = {}) {
  try {
    if (isWebClient()) return sendFromWebClient(event, properties);
    const defined = Object.fromEntries(Object.entries(properties).filter(([, v]) => v !== undefined && v !== null));
    void invoke("track_event", { event, properties: defined }).catch(() => {});
  } catch {
    // Counting must never break the thing counted.
  }
}

/// A screen the reader arrived at: a tab, a panel, a page.
export const trackView = (view: string, properties: Properties = {}) => track("view_opened", { view, ...properties });

/// A keyboard shortcut that ran, by its registry id.
export const trackShortcut = (shortcut: string) => track("shortcut_used", { shortcut });

/// A setting the reader changed. `value` only for a switch or a fixed choice;
/// Rust drops anything shaped like a name or a path anyway.
export const trackSetting = (setting: string, value?: string | number | boolean) =>
  track("setting_changed", { setting, value });

/// Reports a feature the frontend owns, for the handful whose only chokepoint
/// is a click handler — the backend reports its own.
///
/// Consent, the install id and the opt-out all live in Rust and are read there
/// on every send, so this carries no state and answers no question: a call from
/// here is a request to report, not a decision that it will be.
///
/// **Never throws and never reports.** A failed `invoke` is swallowed whole,
/// since the one thing worse than a missing event is a feature failing because
/// counting it did.
export function trackFeature(feature: string, properties: Properties = {}) {
  track("feature_used", { ...properties, feature });
}

/// Reports a render error by **where** it broke, never by what it said.
///
/// Two closed things leave: React's error code, read off the minified message
/// (`#185` is an update loop), and the component stack's frames reduced to
/// `name@bundle:line:col` — our own minified bundle, which a source map of that
/// release names. A frame pointing anywhere else is dropped, so no path, prompt
/// or message text can ride along. Swallows failures like [`trackFeature`].
export function trackRenderError(error: unknown, componentStack: string) {
  // A component may throw anything, `null` included, and this runs inside the
  // boundary's catch: a throw here would take the Reload screen down too.
  const message = String((error as { message?: unknown } | null)?.message ?? "");
  const code = /Minified React error #(\d+)/.exec(message)?.[1];
  if (isWebClient()) return sendFromWebClient("error", { react_code: code ? Number(code) : null });
  const frames = componentStack
    .split("\n")
    .map((line) => /^\s*at (\S+) \(tauri:\/\/localhost\/assets\/([\w.-]+\.js):(\d+):(\d+)\)$/.exec(line))
    .filter((m) => m !== null)
    .slice(0, 8)
    .map(([, name, file, line, col]) => `${name}@${file}:${line}:${col}`);
  void invoke("track_render_error", { code: code ? Number(code) : null, frames }).catch(() => {});
}

/// Reports that the app is being used today.
///
/// Fired on every focus gain and throttled in Rust to one report per local day,
/// against the same key the backend's own two call sites claim — so this
/// decides nothing about whether anything is sent, and there is no state here
/// to keep in step with theirs.
///
/// Swallows failures for the same reason [`trackFeature`] does.
export function trackActiveDay() {
  if (isWebClient()) return webClientActiveDay();
  void invoke("track_active_day").catch(() => {});
}
