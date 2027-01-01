import { useTranslate } from "@/lib/i18n";
import { ArrowUpDown, Check, ChevronDown, KeyRound, LockKeyhole, Plus, Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { CodeRing, groupedCode, useCodes } from "@/components/browser/vault/CodeRing";
import LoginDetail from "@/components/browser/vault/LoginDetail";
import LoginEditor from "@/components/browser/vault/LoginEditor";
import SiteIcon from "@/components/browser/vault/SiteIcon";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import Spinner from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { siteName, type SavedLogin, type Signin } from "@/lib/passwords";
import { cn } from "@/lib/utils";
import { arrange, loginAccount, loginName, onVaultLocked, readVault, unlockVault, vaultAction, type Kind, type Order, type Vault } from "@/lib/vault";

const KINDS: Record<Kind, string> = { all: "All logins", passwords: "Passwords", providers: "Sign in with", never: "Never saved" };
const ORDERS: Record<Order, string> = { recent: "Last used", name: "Name" };

/// How often an open panel says whether the reader is still at it.
const CHECK_EVERY = 20_000;

export type VaultPage = { url: string; title: string; origin: string | null; signin?: Signin };

/// The saved logins: locked until macOS has checked who is asking, then a list
/// beside the login picked from it. Fills whatever box it is given.
export default function VaultPanel({ page, onFill, onOpen, className }: {
  /// What the browser has on screen, for suggestions and filling.
  page?: VaultPage;
  onFill?: (login: SavedLogin) => Promise<unknown>;
  onOpen?: (url: string) => void;
  className?: string;
}) {
  const [vault, setVault] = useState<Vault | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const used = useRef(false);

  /// A reply to a question asked before the vault locked says nothing of now.
  const asked = useRef(0);
  const load = useCallback((active: boolean) => {
    const at = ++asked.current;
    return readVault(active)
      .then((read) => { if (at === asked.current) setVault(read); })
      .catch((error: unknown) => setProblem(String(error)));
  }, []);
  useEffect(() => onVaultLocked(() => {
    asked.current += 1;
    setVault({ open: false, logins: [], never: [] });
  }), []);
  useEffect(() => {
    void load(true);
    const check = setInterval(() => {
      void load(used.current);
      used.current = false;
    }, CHECK_EVERY);
    return () => clearInterval(check);
  }, [load]);

  /// Runs one thing, says what went wrong, and answers whether it worked.
  const run = async (work: Promise<unknown>) => {
    setProblem(null);
    try {
      await work;
      return true;
    } catch (error) {
      setProblem(String(error));
      // It may have failed because the vault locked itself.
      void load(false);
      return false;
    }
  };
  const fill = onFill && ((login: SavedLogin) => void run(onFill(login)));

  return (
    <div
      className={cn("ph-no-capture @container relative flex min-h-0 flex-col text-foreground", className)}
      onPointerDown={() => { used.current = true; }}
      onKeyDown={() => { used.current = true; }}
    >
      {problem && vault?.open && (
        <p role="alert" className="absolute inset-x-3 bottom-3 z-10 rounded-lg bg-popover px-3 py-2 text-ui text-destructive shadow-md ring-1 ring-foreground/10">{problem}</p>
      )}
      {!vault ? (
        <div className="grid flex-1 place-items-center text-ui text-destructive">{problem ?? <Spinner className="size-4 text-muted-foreground" />}</div>
      ) : vault.open ? (
        <Unlocked vault={vault} page={page} run={run} reload={() => load(true)} onFill={fill} onOpen={onOpen} />
      ) : (
        <Locked problem={problem} logins={page?.signin?.logins ?? []} onFill={fill}
          onUnlock={() => run(unlockVault()).then((ok) => { if (ok) void load(true); })} />
      )}
    </div>
  );
}

function Locked({ problem, logins, onFill, onUnlock }: {
  problem: string | null;
  /// Logins for the form on screen: using one takes no unlocking.
  logins: SavedLogin[];
  onFill?: (login: SavedLogin) => void;
  onUnlock: () => Promise<unknown>;
}) {
  const tr = useTranslate();
  const [asking, setAsking] = useState(false);
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
      <span aria-hidden className="grid size-24 place-items-center rounded-3xl border-[7px] border-foreground/12 text-foreground/25">
        <KeyRound className="size-10" strokeWidth={2.5} />
      </span>
      <Button type="button" autoFocus disabled={asking} className="mt-2 min-w-44" onClick={() => {
        setAsking(true);
        void onUnlock().finally(() => setAsking(false));
      }}>{asking ? tr("Waiting for macOS…") : problem ? tr("Try again") : tr("Unlock")}</Button>
      <p role={problem ? "alert" : undefined} className="text-ui text-muted-foreground">{problem ?? tr("Uses Touch ID or your Mac’s password")}</p>
      {onFill && logins.length > 0 && (
        <div role="group" aria-label={tr("For this page")} className="mt-2 flex max-w-full flex-wrap items-center justify-center gap-1.5">
          <span className="text-ui text-muted-foreground">{tr("Fill on this page:")}</span>
          {logins.filter((login) => !login.provider).map((login) => (
            <Button key={login.id} type="button" variant="outline" size="sm" className="max-w-56" onClick={() => onFill(login)}>
              <span className="truncate">{loginAccount(login)}</span>
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

function Unlocked({ vault, page, run, reload, onFill, onOpen }: {
  vault: Vault;
  page?: VaultPage;
  run: (work: Promise<unknown>) => Promise<boolean>;
  reload: () => Promise<unknown>;
  onFill?: (login: SavedLogin) => void;
  onOpen?: (url: string) => void;
}) {
  const tr = useTranslate();
  const [find, setFind] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const [order, setOrder] = useState<Order>("recent");
  const [codesOnly, setCodesOnly] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  /// "new", or the id being edited.
  const [editing, setEditing] = useState<string | null>(null);
  const [marked, setMarked] = useState<ReadonlySet<string> | null>(null);
  const [removing, setRemoving] = useState(false);
  const codes = useCodes(codesOnly, vault);

  const never = kind === "never";
  const site = page?.origin ?? undefined;
  const groups = never ? [] : arrange(vault.logins, { find, kind, order, site, codes: codesOnly });
  const listed = groups.flatMap((group) => group.logins);
  const chosen = vault.logins.find((login) => login.id === picked);
  // Wide, the first login stands in until one is picked. Narrow has one pane,
  // so there it is the list until then.
  // The one being edited, whatever the list is narrowed to meanwhile: Save
  // writes to it.
  const edited = editing && vault.logins.find((login) => login.id === editing);
  const editorOpen = editing === "new" || !!edited;
  const login = edited || chosen || listed[0];
  const detailOpen = editorOpen || !!chosen;

  const remove = (ids: string[]) => void run(vaultAction({ kind: "remove", ids })).then((ok) => {
    if (!ok) return;
    setPicked(null);
    setMarked(null);
    setRemoving(false);
    void reload();
  });
  const press = (id: string) => {
    if (!marked) {
      setEditing(null);
      return setPicked(id);
    }
    const next = new Set(marked);
    if (!next.delete(id)) next.add(id);
    setRemoving(false);
    setMarked(next);
  };
  const canFill = (id: string) => !!onFill && !!page?.signin?.logins.some((l) => l.id === id && !l.provider);

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 @min-[30rem]:grid-cols-[15rem_minmax(0,1fr)]">
      <div className={cn("flex min-h-0 min-w-0 flex-col gap-1.5 p-2 @max-[30rem]:col-start-1 @max-[30rem]:row-start-1", detailOpen && "@max-[30rem]:hidden")}>
        <div className="flex gap-1.5">
          <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg bg-foreground/6 px-2.5 text-ui focus-within:ring-1 focus-within:ring-ring/60">
            <Search aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <input type="search" autoFocus value={find} aria-label={tr("Search all logins")} placeholder={tr("Search all logins")} spellCheck={false}
              className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
              onChange={(e) => { setFind(e.target.value); setPicked(null); if (never) setKind("all"); }} />
          </label>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button type="button" variant="ghost" size="icon" className="bg-foreground/6" aria-label={tr("New login")} onClick={() => setEditing("new")}><Plus /></Button>
            </TooltipTrigger>
            <TooltipContent side="top" className="z-[80]">{tr("New login")}</TooltipContent>
          </Tooltip>
        </div>
        <div className="flex items-center">
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="sm" className="px-1.5">
                <KeyRound className="text-muted-foreground" />{KINDS[kind]}<ChevronDown className="text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="z-[70] w-max">
              <DropdownMenuRadioGroup value={kind} onValueChange={(value) => { setKind(value as Kind); setMarked(null); setPicked(null); }}>
                {Object.entries(KINDS).map(([value, label]) => <DropdownMenuRadioItem key={value} value={value}>{label}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void run(vaultAction({ kind: "lock" })).then(reload)}><LockKeyhole />{tr("Lock now")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <span className="flex-1" />
          <DropdownMenu modal={false}>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={tr("Sort")}><ArrowUpDown className="size-3.5 text-muted-foreground" /></Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent side="top" className="z-[80]">{tr("Sort")}</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end" className="z-[70] w-max">
              <DropdownMenuRadioGroup value={order} onValueChange={(value) => setOrder(value as Order)}>
                {Object.entries(ORDERS).map(([value, label]) => <DropdownMenuRadioItem key={value} value={value}>{label}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {!never && (
          <div className="flex items-center gap-0.5">
            {[false, true].map((only) => (
              <Button key={String(only)} type="button" variant="ghost" size="sm" aria-pressed={codesOnly === only}
                className={cn(codesOnly === only ? "bg-foreground/8" : "text-muted-foreground")} onClick={() => { setCodesOnly(only); setPicked(null); }}>
                {only ? tr("Codes") : tr("All items")}
              </Button>
            ))}
            <span className="flex-1" />
            {(listed.length > 0 || marked) && (
              <Button type="button" variant="ghost" size="sm" className="text-primary hover:text-primary" onClick={() => { setMarked(marked ? null : new Set()); setRemoving(false); }}>
                {marked ? tr("Done") : tr("Select")}
              </Button>
            )}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:none]">
          {never ? (
            vault.never.length ? (
              <ul>
                {vault.never.map((origin) => (
                  <li key={origin} className="flex h-9 items-center gap-1 pl-2 text-ui">
                    <span className="min-w-0 flex-1 truncate">{siteName(origin)}</span>
                    <Button type="button" variant="ghost" size="sm" onClick={() => void run(vaultAction({ kind: "allow", origin })).then(reload)}>{tr("Ask again")}</Button>
                  </li>
                ))}
              </ul>
            ) : <Empty>{tr("Sites where you chose Never are listed here.")}</Empty>
          ) : groups.length ? groups.map((group) => (
            <section key={group.title ?? ""} aria-label={group.title ?? tr("Logins")} className="mb-2">
              {group.title && <h3 className="px-2 pt-1.5 pb-1 text-xs text-muted-foreground">{group.title}</h3>}
              <ul>
                {group.logins.map((entry) => {
                  const code = codesOnly ? codes?.by.get(entry.id) : undefined;
                  const on = marked ? marked.has(entry.id) : entry.id === login?.id && editing !== "new";
                  return (
                    // Imports run to hundreds of rows: those off screen cost nothing.
                    <li key={entry.id} className="[contain-intrinsic-size:auto_44px] [content-visibility:auto]">
                      <button type="button" role={marked ? "checkbox" : undefined} aria-checked={marked ? on : undefined} aria-current={!marked && on ? "true" : undefined}
                        onClick={() => press(entry.id)} onDoubleClick={() => canFill(entry.id) && onFill?.(entry)}
                        className={cn("flex h-11 w-full cursor-default items-center gap-2.5 rounded-lg px-2 text-left outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50",
                          on && !marked && "bg-foreground/8 hover:bg-foreground/8")}>
                        {marked && (
                          <span aria-hidden className={cn("grid size-4 shrink-0 place-items-center rounded-full border border-foreground/25", on && "border-primary bg-primary text-primary-foreground")}>
                            {on && <Check className="size-3" />}
                          </span>
                        )}
                        <SiteIcon login={entry} className="size-7 text-ui" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-ui">{loginName(entry)}</span>
                          <span className={cn("block truncate text-xs text-muted-foreground", code && "tabular-nums")}>{code ? groupedCode(code.code) : loginAccount(entry)}</span>
                        </span>
                        {code && codes && <CodeRing code={code} at={codes.at} />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )) : (
            <Empty>{
              find ? tr("No matches.")
                : codesOnly ? tr("No codes yet. Edit a login and paste its two-factor setup key.")
                : vault.logins.length ? tr("Nothing here.")
                : tr("Nothing saved yet. Sign in to a site and Carbon offers to save it, or import from another browser in Settings → General.")
            }</Empty>
          )}
        </div>
        {marked && marked.size > 0 && (
          <div className="flex shrink-0 items-center gap-1 border-t border-foreground/8 pt-1.5 text-ui">
            <span className="flex-1 truncate px-2 text-muted-foreground">{marked.size} {tr("selected")}</span>
            {removing && <Button type="button" variant="ghost" size="sm" onClick={() => setRemoving(false)}>{tr("Cancel")}</Button>}
            <Button type="button" variant="destructive" size="sm" onClick={() => (removing ? remove([...marked]) : setRemoving(true))}>
              {removing ? tr("Delete {{0}}", marked.size) : tr("Delete…")}
            </Button>
          </div>
        )}
      </div>
      <div className={cn("m-1.5 flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl bg-foreground/3 ring-1 ring-foreground/6 ring-inset @max-[30rem]:col-start-1 @max-[30rem]:row-start-1", !detailOpen && "@max-[30rem]:hidden")}>
        {editorOpen ? (
          <LoginEditor
            key={editing}
            login={edited || null}
            site={page?.origin ? { url: page.url.split(/[?#]/)[0], title: page.title } : undefined}
            onCancel={() => setEditing(null)}
            onSaved={(id) => void reload().then(() => { setEditing(null); setFind(""); setPicked(id); })}
          />
        ) : login && !never ? (
          <LoginDetail
            key={login.id}
            login={login}
            run={run}
            onBack={() => setPicked(null)}
            onOpen={onOpen && (() => onOpen(login.url || login.origin))}
            onFill={canFill(login.id) ? () => onFill?.(login) : undefined}
            onEdit={() => { setPicked(login.id); setEditing(login.id); }}
            onChanged={() => void reload()}
            onRemove={() => remove([login.id])}
          />
        ) : <div className="grid flex-1 place-items-center"><KeyRound aria-hidden className="size-10 text-foreground/10" /></div>}
      </div>
    </div>
  );
}

function Empty({ children }: { children: string }) {
  return <p className="px-2 py-3 text-ui text-muted-foreground">{children}</p>;
}
