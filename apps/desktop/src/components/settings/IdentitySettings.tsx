import { translate, useTranslate, displayLocale } from "@/lib/i18n";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { Building2, Check, CircleCheck, Clock, Copy, Ellipsis, Plus, TriangleAlert, UserKey, X } from "lucide-react";
import { saveSetting } from "@/components/cloud/PrivateWorkflow";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { hasPrivateWorkflows, loadOverview, request, type Domain, type Overview, type Workspace } from "@/lib/workspaceCloud";

type Action = "domainAdd" | "domainVerify" | "domainRemove";
const PROVIDERS = "Google Workspace, Okta, Microsoft Entra ID and 5 more";
const GRACE_DAYS = 7;
// The server's rule, so a name it would refuse is caught before the round trip.
const shape = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/// Tidies typed input the way the server does, so the hint names the domain that will be saved.
export const domainName = (value: string) => value.trim().toLowerCase().replace(/^@/, "").replace(/\.$/, "");

/// One domain call, then a fresh overview.
async function call(overview: Overview, w: Workspace, action: Action, domain: string) {
  const result = overview.hosted ? await saveSetting<Domain>(w.id, action, { domain })
    : await request<Domain>(action, { workspace: w.id, domain });
  await loadOverview().catch(() => {});
  return result;
}

/// Why domains can't be changed here, or nothing when they can.
function domainLock(overview: Overview, w: Workspace) {
  if (overview.sandbox || (overview.hosted && !hasPrivateWorkflows(overview))) return "This Cloud service can’t manage domains yet.";
  if (!(overview.hosted ? w.owner : w.admin)) return "Only the owner and admins manage domains.";
}

function Section({ title, note, action, children }: { title: string; note: string; action?: ReactNode; children: ReactNode }) {
  return <section className="settings-section" data-setting={title}>
    <header>
      <h2>{translate(title)}</h2>
      <div className="identity-note"><p>{note}</p>{action}</div>
    </header>
    {children}
  </section>;
}

/// The Identity & access page: email domains proved with DNS, and where single sign-on and the two-step rule go.
export default function IdentitySettings({ w, overview, children }: { w: Workspace; overview: Overview; children?: ReactNode }) {
  const tr = useTranslate();
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [toast, setToast] = useState("");
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const domains = w.domains ?? [];
  const lock = domainLock(overview, w);
  const verified = domains.some(d => d.verified);
  const record = domains.find(d => d.domain === open);

  async function remove(domain: string) {
    setError("");
    try { await call(overview, w, "domainRemove", domain); }
    catch (e) { setError(e instanceof Error ? e.message : tr("Couldn’t remove the domain.")); }
  }

  return <div className="settings-stack device-settings identity-settings">
    <Section title="Domains" note={tr("People with a verified email on these domains can join")}
      action={!lock && <Button size="sm" variant="ghost" className="-mr-2" onClick={() => setAdding(true)}><Plus />{tr("Add domain")}</Button>}>
      <div className="settings-card identity-table" role="table" aria-label={tr("Domains")}>
        <div className="identity-grid identity-head" role="row">
          <span role="columnheader">{tr("Domain")}</span><span role="columnheader">{tr("Verification")}</span>
          <span role="columnheader">{tr("Single sign-on")}</span><span role="columnheader"><span className="sr-only">{tr("Actions")}</span></span>
        </div>
        {domains.map(d => <div key={d.domain} className="identity-grid identity-row" role="row">
          <span role="cell" className="min-w-0">
            <button type="button" className="identity-domain" onClick={() => setOpen(d.domain)}>{d.domain}</button>
          </span>
          <span role="cell"><Status domain={d} /></span>
          <span role="cell" className="text-muted-foreground">{d.verified ? tr("Not connected") : tr("Verify first")}</span>
          <span role="cell" className="flex justify-end">
            {!lock && <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon-sm" variant="ghost" aria-label={tr("Actions for {{0}}", d.domain)}><Ellipsis /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setOpen(d.domain)}>{d.verified ? tr("View DNS record") : tr("Verify")}</DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(d.domain)}>{tr("Remove domain")}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>}
          </span>
        </div>)}
        {!domains.length && <div role="row"><p role="cell" className="identity-empty">{w.domains || !lock ? tr("No domains yet") : lock}</p></div>}
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </Section>

    <Section title="Single sign-on" note={tr("Members on your domains sign in through your company’s identity provider")}>
      <div className="settings-card settings-rows">
        <div className="identity-item">
          <span className="identity-icon"><Building2 /></span>
          <span className="min-w-0 flex-1">{tr("No identity provider connected")}
            <span className="identity-sub">{verified ? PROVIDERS : tr("Verify a domain with DNS to set up single sign-on")}</span>
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button size="sm" variant="outline" aria-disabled onClick={e => e.preventDefault()} className="aria-disabled:opacity-50">{tr("Set up")}</Button>
            </TooltipTrigger>
            <TooltipContent>{verified ? tr("Single sign-on isn’t available yet") : tr("Verify a domain first")}</TooltipContent>
          </Tooltip>
        </div>
      </div>
    </Section>

    <Section title="Two-step verification" note={tr("A second factor on top of every other sign-in")}>
      <div className="settings-card settings-rows">
        <label className="identity-item" data-setting="Require two-step verification">
          <span className="identity-icon"><UserKey /></span>
          <span className="min-w-0 flex-1">{tr("Require two-step verification")}
            <span className="identity-sub">{tr("Set up two-step verification on your account first. Security doesn’t offer it yet.")}</span>
          </span>
          <Switch aria-label={tr("Require two-step verification")} checked={false} disabled />
        </label>
      </div>
    </Section>

    {children}

    <AddDomain open={adding} onClose={() => setAdding(false)} add={async domain => {
      const added = await call(overview, w, "domainAdd", domain);
      setAdding(false);
      setOpen(added.domain);
    }} />
    <DnsRecord domain={record} locked={!!lock} onClose={() => setOpen(null)} verify={async domain => {
      await call(overview, w, "domainVerify", domain);
      setOpen(null);
      setToast(tr("{{0}} verified", domain));
    }} />
    <AlertDialog open={!!removing} onOpenChange={next => { if (!next) setRemoving(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tr("Remove")} {removing}?</AlertDialogTitle>
          <AlertDialogDescription>{tr("New people on it stop joining automatically. Members who already joined stay. Adding it back needs a new TXT record.")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{tr("Cancel")}</AlertDialogCancel>
          <AlertDialogAction destructive onClick={() => { if (removing) void remove(removing); }}>{tr("Remove domain")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <Toast text={toast} onDismiss={() => setToast("")} />
  </div>;
}

function Status({ domain }: { domain: Domain }) {
  const tr = useTranslate();
  if (!domain.verified) {
    // Cloud checks a pending domain for its first week only, and a lapsed one not at all, so past that it waits on Verify.
    const idle = domain.missing != null || Date.now() / 1000 - domain.created > GRACE_DAYS * 86400;
    if (!idle) return <span className="identity-pill"><Clock />{tr("Waiting for DNS")}</span>;
    return <Tooltip>
      <TooltipTrigger asChild>
        <span className="identity-pill" data-tone="warning" tabIndex={0}><TriangleAlert />{domain.missing != null ? tr("Lapsed") : tr("Not verified")}</span>
      </TooltipTrigger>
      <TooltipContent>{tr("Publish the TXT record, then choose Verify")}</TooltipContent>
    </Tooltip>;
  }
  if (domain.missing) {
    const ends = new Date((domain.missing + GRACE_DAYS * 86400) * 1000).toLocaleDateString(displayLocale());
    return <Tooltip>
      <TooltipTrigger asChild><span className="identity-pill" data-tone="warning" tabIndex={0}><TriangleAlert />{tr("Record missing")}</span></TooltipTrigger>
      <TooltipContent>{tr("Verification ends")} {ends} {tr("unless the TXT record returns")}</TooltipContent>
    </Tooltip>;
  }
  return <span className="identity-pill" data-tone="success"><CircleCheck />{tr("Verified")}</span>;
}

function AddDomain({ open, onClose, add }: { open: boolean; onClose: () => void; add: (domain: string) => Promise<void> }) {
  const tr = useTranslate();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (open) { setValue(""); setError(""); } }, [open]);
  const domain = domainName(value);
  const valid = shape.test(domain);
  return <Dialog open={open} onOpenChange={next => { if (!next && !busy) onClose(); }}>
    <DialogContent className="identity-dialog max-w-[28rem]" dismissible={!busy}>
      <form className="grid gap-4" onSubmit={async e => {
        e.preventDefault();
        if (!valid) return setError(tr("Enter a domain such as example.com."));
        setBusy(true);
        setError("");
        try { await add(domain); }
        catch (e) { setError(e instanceof Error ? e.message : tr("Couldn’t add the domain.")); }
        finally { setBusy(false); }
      }}>
        <div className="grid gap-1.5 pr-6">
          <DialogTitle>{tr("Add domain")}</DialogTitle>
          <DialogDescription>{tr("Once the domain is verified with DNS, anyone who signs in with a verified email on it joins this organization")}</DialogDescription>
        </div>
        <label className="grid gap-2">
          <span>{tr("Domain")}</span>
          <Input autoFocus value={value} placeholder="example.com" spellCheck={false} autoCapitalize="off"
            onChange={e => setValue(e.target.value)} aria-invalid={!!error || undefined} />
        </label>
        {error ? <p role="alert" className="text-destructive">{error}</p> : valid &&
          <p className="text-muted-foreground">{tr("Next you add a TXT record at your DNS provider to prove you own")} {domain}{tr(", and nobody can join with it until then")}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onClose}>{tr("Cancel")}</Button>
          <Button type="submit" size="sm" className="session-primary" disabled={busy || !value.trim()}>{busy ? tr("Adding…") : tr("Continue")}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

function DnsRecord({ domain, locked, onClose, verify }: {
  domain?: Domain; locked: boolean; onClose: () => void; verify: (domain: string) => Promise<void>;
}) {
  const tr = useTranslate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const name = domain?.domain;
  useEffect(() => { setError(""); setBusy(false); }, [name]);
  return <Dialog open={!!domain} onOpenChange={next => { if (!next && !busy) onClose(); }}>
    <DialogContent className="identity-dialog max-w-[32rem]" dismissible={!busy}>
      {domain && <>
        <div className="grid gap-1.5 pr-6">
          <DialogTitle>{domain.domain}</DialogTitle>
          <DialogDescription>{tr("Add this TXT record at your DNS provider and keep it there, since Carbon checks it daily after verifying and removes verification after")} {GRACE_DAYS} {tr("days without it")}</DialogDescription>
        </div>
        <div className="grid gap-2">
          <span className="text-muted-foreground">{tr("DNS record")}</span>
          <div className="identity-record">
            <Field label={tr("Host")} value={domain.host} />
            <Field label={tr("Type")} value={domain.type} />
            <Field label={tr("Value")} value={domain.value} />
          </div>
        </div>
        <div className="grid gap-2">
          <span className="text-muted-foreground">{tr("Single sign-on")}</span>
          <div className="identity-box">
            {tr("Not connected")}
            <span className="identity-sub">{domain.verified ? tr("Single sign-on isn’t available yet") : tr("Verify this domain with DNS to set up single sign-on")}</span>
          </div>
        </div>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          {domain.verified || locked ? <Button size="sm" className="session-primary" onClick={onClose}>{tr("Done")}</Button> : <>
            <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>{tr("Cancel")}</Button>
            <Button size="sm" className="session-primary" disabled={busy} onClick={async () => {
              setBusy(true);
              setError("");
              try { await verify(domain.domain); }
              catch (e) { setError(e instanceof Error ? e.message : tr("Couldn’t verify the domain.")); }
              finally { setBusy(false); }
            }}>{busy ? tr("Checking…") : tr("Verify")}</Button>
          </>}
        </div>
      </>}
    </DialogContent>
  </Dialog>;
}

function Field({ label, value }: { label: string; value: string }) {
  const tr = useTranslate();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <div className="identity-field">
    <span className="text-muted-foreground">{label}</span>
    <div className="identity-value">
      <code className="select-all truncate">{value}</code>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button size="icon-xs" variant="ghost" aria-label={tr("Copy {{0}}", label.toLowerCase())} onClick={() => {
            void navigator.clipboard.writeText(value).then(() => {
              setCopied(true);
              clearTimeout(timer.current);
              timer.current = setTimeout(() => setCopied(false), 1600);
            }).catch(() => {});
          }}>{copied ? <Check /> : <Copy />}</Button>
        </TooltipTrigger>
        <TooltipContent>{copied ? tr("Copied") : tr("Copy {{0}}", label.toLowerCase())}</TooltipContent>
      </Tooltip>
    </div>
  </div>;
}

/// The live region stays mounted and empty between toasts: one that arrives already holding its text often goes unread.
function Toast({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  const tr = useTranslate();
  const dismiss = useEffectEvent(onDismiss);
  useEffect(() => {
    if (!text) return;
    const timer = setTimeout(dismiss, 6000);
    return () => clearTimeout(timer);
  }, [text]);
  return <div role="status">
    {text && <div className="identity-toast">
      <CircleCheck className="identity-toast-icon" />
      <span className="min-w-0 flex-1 truncate">{text}</span>
      <button type="button" aria-label={tr("Dismiss")} onClick={onDismiss}><X className="size-3.5" /></button>
    </div>}
  </div>;
}
