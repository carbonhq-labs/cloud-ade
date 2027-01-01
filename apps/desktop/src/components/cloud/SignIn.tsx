import { useTranslate } from "@/lib/i18n";
import { useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";
import CarbonIcon from "@/components/CarbonIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request, signInAfterVerification, socialLogin, type Catalog } from "@/lib/workspaceCloud";
import { useCloud, type Run } from "./useCloud";

export default function SignIn({ onboarding, next, skip }: { onboarding?: boolean; next?: () => void; skip?: () => void }) {
  const tr = useTranslate();
  const { catalog, overview, hasSession, busy, error, setError, run, refresh, logout } = useCloud();
  return <div className="mx-auto max-w-sm text-center">
    {onboarding ? <CarbonIcon className="mx-auto mb-2 size-12" /> : !hasSession &&
      <p className="text-ui text-muted-foreground">{tr("You’re using Carbon Free on this computer.")}</p>}
    {hasSession && <Button className={onboarding ? "fixed top-11 right-5" : "mt-2"} disabled={busy} size="sm" variant="ghost" onClick={() => run(async () => {
      await logout();
      if (!overview) await refresh();
    })}>{tr("Log out")}</Button>}
    <fieldset disabled={busy} className={onboarding ? "onboarding-step min-w-0" : "min-w-0"}>
      {overview ? <Button onClick={next}>{tr("Continue as")} {overview.user.name}<ArrowRight /></Button>
        : hasSession || !catalog ? error ? <Button variant="outline" onClick={() => run(refresh)}>{tr("Try again")}</Button>
          : <p role="status">{hasSession ? tr("Checking your account…") : tr("Loading sign-in…")}</p>
        : <Auth catalog={catalog} run={run} done={refresh} clear={() => setError("")} />}
    </fieldset>
    {error && <p role="alert" className="my-3 text-destructive">{error === "Failed to fetch" ? tr("Can’t reach Carbon Cloud. Check your connection and try again.") : error}</p>}
    {skip && !hasSession && <div className="mx-auto max-w-xs border-t border-border pt-4">
      <Button type="button" variant="ghost" disabled={busy && !!catalog} onClick={skip}>{tr("Continue with Free")}<ArrowRight /></Button>
      <p className="mt-1 text-xs text-muted-foreground">{tr("Work locally. Sign in later in Settings → Profile.")}</p>
    </div>}
  </div>;
}

function Auth({ catalog, run, done, clear }: { catalog: Catalog; run: Run; done: () => Promise<void>; clear: () => void }) {
  const tr = useTranslate();
  const [signup, setSignup] = useState(false);
  const [exchange, setExchange] = useState<(code: string) => Promise<void>>();
  const onboarding = catalog.hosted ?? catalog.sandbox;
  if (signup && onboarding?.enrollment) {
    return <VerifyAccount run={run} done={done} clear={clear} back={() => setSignup(false)} />;
  }
  return <form className="mx-auto grid max-w-xs gap-3 py-5" onSubmit={event => {
    event.preventDefault();
    const { previewCode, ...values } = Object.fromEntries(new FormData(event.currentTarget));
    run(async () => {
      if (exchange) await exchange(String(values.code));
      else await request(signup ? "api/auth/sign-up/email" : "api/auth/sign-in/email", values, undefined, previewCode ? String(previewCode) : undefined);
      await done();
    });
  }}>
    <h2 className="mb-1 text-center text-lg font-medium">{signup ? tr("Create your Carbon account") : tr("Sign in to Carbon")}</h2>
    {exchange ? <>
      <Input name="code" required placeholder={tr("Code from your browser")} aria-label={tr("Sign-in code")} />
      <Button>{tr("Finish sign-in")}</Button>
      <Button type="button" variant="ghost" onClick={() => setExchange(undefined)}>{tr("Use another method")}</Button>
    </> : <>
      {catalog.providers.map(id => <Button key={id} type="button" variant="outline"
        onClick={() => run(async () => { const finish = await socialLogin(id); setExchange(() => finish); })}>
        {tr("Continue with")} {id === "github" ? "GitHub" : "Google"}</Button>)}
      {signup && catalog.preview && <Input required name="previewCode" type="password" autoComplete="off" aria-label={tr("Preview code")} placeholder={tr("Preview code")} />}
      {signup && <Input required name="name" aria-label={tr("Name")} placeholder={tr("Name")} autoComplete="name" />}
      <Input required name="email" type="email" aria-label={tr("Email")} placeholder={tr("Email")} autoComplete="email" />
      <Input required minLength={8} name="password" type="password" aria-label={tr("Password")} placeholder={tr("Password")} autoComplete={signup ? "new-password" : "current-password"} />
      <Button>{signup ? tr("Create account") : tr("Sign in")}</Button>
      {(!onboarding || onboarding.enrollment) &&
        <Button type="button" variant="ghost" onClick={() => { clear(); setSignup(!signup); }}>{signup ? tr("Use an existing account") : tr("Create an account")}</Button>}
    </>}
  </form>;
}

function VerifyAccount({ run, done, clear, back }: { run: Run; done: () => Promise<void>; clear: () => void; back: () => void }) {
  const tr = useTranslate();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(0);
  const [canResend, setCanResend] = useState(false);
  useEffect(() => {
    if (!sent) return;
    const timer = setTimeout(() => setCanResend(true), 60_000);
    return () => clearTimeout(timer);
  }, [sent]);
  const send = () => run(async () => {
    await request("onboarding/start", { email: email.trim() });
    setCanResend(false);
    setSent(n => n + 1);
  });
  return <form className="mx-auto grid max-w-xs gap-3 py-5" onSubmit={event => {
    event.preventDefault();
    if (!sent) return send();
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password"));
    run(async () => {
      await request("onboarding/finish", { email: email.trim(), code: String(form.get("code")).trim(), name: form.get("name"), password });
      back();
      await signInAfterVerification(email.trim(), password);
      await done();
    });
  }}>
    <div className="mb-2 grid gap-1">
      <h2 className="text-lg font-medium">{sent ? tr("Verify your email") : tr("Create your Carbon account")}</h2>
      <p className="text-ui text-pretty text-muted-foreground" role="status">{sent
        ? <>{tr("Enter the")} {sent > 1 ? tr("new ") : ""}{tr("code sent to")} <strong className="font-medium text-foreground [overflow-wrap:anywhere]">{email.trim()}</strong>{tr(". It expires in 10 minutes.")}</>
        : tr("We’ll email you a code to verify your address.")}</p>
    </div>
    {sent ? <>
      <Input key={sent} name="code" aria-label={tr("Verification code")} autoComplete="one-time-code" autoCapitalize="none" spellCheck={false}
        placeholder={tr("Paste verification code")} required autoFocus />
      <Input name="name" aria-label={tr("Name")} autoComplete="name" placeholder={tr("Name")} required />
      <Input name="password" aria-label={tr("Password")} type="password" autoComplete="new-password" minLength={8} required placeholder={tr("Password (8+ characters)")} />
      <Button>{tr("Verify and create account")}<ArrowRight /></Button>
      <div className="flex justify-center gap-1">
        <Button type="button" size="sm" variant="ghost" onClick={() => { clear(); setSent(0); }}>{tr("Change email")}</Button>
        <Button type="button" size="sm" variant="ghost" disabled={!canResend} onClick={send}>{tr("Resend code")}</Button>
      </div>
    </> : <>
      <Input name="email" type="email" aria-label={tr("Email")} autoComplete="email" placeholder={tr("Email")} required autoFocus
        value={email} onChange={event => setEmail(event.target.value)} />
      <Button>{tr("Send verification code")}<ArrowRight /></Button>
      <Button type="button" variant="ghost" onClick={() => { clear(); back(); }}>{tr("Use an existing account")}</Button>
    </>}
  </form>;
}
