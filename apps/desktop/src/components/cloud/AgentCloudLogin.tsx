import { translate as tr, useLanguage } from "@/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, LoaderCircle } from "lucide-react";
import { ExternalLinkOutline18 } from "@/components/icons/nucleo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { agentLogins, cloudAgentName, offersAgentLogin, type LoginAgent } from "@/lib/cloudAccounts";
import { invoke, LOCAL } from "@/lib/transport";
import { loadOverview, nativeMac, type Overview } from "@/lib/workspaceCloud";

type Account = { pin: string; label: string };
type Login = { id: string; url: string; code: string | null };
type Step = { state: "starting" } | { state: "pending"; login: Login; answered?: boolean } | { state: "checked"; account: Account } | { state: "removing" };

const endpoint = import.meta.env.VITE_CARBON_CLOUD_URL?.replace(/\/$/, "");
const COPIED = "Cloud saves an encrypted copy and puts it on your own private machines. Code that runs there can read it.";
/// `browser` is a sign-in made for Cloud alone. Without it Cloud takes what this Mac already holds.
const DETAILS: Record<LoginAgent, { browser?: boolean; about: string; kept: string; missing?: string }> = {
  grok: { browser: true, about: "Sign in with your Grok subscription for Cloud. It’s separate from the sign-in on this Mac.",
    kept: "Cloud saves this sign-in encrypted and renews it. Your private machines only get short-lived access, which code that runs there can read." },
  "acp:antigravity-acp": { browser: true, about: "Sign in with Google for Cloud. It’s separate from any sign-in on this Mac.", kept: COPIED },
  pi: { about: "Use the Anthropic, OpenAI and xAI API keys saved in pi. Subscriptions you signed in to in pi stay on this Mac.",
    kept: "Cloud saves an encrypted copy. Your machines use the keys through Cloud and never hold them.",
    missing: "pi has no Anthropic, OpenAI or xAI API key saved on this Mac." },
  "acp:devin": { about: "Use this Mac’s Devin sign-in.", kept: COPIED,
    missing: "Devin isn’t signed in on this Mac. Run devin auth login in Terminal, then check again." },
};
const message = (e: unknown, fallback: string) => typeof e === "string" && e.length < 150 ? e : fallback;
const cancel = (id: string) => void invoke("cancel_hosted_login", { id }, LOCAL).catch(() => {});

/// One agent's sign-in on Cloud: connecting it, replacing it and taking it off.
export default function AgentCloudLogin({ overview, workspace, id }: { overview: Overview; workspace: string; id: LoginAgent }) {
  useLanguage();
  const [step, setStep] = useState<Step>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const provider = agentLogins[id];
  const saved = overview.versions[provider];
  const offered = offersAgentLogin(overview, id);
  const { browser, about, kept, missing } = DETAILS[id];
  const name = cloudAgentName(id);
  const owner = overview.user.id;
  const pending = step?.state === "pending" ? step.login.id : undefined;
  // The Mac holds a finished sign-in under the same id until it is saved or dropped.
  const [held, setHeld] = useState<string>();

  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);
  useEffect(() => {
    if (held) return () => cancel(held);
  }, [held]);
  useEffect(() => {
    if (!pending) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const account = await invoke<Account | null>("poll_hosted_login", { id: pending }, LOCAL);
        if (!live) return;
        if (account) setStep({ state: "checked", account });
        else timer = setTimeout(() => void poll(), 1500);
      } catch {
        if (!live) return;
        setStep(undefined);
        setError(tr("This sign-in didn’t finish. Start it again."));
      }
    };
    timer = setTimeout(() => void poll(), 1500);
    return () => { live = false; clearTimeout(timer); };
  }, [pending]);

  if (!nativeMac) return <p>{tr("Open Carbon on your Mac to connect")} {name}.</p>;

  function reset() {
    setHeld(undefined);
    setStep(undefined);
    setCode("");
    setError("");
  }
  async function run(action: () => Promise<void>, fallback: string) {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(message(e, fallback)); }
    finally { setBusy(false); }
  }
  const start = () => run(async () => {
    reset();
    if (!browser) {
      const account = await invoke<Account | null>("hosted_login", { provider }, LOCAL);
      if (!account) throw missing;
      return setStep({ state: "checked", account });
    }
    setStep({ state: "starting" });
    try {
      const login = await invoke<Login>("start_hosted_agent_login", { provider, owner, workspace }, LOCAL);
      if (!open.current) return cancel(login.id);
      setHeld(login.id);
      setStep({ state: "pending", login });
    } catch (e) {
      setStep(undefined);
      throw e;
    }
  }, "Couldn’t start this sign-in. Try again.");
  const save = (pin: string | null) => run(async () => {
    await invoke("save_hosted_login", { endpoint, owner, workspace, provider, previous: saved ?? null, checked: pin }, LOCAL);
    reset();
    const latest = await loadOverview();
    if (latest.user.id !== owner || !!latest.versions[provider] !== !!pin) throw new Error();
  }, "Couldn’t confirm the connection. Check your account and try again.");
  const answer = (login: Login) => run(async () => {
    await invoke("answer_hosted_login", { id: login.id, code }, LOCAL);
    setStep({ state: "pending", login, answered: true });
  }, "Couldn’t send this code. Start again.");

  return <div className="grid min-w-0 gap-2">
    <p className="text-pretty text-muted-foreground">{offered ? about : tr("{{0}} isn’t available on Cloud right now. You can still disconnect it.", name)}</p>
    {saved && !step && <p className="flex items-center gap-1.5"><Check className="size-3.5" />{tr("Saved in Cloud")}</p>}
    {id === "pi" && overview.agentLogins?.includes("grok_subscription") && <p className="text-pretty text-muted-foreground">
      {overview.versions.grok_subscription ? tr("Grok models in pi use your Grok Build sign-in on Cloud.") : tr("Connect Grok Build too, and pi can use your Grok subscription on Cloud.")}</p>}
    {(!step || step.state === "starting") && <div className="flex flex-wrap gap-2">
      {offered && <Button type="button" size="sm" variant={saved ? "outline" : "default"} disabled={busy} onClick={() => void start()}>
        {step ? tr("Starting…") : saved ? browser ? tr("Sign in again") : tr("Check for changes") : browser ? tr("Sign in") : tr("Check sign-in")}</Button>}
      {saved && !step && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setStep({ state: "removing" })}>{tr("Disconnect from Cloud")}</Button>}
    </div>}
    {step?.state === "pending" && <>
      {step.login.code && <p>{tr("Check that the page shows this code:")} <code className="font-medium select-all">{step.login.code}</code></p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" onClick={() => void openUrl(step.login.url).catch(() => setError(tr("Couldn’t open your browser. Try again.")))}>
          {tr("Open sign-in page")} <ExternalLinkOutline18 /></Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={reset}>{tr("Cancel")}</Button>
      </div>
      {!step.login.code && !step.answered && <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void answer(step.login); }}>
        <Input aria-label={tr("Code from the sign-in page")} placeholder={tr("Paste the code from the page")} autoComplete="off" spellCheck={false}
          value={code} onChange={e => setCode(e.target.value)} />
        <Button size="sm" variant="outline" disabled={busy || !code.trim()}>{tr("Continue")}</Button>
      </form>}
      {(step.login.code || step.answered) && <p role="status" className="flex items-center gap-2 text-muted-foreground">
        <LoaderCircle className="size-3.5 animate-spin" />{step.answered ? tr("Finishing sign-in…") : tr("Waiting for you to approve it…")}</p>}
    </>}
    {step?.state === "checked" && <div className="flex flex-wrap items-center gap-2">
      <span className="mr-auto wrap-anywhere">{step.account.label}</span>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={reset}>{tr("Cancel")}</Button>
      <Button type="button" size="sm" disabled={busy} onClick={() => void save(step.account.pin)}>
        {busy ? tr("Saving…") : saved ? tr("Replace in Cloud") : tr("Use in Cloud")}</Button>
    </div>}
    {step?.state === "removing" && <div className="flex flex-wrap items-center gap-2">
      <p className="mr-auto">{tr("New threads lose access. A machine that already has a copy may keep it until it’s deleted.")}</p>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={reset}>{tr("Cancel")}</Button>
      <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => void save(null)}>{tr("Disconnect")}</Button>
    </div>}
    <p className="text-xs text-pretty text-muted-foreground">{kept}</p>
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </div>;
}
