import { useTranslate } from "@/lib/i18n";
import { useEffect, useReducer, useState } from "react";
import SecretRequest, { type SecretRequestView } from "@/components/chat/SecretRequest";
import { fitting, useCheckingLogins } from "@/lib/agentLogins";
import { savedPasswords, type SavedLogin } from "@/lib/passwords";
import { IS_MAC } from "@/lib/platform";
import { LOCAL, serverOfSession } from "@/lib/transport";
import { denySecret, submitSecret, useSecretRequests, type SecretHandoff } from "@/lib/secrets";

/// A hand-off as the card draws it.
export function secretView(request: SecretHandoff): SecretRequestView {
  const { target } = request;
  return {
    id: request.id,
    agent: request.agent,
    purpose: request.purpose,
    fields: request.fields.map((field) => ({ id: field.name, label: field.label })),
    target: target.kind === "browser" ? {
      ...target,
      fields: target.fields.map((field) => ({ id: field.name, selector: field.selector })),
      submit: { selector: target.submit, label: request.submitLabel ?? undefined },
    } : target.kind === "figma_credential" ? target : { ...target, cwd: request.cwd },
    expiresAt: request.expiresAt,
    status: request.clientError && request.state === "pending" ? "unconfirmed" : request.state,
    message: request.clientError ?? request.message ?? undefined,
    keepFile: request.keepFile,
    keepBlocked: request.keepBlocked ?? undefined,
  };
}

const LINGER_MS = 15_000;
const firstSeenSettled = new Map<string, number>();

/// When a settled row goes away, or `undefined` while it still needs the reader.
/// First sight covers a server too old to send `settledAt`; the earlier of the
/// two keeps a request settled long ago from reappearing on a session reopen.
function hideAt(request: SecretHandoff) {
  if (request.state === "pending" || request.state === "running") return undefined;
  let seen = firstSeenSettled.get(request.id);
  if (seen === undefined) firstSeenSettled.set(request.id, (seen = Date.now()));
  return Math.min(seen, request.settledAt ?? seen) + LINGER_MS;
}

/// Settled outcomes show for 15s, then leave the chat.
function useLingering(requests: SecretHandoff[]) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const now = Date.now();
  const ends = requests.map(hideAt);
  const next = Math.min(...ends.filter((end): end is number => end !== undefined && end > now));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const id = setTimeout(tick, next - Date.now());
    return () => clearTimeout(id);
  }, [next]);
  return requests.filter((_, i) => ends[i] === undefined || ends[i] > now);
}

/// The logins saved for the site a pending card signs in to. This Mac's
/// sessions alone: another machine's agent drives a browser there.
function useSavedLogins(request: SecretHandoff): SavedLogin[] {
  const { target, state, sessionId } = request;
  const [logins, setLogins] = useState<SavedLogin[]>([]);
  const local = IS_MAC && serverOfSession(sessionId) === LOCAL;
  const origin = local && state === "pending" && target.kind === "browser" ? target.origin : null;
  useEffect(() => {
    if (!origin) return setLogins([]);
    let left = false;
    void savedPasswords(origin).then((saved) => !left && setLogins(saved)).catch(() => undefined);
    return () => { left = true; };
  }, [origin]);
  return fitting(request, logins);
}

function Card({ request, autoFocus }: { request: SecretHandoff; autoFocus: boolean }) {
  const tr = useTranslate();
  const saved = useSavedLogins(request).map(({ id, username }) => {
    const label = request.login === "code"
      ? username ? tr("Use saved code for {{0}}", username) : tr("Use saved code")
      : username ? tr("Use saved password for {{0}}", username) : tr("Use saved password");
    return { id, label };
  });
  return (
    <SecretRequest
      request={{ ...secretView(request), saved }}
      autoFocus={autoFocus}
      onSubmit={(values, { keepFile }) => submitSecret(request, values, keepFile)}
      onDeny={() => { void denySecret(request); }}
    />
  );
}

/// Hidden panes unmount the forms so a half-entered secret cannot survive navigation.
export default function SecretRequests({ sessionId, active }: { sessionId?: string; active: boolean }) {
  const checking = useCheckingLogins();
  const requests = useLingering(useSecretRequests(sessionId)).filter(({ id, state }) => state !== "pending" || !checking.has(id));
  if (!active) return null;
  return requests.map((request) => (
    <Card
      key={request.id}
      request={request}
      autoFocus={active && request.id === requests.find((r) => r.state === "pending")?.id}
    />
  ));
}
