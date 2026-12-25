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

/// The saved logins that could answer a request, which are the ones its card
/// offers. Those the reader kept from agents are not among them.
export function fitting(request: Pick<SecretHandoff, "login">, logins: readonly SavedLogin[]): SavedLogin[] {
  if (!request.login) return [];
  const code = request.login === "code";
  return logins.filter((login) => login.agents !== "never" && (code ? login.hasCode : !login.provider));
}

/// The one login to answer a request with unasked. Two is a choice for the
/// reader, and so is a form that may do more than sign in: the same password
/// confirms deleting an account.
export function standing(request: Pick<SecretHandoff, "login" | "signsIn">, logins: readonly SavedLogin[]): SavedLogin | null {
  if (!request.signsIn) return null;
  const always = fitting(request, logins).filter((login) => login.agents === "always");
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
    const login = standing(request, logins);
    if (!login) return;
    answered.set(request.id, origin);
    await submitSecret(request, Object.fromEntries(request.fields.map(({ name }) => [name, savedLoginValue(login.id, true)])), false);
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
    if (serverOfSession(request.sessionId) !== LOCAL || failed.has(request.target.origin) || !request.login || !request.signsIn) continue;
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
