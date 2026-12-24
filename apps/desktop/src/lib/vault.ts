import { siteName, type AgentAccess, type SavedLogin } from "@/lib/passwords";
import { invoke, listen, LOCAL } from "@/lib/transport";

export type Vault = { open: boolean; logins: SavedLogin[]; never: string[] };

/// `used` says the reader is at it, which keeps it from locking itself.
export function readVault(used: boolean) {
  return invoke<Vault>("browser_vault", { used });
}

/// Calls back the moment the vault locks: by hand, by time or before a sleep.
export function onVaultLocked(locked: () => void) {
  const stop = listen("browser_vault_locked", ({ server }) => { if (server === LOCAL) locked(); });
  return () => void stop.then((unlisten) => unlisten()).catch(() => undefined);
}

export function unlockVault() {
  return invoke<void>("browser_vault_unlock");
}

type Action =
  | { kind: "copyPassword" | "copyCode"; id: string }
  | { kind: "remove"; ids: string[] }
  | { kind: "agents"; id: string; agents: AgentAccess }
  | { kind: "allow"; origin: string }
  | { kind: "lock" };

export function vaultAction(action: Action) {
  return invoke<void>("browser_vault_action", { action });
}

export function revealPassword(id: string) {
  return invoke<string>("browser_vault_reveal", { id });
}

/// A login as typed. What is `null` stays as it was.
export type LoginDraft = {
  id: string | null;
  url: string;
  title: string;
  username: string;
  password: string | null;
  provider: string | null;
  setup: string | null;
};

export function saveLogin(login: LoginDraft) {
  return invoke<string>("browser_vault_save", { login });
}

export type LoginCode = { id: string; code: string; period: number; left: number };

export function readCodes() {
  return invoke<LoginCode[]>("browser_vault_codes");
}

export const PROVIDERS = [
  "Google", "GitHub", "GitLab", "Bitbucket", "Apple", "Microsoft", "Facebook", "LinkedIn", "Slack", "Discord", "X", "Okta",
];

export type Kind = "all" | "passwords" | "providers" | "never";
export type Order = "recent" | "name";
export type Group = { title: string | null; logins: SavedLogin[] };

/// What a login is called: the page it was saved on, or the site alone.
export function loginName({ title, origin }: SavedLogin) {
  return title || siteName(origin).replace(/^www\./, "");
}

export function loginAccount({ username, provider }: SavedLogin) {
  return username || (provider ? `${provider} sign-in` : "No username");
}

const month = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" });
const day = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric" });

export function onDay(at: number) {
  return day.format(at);
}

/// The list as it is drawn: the logins for the site on screen first, then the
/// rest by month or by name. A search is one list, best read by name.
export function arrange(
  logins: readonly SavedLogin[],
  { find, kind, order, site, codes }: { find: string; kind: Kind; order: Order; site?: string; codes: boolean },
): Group[] {
  const wanted = find.trim().toLowerCase();
  const shown = logins.filter((login) =>
    (!codes || login.hasCode)
    && (kind !== "passwords" || !login.provider)
    && (kind !== "providers" || !!login.provider)
    && `${loginName(login)} ${siteName(login.origin)} ${login.username} ${login.provider ?? ""}`.toLowerCase().includes(wanted));
  const byName = (a: SavedLogin, b: SavedLogin) =>
    loginName(a).localeCompare(loginName(b)) || a.username.localeCompare(b.username);
  if (wanted) return shown.length ? [{ title: null, logins: shown.sort(byName) }] : [];

  const here = shown.filter((login) => login.origin === site).sort((a, b) => b.used - a.used);
  const rest = shown.filter((login) => login.origin !== site);
  const groups: Group[] = here.length ? [{ title: "Suggestions", logins: here }] : [];
  if (order === "name") {
    if (rest.length) groups.push({ title: here.length ? "Everything else" : null, logins: rest.sort(byName) });
    return groups;
  }
  const at = (login: SavedLogin) => login.used || login.created;
  for (const login of rest.sort((a, b) => at(b) - at(a) || byName(a, b))) {
    const title = month.format(at(login));
    const last = groups.at(-1);
    if (last?.title === title) last.logins.push(login);
    else groups.push({ title, logins: [login] });
  }
  return groups;
}

/// An address in the parts the panel draws apart: the site itself is what a
/// lookalike fakes, so it alone is drawn in full ink.
export function addressParts(login: SavedLogin): { before: string; site: string; after: string } {
  const host = siteName(login.origin);
  const before = host.startsWith("www.") ? "www." : "";
  const path = login.url.startsWith(login.origin) ? login.url.slice(login.origin.length) : "";
  return { before, site: host.slice(before.length), after: path === "/" ? "" : path };
}
