import { useEffect, useSyncExternalStore } from "react";

import { channel } from "@/lib/channel";
import { savedLoginValue, savedPasswords, type SavedLogin } from "@/lib/passwords";
import { IS_MAC } from "@/lib/platform";
import { allSecretRequests, submitSecret, watchSecrets, type SecretHandoff } from "@/lib/secrets";
import { LOCAL, serverOfSession } from "@/lib/transport";

const { emit, subscribe } = channel<void>();
/// Requests looked at once already, so a card the reader gets is theirs.
const tried = new Set<string>();
/// Being looked at now: their card waits, or it would flash by.
let checking: ReadonlySet<string> = new Set();
/// Answered here, with the site it was for.
const answered = new Map<string, string>();
/// Sites where answering alone failed: the reader gets the card from then on.
const failed = new Set<string>();

function setChecking(id: string, on: boolean) {
  const next = new Set(checking);
  if (on) next.add(id);
  else next.delete(id);
  checking = next;
  emit();
}

/// What the fields an agent named are for, by what it called them. `null`
/// where they do not read as a sign-in, which is then for the reader alone.
export function loginAskedFor({ target, fields }: Pick<SecretHandoff, "target" | "fields">): "password" | "code" | null {
  if (target.kind !== "browser" || !fields.length || fields.length > 2) return null;
  const said = fields.map(({ name, label }) => `${name} ${label} ${target.fields.find((f) => f.name === name)?.selector ?? ""}`);
  if (said.some((text) => /pass(word|phrase|wd)?/i.test(text) && !/one.?time/i.test(text))) return "password";
  return fields.length === 1 && /otp|2fa|mfa|two.?factor|one.?time|code/i.test(said[0]) ? "code" : null;
}

/// The saved logins that could answer a request, which are the ones its card
/// offers. Those the reader kept from agents are not among them.
export function fitting(request: Pick<SecretHandoff, "target" | "fields">, logins: readonly SavedLogin[]): SavedLogin[] {
  const code = loginAskedFor(request) === "code";
  return logins.filter((login) => login.agents !== "never" && (code ? login.hasCode : !login.provider));
}

/// The one login agents may always use here. Two is a choice for the reader.
export function standing(logins: readonly SavedLogin[]): SavedLogin | null {
  const always = logins.filter((login) => login.agents === "always");
  return always.length === 1 ? always[0] : null;
}

async function consider(request: SecretHandoff, origin: string) {
  setChecking(request.id, true);
  try {
    // The Keychain may stop to ask. The card must not wait on that.
    const logins = await Promise.race([
      savedPasswords(origin),
      new Promise<SavedLogin[]>((done) => setTimeout(() => done([]), 2000)),
    ]);
    const login = standing(fitting(request, logins));
    if (!login) return;
    answered.set(request.id, origin);
    await submitSecret(request, Object.fromEntries(request.fields.map(({ name }) => [name, savedLoginValue(login.id)])), false);
  } catch {
    // The card is the way on.
  } finally {
    setChecking(request.id, false);
  }
}

function look() {
  for (const request of allSecretRequests()) {
    const site = answered.get(request.id);
    if (site && request.state === "failed") failed.add(site);
    if (request.state !== "pending" || tried.has(request.id) || request.target.kind !== "browser") continue;
    // Another machine's agent drives a browser there.
    if (serverOfSession(request.sessionId) !== LOCAL || failed.has(request.target.origin) || !loginAskedFor(request)) continue;
    tried.add(request.id);
    void consider(request, request.target.origin);
  }
}

/// Signs agents in with the logins the reader set to Always allow, whichever
/// session is on screen. Mounted once, by the app.
export function useAgentLogins() {
  useEffect(() => (IS_MAC ? watchSecrets(look) : undefined), []);
}

export function useCheckingLogins() {
  return useSyncExternalStore(subscribe, () => checking);
}
