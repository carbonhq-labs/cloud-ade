import { useTranslate } from "@/lib/i18n";
import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, ChevronLeft, Copy, LoaderCircle } from "lucide-react";
import { ExternalLinkOutline18 } from "@/components/icons/nucleo";
import { drawer } from "@/components/settings/ConnectionCard";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cloudProviders } from "@/lib/cloudAccounts";
import { invoke, LOCAL } from "@/lib/transport";

type Login = { id: string; userCode: string; verificationUri: string };
type Account = { pin: string; label: string };
type Step = { state: "starting" } | { state: "pending"; login: Login } |
  { state: "verified"; account: Account } | { state: "failed"; message: string };

type Props = {
  owner: string;
  workspace: string;
  replacing: boolean;
  close: () => void;
  save: (pin: string) => Promise<void>;
};

function cancel(id: string) {
  void invoke("cancel_hosted_login", { id }, LOCAL).catch(() => {});
}

export default function CodexDeviceLogin({ owner, workspace, replacing, close, save }: Props) {
  const tr = useTranslate();
  const [attempt, setAttempt] = useState(0);
  const [step, setStep] = useState<Step>({ state: "starting" });
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState<"code" | "link">();

  useEffect(() => {
    let live = true;
    let id: string | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const expiry = setTimeout(() => fail("This code expired. Try again to get a new code."), 15 * 60_000);

    function stop() {
      live = false;
      clearTimeout(timer);
      clearTimeout(expiry);
      if (id) cancel(id);
      id = undefined;
    }
    function fail(message: string) {
      if (!live) return;
      stop();
      setStep({ state: "failed", message });
    }
    async function poll() {
      try {
        const account = await invoke<Account | null>("poll_hosted_login", { id }, LOCAL);
        if (!live) return;
        if (!account) timer = setTimeout(poll, 2000);
        else setStep({ state: "verified", account });
      } catch {
        fail("Couldn’t verify this code. It may have expired.");
      }
    }
    async function start() {
      if (!live) return;
      try {
        const login = await invoke<Login>("start_hosted_codex_login", { owner, workspace }, LOCAL);
        if (!live) return cancel(login.id);
        id = login.id;
        if (!id || !login.userCode || login.verificationUri !== "https://auth.openai.com/codex/device") {
          return fail("Couldn’t get a valid Codex sign-in code.");
        }
        setStep({ state: "pending", login });
        timer = setTimeout(poll, 2000);
      } catch {
        fail("Couldn’t start sign-in. Install or update Codex on this Mac, then try again.");
      }
    }
    queueMicrotask(start);
    return stop;
  }, [owner, workspace, attempt]);

  async function copy(value: string, kind: "code" | "link") {
    setNotice("");
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
    } catch {
      setCopied(undefined);
      setNotice(tr("Couldn’t copy to the clipboard. Try again."));
    }
  }

  async function connect(account: Account) {
    if (saving) return;
    setSaving(true);
    setNotice("");
    try {
      await save(account.pin);
      close();
    } catch {
      setSaving(false);
      setNotice(tr("Couldn’t save your Codex sign-in. Try again or go back to reconnect."));
    }
  }

  function open(url: string) {
    setNotice("");
    void openUrl(url).catch(() => setNotice(tr("Couldn’t open your browser. Try again.")));
  }

  return <Dialog open onOpenChange={value => { if (!value && !saving) close(); }}>
    <DialogContent dismissible={!saving} showClose={!saving}
      className={`${drawer} grid-rows-[auto_minmax(0,1fr)_auto] gap-0 p-0`}>
      <DialogHeader className="gap-2 px-5 pt-5">
        <div className="flex items-center gap-2.5 pr-6">
          <button type="button" disabled={saving} aria-label={tr("Back to connections")} onClick={close}
            className="-ml-1 cursor-pointer rounded-sm text-muted-foreground hover:text-foreground">
            <ChevronLeft className="size-4" />
          </button>
          <DialogTitle className="text-sm">{tr("Connect Codex")}</DialogTitle>
        </div>
        <DialogDescription>{tr("Approving the code signs Codex in on this Mac, replacing its current account. You can then use the same sign-in in Cloud.")}</DialogDescription>
      </DialogHeader>
      <div className="min-w-0 space-y-4 overflow-y-auto px-5 py-4">
        {step.state === "starting" && <p role="status">{tr("Getting your sign-in code…")}</p>}
        {step.state === "pending" && <>
          <ol className="list-decimal space-y-4 pl-5 marker:text-muted-foreground">
            <li className="pl-1">{tr("Copy this code")}
              <div className="mt-1.5 flex h-9 items-center gap-2 rounded-md border border-border bg-input/15 pr-1 pl-2.5">
                <code className="flex-1 select-all text-sm font-medium tracking-wide">{step.login.userCode}</code>
                <Button type="button" size="icon-sm" variant="ghost" aria-label={copied === "code" ? tr("Code copied") : tr("Copy code")}
                  onClick={() => void copy(step.login.userCode, "code")}>{copied === "code" ? <Check /> : <Copy />}</Button>
              </div>
            </li>
            <li className="pl-1">{tr("Sign in to ChatGPT, select your workspace if prompted, and enter the code.")}
              <div className="mt-2 flex flex-wrap gap-2">
                <Button type="button" size="sm" onClick={() => open(step.login.verificationUri)}>
                  {tr("Verification page")} <ExternalLinkOutline18 />
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => void copy(step.login.verificationUri, "link")}>
                  {copied === "link" ? <><Check />{tr("Link copied")}</> : <><Copy />{tr("Copy link")}</>}
                </Button>
              </div>
            </li>
          </ol>
          <div className="space-y-1 pl-6">
            <p role="status" className="flex items-center gap-2"><LoaderCircle className="size-3.5 animate-spin" />{tr("Waiting for Codex")}</p>
            <p className="text-muted-foreground">{tr("Only continue if you started this login in Carbon.")}</p>
          </div>
        </>}
        {step.state === "verified" && <>
          <p role="status" className="flex items-center gap-2"><Check className="size-4 shrink-0" />
            <span className="wrap-anywhere">{step.account.label}</span></p>
          <p className="text-pretty text-muted-foreground">
            {replacing && tr("This will replace your Cloud connection. ")}
            {tr("Cloud saves an encrypted copy for your private Codex machines. Trusted project code can read it. Reconnect when it expires. Your refresh token stays on this Mac.")}
          </p>
        </>}
        {step.state === "failed" && <>
          <p role="alert" className="text-destructive">{step.message}</p>
          <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => {
            setNotice("");
            setCopied(undefined);
            setStep({ state: "starting" });
            setAttempt(n => n + 1);
          }}>{tr("Try again")}</Button>
        </>}
        {notice && <p role="alert" className="text-destructive">{notice}</p>}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-4">
        <button type="button" className="mr-auto inline-flex cursor-pointer items-center gap-1 text-[#405bd7] hover:underline dark:text-[#819aff]"
          onClick={() => open(cloudProviders.codex.help)}>
          {tr("Having trouble signing in?")} <ExternalLinkOutline18 className="size-3" />
        </button>
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={close}>{tr("Cancel")}</Button>
        {step.state === "verified" && <Button type="button" size="sm" disabled={saving} onClick={() => void connect(step.account)}>
          {saving ? tr("Saving…") : tr("Use in Cloud")}
        </Button>}
      </div>
    </DialogContent>
  </Dialog>;
}
