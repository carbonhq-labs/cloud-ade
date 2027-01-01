import { useTranslate } from "@/lib/i18n";
import { ChevronDown, ChevronLeft, Copy, Ellipsis, Eye, EyeOff, SquareArrowOutUpRight } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { CodeRing, groupedCode, useCodes } from "@/components/browser/vault/CodeRing";
import SiteIcon from "@/components/browser/vault/SiteIcon";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { AgentAccess, SavedLogin } from "@/lib/passwords";
import { addressParts, loginName, onDay, revealPassword, vaultAction } from "@/lib/vault";

const ACCESS: Record<AgentAccess, string> = { ask: "Ask each time", always: "Always allow", never: "Never" };
/// A shown password goes back to dots by itself.
const SHOWN_FOR = 30_000;

export default function LoginDetail({ login, run, onBack, onOpen, onFill, onEdit, onChanged, onRemove }: {
  login: SavedLogin;
  /// Runs one thing and shows what went wrong.
  run: (work: Promise<unknown>) => Promise<boolean>;
  onBack: () => void;
  /// Opens the site; absent where there is no browser to open it in.
  onOpen?: () => void;
  /// Fills the page on screen; absent where it has no form for this login.
  onFill?: () => void;
  onEdit: () => void;
  onChanged: () => void;
  onRemove: () => void;
}) {
  const tr = useTranslate();
  const [shown, setShown] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const codes = useCodes(login.hasCode, login.edited);
  const code = codes?.by.get(login.id);
  const address = addressParts(login);

  useEffect(() => {
    if (shown === null) return;
    const hide = setTimeout(() => setShown(null), SHOWN_FOR);
    return () => clearTimeout(hide);
  }, [shown]);
  useEffect(() => {
    if (!copied) return;
    const clear = setTimeout(() => setCopied(null), 1500);
    return () => clearTimeout(clear);
  }, [copied]);

  const copy = (what: string, work: Promise<unknown>) => void run(work).then((ok) => ok && setCopied(what));

  return (
    <>
      <div className="flex h-11 shrink-0 items-center gap-1 px-2">
        <Button type="button" variant="ghost" size="icon-sm" aria-label={tr("Back to the list")} className="@min-[30rem]:hidden" onClick={onBack}>
          <ChevronLeft />
        </Button>
        <span className="flex-1" />
        {onOpen && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={tr("Open website")} onClick={onOpen}><SquareArrowOutUpRight /></Button>
            </TooltipTrigger>
            <TooltipContent side="top" className="z-[80]">{tr("Open website")}</TooltipContent>
          </Tooltip>
        )}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={tr("More for this login")}><Ellipsis /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="z-[70] w-max">
            <DropdownMenuItem onSelect={onEdit}>{tr("Edit")}</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(true)}>{tr("Delete")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 pb-4">
        <div className="flex flex-col items-center gap-1 text-center">
          <SiteIcon login={login} className="mb-2 size-12 rounded-xl text-lg" />
          <h3 className="max-w-full truncate text-base font-medium">{loginName(login)}</h3>
          <p className="max-w-full truncate text-ui text-muted-foreground">{address.before}{address.site}</p>
          {onFill && <Button type="button" size="sm" className="mt-2" onClick={onFill}>{tr("Fill on this page")}</Button>}
        </div>
        {removing && (
          <div role="alertdialog" aria-label={tr("Delete this login?")} className="flex items-center gap-2 rounded-xl bg-foreground/6 py-2 pr-2 pl-3 text-ui">
            <span className="flex-1">{tr("Delete this login?")}</span>
            <Button type="button" variant="ghost" size="sm" autoFocus onClick={() => setRemoving(false)}>{tr("Cancel")}</Button>
            <Button type="button" variant="destructive" size="sm" onClick={onRemove}>{tr("Delete")}</Button>
          </div>
        )}

        <Section title={tr("Credentials")}>
          {login.provider ? (
            <Row label={tr("Sign in with {{0}}", login.provider)}><span className="truncate">{login.username || tr("Account not noted")}</span></Row>
          ) : (
            <>
              <Row label={tr("Username")} action={login.username && (
                <Act label={tr("Copy username")} done={copied === "username"} onClick={() => copy("username", navigator.clipboard.writeText(login.username))}><Copy /></Act>
              )}>
                <span className="truncate">{login.username || tr("None")}</span>
              </Row>
              <Row label={tr("Password")} action={<>
                <Act label={shown === null ? tr("Show password") : tr("Hide password")} onClick={() => {
                  if (shown !== null) setShown(null);
                  else void run(revealPassword(login.id).then(setShown));
                }}>{shown === null ? <Eye /> : <EyeOff />}</Act>
                <Act label={tr("Copy password")} done={copied === "password"} onClick={() => copy("password", vaultAction({ kind: "copyPassword", id: login.id }))}><Copy /></Act>
              </>}>
                {shown === null
                  ? <span aria-label={tr("Hidden")} className="tracking-[0.3em]">••••••••••</span>
                  : <span className="font-mono break-all select-text">{shown}</span>}
              </Row>
            </>
          )}
          {login.hasCode && (
            <Row label={tr("Two-factor code")} action={code && codes && <>
              <CodeRing code={code} at={codes.at} />
              <Act label={tr("Copy code")} done={copied === "code"} onClick={() => copy("code", vaultAction({ kind: "copyCode", id: login.id }))}><Copy /></Act>
            </>}>
              <span className="tabular-nums">{code ? groupedCode(code.code) : "…"}</span>
            </Row>
          )}
        </Section>

        <Section title={tr("Website")}>
          <Row>
            <span className="min-w-0 break-all text-muted-foreground">
              {address.before}<span className="text-foreground">{address.site}</span>{address.after}
            </span>
          </Row>
        </Section>

        {(!login.provider || login.hasCode) && (
          <Section title={tr("Agent access")} note={login.agentUsed ? tr("Last used by an agent {{0}}", onDay(login.agentUsed)) : tr("Never used by an agent")}>
            <Row label={login.provider ? tr("Agents using this code") : tr("Agents signing in with this")} action={
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="sm">{tr("Change")}<ChevronDown /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="z-[70] w-max">
                  <DropdownMenuRadioGroup value={login.agents} onValueChange={(agents) =>
                    void run(vaultAction({ kind: "agents", id: login.id, agents: agents as AgentAccess })).then(onChanged)}>
                    {Object.entries(ACCESS).map(([value, label]) => <DropdownMenuRadioItem key={value} value={value}>{label}</DropdownMenuRadioItem>)}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            }>{ACCESS[login.agents]}</Row>
          </Section>
        )}

        <p className="px-1 text-xs/5 text-muted-foreground">
          {login.edited > login.created && <>{tr("Last edited")} {onDay(login.edited)}<br /></>}
          {tr("Saved")} {onDay(login.created)}
        </p>
      </div>
    </>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h4 className="mb-1.5 px-1 text-ui text-muted-foreground">{title}</h4>
      <div className="divide-y divide-foreground/8 overflow-hidden rounded-xl bg-foreground/6">{children}</div>
      {note && <p className="mt-1.5 px-1 text-xs text-muted-foreground">{note}</p>}
    </section>
  );
}

function Row({ label, action, children }: { label?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-10 items-center gap-1 py-2 pr-2 pl-3 text-ui">
      <div className="min-w-0 flex-1">
        {label && <div className="text-xs text-muted-foreground">{label}</div>}
        <div className="flex min-w-0">{children}</div>
      </div>
      {action}
    </div>
  );
}

function Act({ label, done, onClick, children }: { label: string; done?: boolean; onClick: () => void; children: ReactNode }) {
  const tr = useTranslate();
  return (
    <>
      {done && <span role="status" className="text-xs text-muted-foreground">{tr("Copied")}</span>}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button type="button" variant="ghost" size="icon-xs" aria-label={label} onClick={onClick}>{children}</Button>
        </TooltipTrigger>
        <TooltipContent side="top" className="z-[80]">{label}</TooltipContent>
      </Tooltip>
    </>
  );
}
