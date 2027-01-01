import { useTranslate } from "@/lib/i18n";
import { useState, type FormEvent } from "react";
import { KeyRound, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  answerSignin,
  hideLogins,
  siteName,
  useLoginsHidden,
  useSignin,
  type SavedLogin,
  type Signin,
} from "@/lib/passwords";

/// The row under the address for signing in: whether to keep the password just
/// used, or which saved one to fill. Above the page rather than over it, so a
/// site can neither draw nor cover it.
export default function SigninNotice({ tab }: { tab: number | undefined }) {
  const signin = useSignin(tab);
  const hidden = useLoginsHidden(signin);
  // An extension fills here instead. The key in the toolbar still does.
  if (!signin || signin.quiet) return null;
  if (signin.offer) return <SaveRow key={signin.offer.id} tab={signin.tab} offer={signin.offer} />;
  if (hidden || !signin.logins.length) return null;
  return <FillRow key={`${signin.tab} ${signin.origin} ${signin.page} ${signin.fields}`} signin={signin} />;
}

const row = "flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-card px-3 py-1 text-ui";

function SaveRow({ tab, offer }: { tab: number; offer: NonNullable<Signin["offer"]> }) {
  const tr = useTranslate();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [known] = useState(!!offer.replaces);
  const answer = (given: Parameters<typeof answerSignin>[1]) => {
    setBusy(true);
    setProblem(null);
    void answerSignin(tab, given)
      .catch((error: unknown) => setProblem(String(error)))
      .finally(() => setBusy(false));
  };
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    answer({ kind: "save", offer: offer.id, username: String(new FormData(event.currentTarget).get("username") ?? ""), replaces: offer.replaces });
  };
  const site = siteName(offer.origin);
  return (
    <form onSubmit={save} aria-label={tr("Password for {{0}}", site)} className={`ph-no-capture ${row}`}>
      <KeyRound aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        <span role="status" className="min-w-0 truncate">
          {offer.provider ? tr("Remember ") : offer.replaces ? tr("Update password for ") : tr("Save password for ")}
          <span className="font-medium">{site}</span>
          {offer.provider && tr(" uses {{0}}", offer.provider)}?
        </span>
        <div className="flex min-w-0 flex-1 basis-64 items-center gap-2">
          <Input
            name="username"
            aria-label={offer.provider ? tr("Account") : tr("Username")}
            placeholder={offer.provider ? tr("{{0}} account", offer.provider) : tr("Username")}
            defaultValue={offer.username}
            // A new password for a login already saved is that login's. One the
            // reader typed the name of can still be named otherwise.
            readOnly={known}
            autoComplete="off"
            spellCheck={false}
            className="h-7 min-w-20 flex-1"
          />
          <Button type="submit" size="sm" disabled={busy}>{offer.replaces ? tr("Update") : tr("Save")}</Button>
          {!offer.replaces && (
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => answer({ kind: "never", offer: offer.id })}>
              {tr("Never")}
            </Button>
          )}
        </div>
      </div>
      <Button type="button" variant="ghost" size="icon-xs" aria-label={tr("Not now")} disabled={busy} onClick={() => answer({ kind: "dismiss", offer: offer.id })}>
        <X />
      </Button>
      {problem && <p role="alert" className="basis-full text-destructive">{problem}</p>}
    </form>
  );
}

function FillRow({ signin }: { signin: Signin }) {
  const tr = useTranslate();
  const [problem, setProblem] = useState<string | null>(null);
  const fill = (login: SavedLogin) => {
    setProblem(null);
    void answerSignin(signin.tab, { kind: "fill", id: login.id })
      .then(() => hideLogins(signin, "next step"))
      .catch((error: unknown) => setProblem(String(error)));
  };
  const services = signin.logins.filter((login) => login.provider);
  const logins = signin.logins.filter((login) => !login.provider);
  return (
    <div role="group" aria-label={tr("Saved logins for {{0}}", siteName(signin.origin))} className={`ph-no-capture ${row}`}>
      <KeyRound aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <div className="flex max-h-24 min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 overflow-y-auto">
        {logins.length > 0 && <span>{tr("Fill")} {signin.fields === "code" ? tr("code") : tr("password")} {tr("for")}</span>}
        {logins.map((login) => (
          <Button key={login.id} type="button" variant="outline" size="sm" className="max-w-full" onClick={() => fill(login)}>
            <span className="truncate">{login.username || tr("No username")}</span>
          </Button>
        ))}
        {services.map((login) => (
          <span key={login.id} className="min-w-0 truncate text-muted-foreground">
            {tr("You sign in with")} {login.provider}{login.username && tr(" as {{0}}", login.username)}
          </span>
        ))}
      </div>
      <Button type="button" variant="ghost" size="icon-xs" aria-label={tr("Hide saved passwords")} onClick={() => hideLogins(signin, "another site")}>
        <X />
      </Button>
      {problem && <p role="alert" className="basis-full text-destructive">{problem}</p>}
    </div>
  );
}
