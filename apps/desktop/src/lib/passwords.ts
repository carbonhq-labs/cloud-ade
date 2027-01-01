import { displayLocale, translate } from "@/lib/i18n";
import { useEffect, useSyncExternalStore } from "react";

import { channel } from "@/lib/channel";
import { invoke, listen, LOCAL, type ServerEvent } from "@/lib/transport";

/// Whether agents may sign in with a login: a card each time, or not.
export type AgentAccess = "ask" | "always" | "never";

/// A login saved in the in-app browser, without what is secret. Times are Unix
/// milliseconds, 0 for never.
export type SavedLogin = {
  id: string;
  origin: string;
  username: string;
  /// The service that signs in, like Google, where there is no password.
  provider: string | null;
  hasCode: boolean;
  url: string;
  title: string;
  icon: string;
  agents: AgentAccess;
  used: number;
  agentUsed: number;
  created: number;
  edited: number;
};

/// What one tab has to offer: logins for the form it shows, and one that was
/// just used and is not saved yet.
export type Signin = {
  sessionId: string;
  tab: number;
  origin: string;
  /// Counts the pages the tab has shown, so it names the one on screen.
  page: number;
  /// An extension saves and fills, so Carbon does not offer to on the page.
  quiet?: boolean;
  fields: "none" | "name" | "code" | "password";
  logins: SavedLogin[];
  offer: {
    id: string;
    origin: string;
    username: string;
    /// The password saved for that username already, which keeping this one
    /// writes over. Sent back with the answer, so no other is.
    replaces: Replaces | null;
    provider: string | null;
  } | null;
};
type Replaces = { id: string; edited: number };

export type ImportSource = { browser: string; profile: string; label: string };
export type Imported = { passwords: number; known: number; cookies: number; skipped: number };

const signins = new Map<number, Signin>();
/// What each tab's saved logins were put away for: a whole site, or one step
/// of one page's sign-in.
const hidden = new Map<number, string>();
const stepOf = ({ origin, page, fields }: Signin) => `${origin} ${page} ${fields}`;
const { emit: notify, subscribe } = channel<void>();
let listening: Promise<unknown> | undefined;

function start() {
  return (listening ??= listen("browser_signin", ({ payload, server }: ServerEvent<Signin>) => {
    if (server !== LOCAL) return;
    // A page with nothing to offer is every ordinary page: nothing to keep.
    if (payload.offer || payload.logins.length) signins.set(payload.tab, payload);
    else if (!signins.delete(payload.tab)) return;
    notify();
  }).catch((error: unknown) => {
    listening = undefined;
    throw error;
  }));
}

export function useSignin(tab: number | undefined): Signin | undefined {
  useEffect(() => void start().catch(() => undefined), []);
  return useSyncExternalStore(subscribe, () => (tab === undefined ? undefined : signins.get(tab)));
}

export function loginsHidden(signin: Signin): boolean {
  const away = hidden.get(signin.tab);
  return away === signin.origin || away === stepOf(signin);
}

/// Whether this tab's saved logins were put away for what it shows now.
export function useLoginsHidden(signin: Signin | undefined): boolean {
  return useSyncExternalStore(subscribe, () => !!signin && loginsHidden(signin));
}

/// Puts them away. A login filled in is done with this step alone: the next
/// may want its password or its code.
export function hideLogins(signin: Signin, until: "next step" | "another site") {
  hidden.set(signin.tab, until === "next step" ? stepOf(signin) : signin.origin);
  notify();
}

/// `offer` names the one on screen when it was answered, never its successor.
type Answer =
  | { kind: "save"; offer: string; username: string; replaces: Replaces | null }
  | { kind: "never" | "dismiss"; offer: string }
  | { kind: "fill"; id: string };

export function answerSignin(tab: number, answer: Answer) {
  return invoke<void>("browser_password_answer", { tab, answer });
}

export function savedPasswords(origin: string) {
  return invoke<SavedLogin[]>("browser_passwords", { origin });
}

export function importSources() {
  return invoke<ImportSource[]>("browser_import_sources");
}

export function importBrowser({ browser, profile }: ImportSource) {
  return invoke<Imported>("browser_import", { browser, profile });
}

/// What every field of a secret card is answered with to use a saved login.
/// Rust swaps it for the real values once it has checked the site. Spelled the
/// same as `SAVED_LOGIN` and `ALONE` in `automation.rs`, the second for one
/// that Always allow answered with nobody asked.
export function savedLoginValue(id: string, alone = false) {
  return `carbon-saved-login:${alone ? "always:" : ""}${id}`;
}

export function siteName(origin: string) {
  return origin.replace(/^https?:\/\//, "");
}

const count = (n: number, one: string) => `${n.toLocaleString(displayLocale("en-US"))} ${translate(n === 1 ? one : one + "s")}`;

/// What an import did, in one or two sentences.
export function describeImport({ passwords, known, cookies, skipped }: Imported): string {
  if (!passwords && !known && !cookies && !skipped) return translate("There was nothing to import.");
  const parts = [translate("Imported {{0}} and {{1}}.", count(passwords, "password"), count(cookies, "sign-in cookie"))];
  if (known) parts.push(translate(known === 1 ? "{{0}} already saved here was left as is." : "{{0}} already saved here were left as is.", count(known, "password")));
  if (skipped) parts.push(translate("{{0}} couldn’t be read.", skipped.toLocaleString(displayLocale("en-US"))));
  return parts.join(" ");
}
