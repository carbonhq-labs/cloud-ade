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
  /// An extension saves and fills, so Carbon does not offer to on the page.
  quiet?: boolean;
  fields: "none" | "name" | "code" | "password";
  logins: SavedLogin[];
  offer: { id: string; origin: string; username: string; update: boolean; provider: string | null } | null;
};

export type ImportSource = { browser: string; profile: string; label: string };
export type Imported = { passwords: number; known: number; cookies: number; skipped: number };

const signins = new Map<number, Signin>();
/// The site each tab's saved logins were put away for.
const hidden = new Map<number, string>();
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

/// Whether the reader put this tab's saved logins away, for the site it is on.
export function useLoginsHidden(signin: Signin | undefined): boolean {
  return useSyncExternalStore(subscribe, () => !!signin && hidden.get(signin.tab) === signin.origin);
}

export function setLoginsHidden(signin: Signin, hide: boolean) {
  if (hide) hidden.set(signin.tab, signin.origin);
  else hidden.delete(signin.tab);
  notify();
}

/// `offer` names the one on screen when it was answered, never its successor.
type Answer =
  | { kind: "save"; offer: string; username: string }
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
/// same as `SAVED_LOGIN` in `automation.rs`.
export function savedLoginValue(id: string) {
  return `carbon-saved-login:${id}`;
}

export function siteName(origin: string) {
  return origin.replace(/^https?:\/\//, "");
}

const count = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

/// What an import did, in one or two sentences.
export function describeImport({ passwords, known, cookies, skipped }: Imported): string {
  if (!passwords && !known && !cookies && !skipped) return "There was nothing to import.";
  const parts = [`Imported ${count(passwords, "password")} and ${count(cookies, "sign-in cookie")}.`];
  if (known) parts.push(`${count(known, "password")} already saved here ${known === 1 ? "was" : "were"} left as is.`);
  if (skipped) parts.push(`${skipped.toLocaleString("en-US")} couldn’t be read.`);
  return parts.join(" ");
}
