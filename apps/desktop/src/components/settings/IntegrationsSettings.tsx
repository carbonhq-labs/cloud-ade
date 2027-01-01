import { translate, useTranslate } from "@/lib/i18n";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ChevronLeft, ChevronRight, CircleCheck, Search } from "lucide-react";

import Avatar from "@/components/Avatar";
import { DotsOutline18, ExternalLinkOutline18, MsgSmileGlyph18 } from "@/components/icons/nucleo";
import { useGithub } from "@/components/settings/AccountsSettings";
import BoardRow from "@/components/settings/BoardSettings";
import CommandChip from "@/components/settings/CommandChip";
import { CancelOrConfirm } from "@/components/settings/InRowConfirm";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import Spinner from "@/components/ui/spinner";
import type { useIntegrations } from "@/hooks/useIntegrations";
import { useMcpLogin } from "@/hooks/useMcpLogin";
import { useMcpServers } from "@/hooks/useMcpServers";
import { useBoardEnabled } from "@/lib/board/enabled";
import { appFor, CALLBACK_URL, CATEGORIES, findServer, INTEGRATIONS, matchIntegrations, serverFor, serviceOf, withKey, type Service } from "@/lib/integrationCatalog";
import { invoke, listen, LOCAL } from "@/lib/transport";
import { cn } from "@/lib/utils";
import { openCloudSettings, useCloudAccount } from "@/lib/workspaceCloud";
import type { Project } from "@/types/events";

type Integrations = ReturnType<typeof useIntegrations>;

const LINEAR_KEYS_URL = "https://linear.app/settings/account/security";

/// The brands' own marks in their own colours, as `<id>.svg`, with `<id>-dark.svg`
/// where a mark is too dark to read on a dark tile.
const LOGOS = import.meta.glob<string>("@/assets/integrations/*.svg", { eager: true, query: "?url", import: "default" });
const logoOf = (name: string) => LOGOS[`/src/assets/integrations/${name}.svg`];

function IntegrationIcon({ id, large = false }: { id: string; large?: boolean }) {
  const glyph = large ? "size-6" : "size-[18px]";
  const dark = logoOf(`${id}-dark`);
  return (
    <span aria-hidden className={cn(
      "grid shrink-0 place-items-center border border-hairline-strong bg-muted/60 text-foreground",
      large ? "size-10 rounded-xl" : "size-8 rounded-lg",
    )}>
      {id === "board" ? <MsgSmileGlyph18 className={glyph} /> : <>
        <img src={logoOf(id)} alt="" draggable={false} className={cn("object-contain", glyph, dark && "dark:hidden")} />
        {dark && <img src={dark} alt="" draggable={false} className={cn("hidden object-contain dark:block", glyph)} />}
      </>}
    </span>
  );
}

type Tone = "on" | "off" | "warn";

/// What an integration is doing, in one or two words. Only `on` takes a colour.
function StatusChip({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={cn(
      "inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-xs whitespace-nowrap",
      tone === "on" && "border-accent-add/30 text-accent-add",
      tone === "off" && "border-hairline-strong text-muted-foreground",
      tone === "warn" && "border-accent-command/30 text-accent-command",
    )}>
      {tone === "on" && <CircleCheck aria-hidden className="size-3.5" />}
      {children}
    </span>
  );
}

/// A row in one of the detail pages' cards: mark, two lines, then whatever the
/// row offers on the right.
function Row({ icon, title, description, children, setting }: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  setting?: string;
}) {
  return (
    <div data-setting={setting} className="flex min-h-[3.25rem] items-center gap-3">
      {icon}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-ui">{title}</span>
        {description && <span className="text-ui text-pretty break-words text-muted-foreground">{description}</span>}
      </div>
      {children}
    </div>
  );
}

function Block({ title, description, setting, children }: {
  title?: string;
  description?: string;
  setting?: string;
  children: ReactNode;
}) {
  return (
    <section className="settings-section" data-setting={setting ?? title}>
      {title && <header className="flex flex-col gap-1">
        <h2>{title}</h2>
        {description && <p className="text-ui text-muted-foreground">{description}</p>}
      </header>}
      <div className="settings-card settings-rows">{children}</div>
    </section>
  );
}

const TARGET = { file: "carbon", project: null } as const;

/// The catalog's services as servers in Carbon's own MCP config, shared by the
/// list's statuses and each page's controls. Mounted only while Integrations is
/// on screen, which is the gate the hook already relies on.
function useMcpTools() {
  const servers = useMcpServers();
  const login = useMcpLogin();
  const group = servers.sources?.find(s => s.file === "carbon" && !s.project);
  const state = (service: Service) => {
    const { server, foreign } = findServer(group, service);
    const name = server?.name ?? service.id;
    const key = (group?.id ?? "carbon:") + "\n" + name;
    const projects = (servers.sources ?? []).filter(s => s.file === "carbon" && s.project).filter(s => {
      const found = findServer(s, service);
      return found.server?.enabled && !found.foreign;
    }).map(s => s.project!.split(/[\\/]/).at(-1)!);
    return {
      /// Projects that have it to themselves.
      projects,
      server,
      name,
      key,
      foreign,
      status: server && servers.status?.statuses.find(s => s.owner === group?.owner && !s.project && s.name === name)?.status,
      login: login.states[key],
    };
  };
  return { ...servers, signIn: login.signIn, cancel: login.cancel, state };
}

type Status = { tone: Tone; label: string };

/// Null where nothing is set up, which is most of the catalog and needs no chip.
function toolStatus(service: Service, tool: ReturnType<ReturnType<typeof useMcpTools>["state"]>): Status | null {
  if (!tool.server) {
    const [first, ...more] = tool.projects;
    return first ? { tone: "off", label: more.length ? translate("In {{0}} projects", more.length + 1) : translate("In {{0}}", first) } : null;
  }
  if (tool.foreign) return { tone: "warn", label: translate("Custom server") };
  if (!tool.server.enabled) return { tone: "off", label: translate("Turned off") };
  if (tool.login?.pending) return { tone: "warn", label: translate("Waiting for sign-in") };
  switch (tool.status) {
    case "connected": return { tone: "on", label: translate("Connected") };
    case "failed": return { tone: "warn", label: translate("Check connection") };
    case "needs_auth": return { tone: "warn", label: service.connect.how === "key" ? translate("Check the key")
      : service.connect.how === "variable" ? translate("Check the token") : service.connect.how === "open" ? translate("Signed out") : translate("Sign in required") };
    case "disabled": return { tone: "off", label: translate("Turned off") };
    default: return { tone: "on", label: translate("Configured") };
  }
}

type BoardStatus = { on: boolean };

function useBoardOn() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => invoke<BoardStatus>("board_status", {}, LOCAL)
      .then(s => live && setOn(!!s?.on), () => live && setOn(false));
    void read();
    const off = listen("board_changed", ({ server }) => { if (server === LOCAL) void read(); });
    return () => { live = false; void off.then(f => f()); };
  }, []);
  return on;
}

/// Settings → Integrations: what the reader set up, then the rest by category, each
/// row opening its page.
export function IntegrationsList({ integrations, query, onQuery, opened, reveal, onOpen }: {
  integrations: Integrations;
  /// Held by the page, so coming back from an integration finds the list as it was.
  query: string;
  onQuery: (query: string) => void;
  /// The integration the reader is coming back from.
  opened: string | null;
  /// A row Settings search is heading for, which a leftover filter would hide.
  reveal?: string;
  onOpen: (id: string) => void;
}) {
  const tr = useTranslate();
  const mcp = useMcpTools();
  const boardRunning = useBoardOn();
  const boardEnabled = useBoardEnabled();
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { if (reveal) onQuery(""); }, [reveal, onQuery]);

  const rows = matchIntegrations(INTEGRATIONS, query).filter(item => boardEnabled || item.id !== "board").map(item => {
    const service = serviceOf(item.id);
    if (service) {
      const state = mcp.state(service);
      const status = toolStatus(service, state);
      return { ...item, status, connected: !!state.projects.length || !!status && status.tone !== "off" && !state.foreign };
    }
    const connected = item.id === "board" ? !!boardRunning : !!integrations.integrations?.[item.id as "github" | "linear"];
    const status: Status | null = connected ? { tone: "on", label: item.id === "board" ? tr("On") : tr("Connected") } : null;
    return { ...item, status, connected };
  });
  const sections = [
    { title: tr("Your integrations"), rows: rows.filter(r => r.connected) },
    ...CATEGORIES.map(title => ({ title, rows: rows.filter(r => !r.connected && r.category === title) })),
  ].filter(s => s.rows.length);
  // Drawn once both reads land, or a connected row jumps between sections.
  const ready = (mcp.sources !== null || !!mcp.error) && boardRunning !== null;
  useEffect(() => {
    if (!ready || !opened || reveal) return;
    const row = list.current?.querySelector<HTMLElement>(`[data-integration="${opened}"]`);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "center" });
    // Once per visit: a later change of these is not a return to the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  return (
    <>
      <label className="integration-search">
        <Search aria-hidden className="size-3.5" />
        <input aria-label={tr("Search integrations")} placeholder={tr("Search integrations")} value={query} spellCheck={false}
          onChange={e => onQuery(e.target.value)} />
      </label>
      {!ready && <p role="status" className="flex items-center gap-2 px-[var(--settings-inset)] text-ui text-muted-foreground">
        <Spinner className="size-4" />{tr("Loading integrations…")}
      </p>}
      {ready && mcp.error && <p role="alert" className="px-[var(--settings-inset)] text-ui text-destructive">{mcp.error}</p>}
      {ready && !sections.length && (
        <p role="status" className="px-[var(--settings-inset)] text-ui text-muted-foreground">
          {tr("No integration matches. You can add any MCP server under MCP & plugins.")}
        </p>
      )}
      {ready && <div ref={list} className="contents">{sections.map(section => (
        <section key={section.title} className="settings-section" aria-label={section.title}>
          <h2>{section.title}</h2>
          <div className="settings-card integration-list">
            {section.rows.map(({ id, label, description, status }) => (
              <button key={id} type="button" data-setting={label} data-integration={id} className="integration-row" onClick={() => onOpen(id)}>
                <IntegrationIcon id={id} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate text-ui text-foreground">{label}</span>
                  <span className="truncate text-ui text-muted-foreground">{description}</span>
                </span>
                {status && <StatusChip tone={status.tone}>{status.label}</StatusChip>}
                <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </button>
            ))}
          </div>
        </section>
      ))}</div>}
    </>
  );
}

/// Takes the page heading's place while an integration is open: the way back,
/// then the integration's mark, name and line.
export function IntegrationHeading({ id, onBack }: { id: string; onBack: () => void }) {
  const tr = useTranslate();
  const { label, description } = INTEGRATIONS.find(i => i.id === id)!;
  return (
    <>
      <button type="button" className="integration-back" onClick={onBack}>
        <ChevronLeft aria-hidden className="size-4" />
        {tr("Integrations")}
      </button>
      <div className="flex items-center gap-3.5">
        <IntegrationIcon id={id} large />
        <div className="min-w-0">
          <h1 tabIndex={-1}>{label}</h1>
          <p className="text-ui text-muted-foreground">{description}</p>
        </div>
      </div>
    </>
  );
}

/// One integration's page, below the heading `IntegrationHeading` draws.
export function IntegrationPage({ id, integrations, projects, onManageMcp, onOpenBoardChannel }: {
  id: string;
  integrations: Integrations;
  projects: Project[];
  onManageMcp: () => void;
  onOpenBoardChannel?: (path: string) => void;
}) {
  const service = serviceOf(id);
  if (service) return <ServicePage service={service} onManageMcp={onManageMcp} />;
  switch (id) {
    case "github": return <GithubPage projects={projects} />;
    case "linear": return <LinearPage {...integrations} />;
    default: return <BoardRow onOpenChannel={onOpenBoardChannel} />;
  }
}

/// `host/owner/name` → `owner/name`, for GitHub remotes alone.
function githubSlug(remote: string | null) {
  const [host, owner, name] = remote?.split("/") ?? [];
  return host?.toLowerCase() === "github.com" && owner && name ? `${owner}/${name}` : null;
}

const avatarOf = (owner: string) => `https://github.com/${owner}.png?size=64`;

function OpenOnGithub({ path, label }: { path: string; label: string }) {
  const tr = useTranslate();
  return (
    <Button variant="ghost" size="icon-sm" aria-label={tr("Open {{0}} on GitHub", label)}
      onClick={() => void openUrl(`https://github.com/${path}`)}>
      <ExternalLinkOutline18 className="size-3.5" />
    </Button>
  );
}

function GithubPage({ projects }: { projects: Project[] }) {
  const tr = useTranslate();
  const github = useGithub(LOCAL);
  const { overview, plan } = useCloudAccount();
  const [query, setQuery] = useState("");

  // Repositories come from attached projects rather than `gh repo list`, which
  // for anybody in an organisation is hundreds they have never opened.
  const repos = useMemo(() => {
    const found = new Map<string, { slug: string; projects: string[] }>();
    for (const project of projects) {
      const slug = githubSlug(project.remote);
      if (!slug) continue;
      const key = slug.toLowerCase();
      const repo = found.get(key) ?? { slug, projects: [] };
      repo.projects.push(project.name);
      found.set(key, repo);
    }
    return [...found.values()].sort((a, b) => a.slug.localeCompare(b.slug));
  }, [projects]);
  const owners = useMemo(() => {
    const count = new Map<string, number>();
    for (const { slug } of repos) {
      const owner = slug.split("/")[0];
      count.set(owner, (count.get(owner) ?? 0) + 1);
    }
    return [...count].sort(([a], [b]) => a.localeCompare(b));
  }, [repos]);
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = repos.filter(r => terms.every(t => `${r.slug} ${r.projects.join(" ")}`.toLowerCase().includes(t)));

  const account = github.account;
  const login = account && account.state === "logged_in" ? account.detail : null;
  const cloudGithub = overview?.connections.includes("github");

  return (
    <>
      <Block setting="Your account">
        <Row title={tr("Your account")} setting="Account" description={
          account === null ? tr("Checking the GitHub CLI…")
            : account === false ? tr("Install the GitHub CLI to see pull requests, checks, and issues.")
              : login ? tr("Signed in as {{0}}. Carbon reads pull requests, checks, and issues as you.", login)
                : account.state === "unknown" ? tr("Couldn’t check your GitHub sign-in.")
                : tr("Sign in with the GitHub CLI so Carbon can read pull requests, checks, and issues.")
        }>
          {account === null ? <Spinner className="size-4 text-muted-foreground" />
            : account === false ? <CommandChip command="brew install gh" className="w-auto" />
              : login ? <>
                <StatusChip tone="on">{tr("Connected")}</StatusChip>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label={tr("GitHub account options")} disabled={github.busy}>
                      <DotsOutline18 className="size-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-40">
                    <DropdownMenuItem onSelect={() => void github.signIn()}>{tr("Reauthorize")}</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void github.refresh()}>{tr("Check again")}</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void openUrl(`https://github.com/${login}`)}>{tr("Open profile")}</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </> : <>
                <Button variant="ghost" size="sm" disabled={github.busy} onClick={() => void github.refresh()}>{tr("Check again")}</Button>
                <Button variant="outline" size="sm" disabled={github.busy} onClick={() => void github.signIn()}>{tr("Sign in")}</Button>
              </>}
        </Row>
        {github.error && <p role="alert" className="text-ui text-destructive">{github.error}</p>}
      </Block>

      {plan && (
        <Block title="Carbon Cloud" description={tr("The GitHub connection Cloud machines check out and review with.")}>
          <Row setting="Carbon Cloud" icon={<IntegrationIcon id="github" />} title={tr("Cloud machines")}
            description={tr("Private checkouts and automatic reviews")}>
            {cloudGithub && <StatusChip tone="on">{tr("Active")}</StatusChip>}
            <Button variant="outline" size="sm" onClick={() => openCloudSettings.emit("models")}>
              {cloudGithub ? tr("Manage") : tr("Connect")}
            </Button>
          </Row>
        </Block>
      )}

      {owners.length > 0 && (
        <Block title={tr("Organizations")} description={tr("The accounts that own your projects' repositories.")}>
          {owners.map(([owner, n]) => (
            <Row key={owner} icon={<Avatar src={avatarOf(owner)} name={owner} className="size-8 rounded-lg text-xs" />}
              title={owner} description={tr("{{0}} {{1}} in your projects", n, n === 1 ? "repository" : "repositories")}>
              <OpenOnGithub path={owner} label={owner} />
            </Row>
          ))}
        </Block>
      )}

      <section className="settings-section" data-setting="Repositories">
        <header className="flex flex-col gap-1">
          <h2>{tr("Repositories")}</h2>
          <p className="text-ui text-muted-foreground">{tr("The GitHub repositories behind your projects, and which projects use each.")}</p>
        </header>
        {repos.length > 3 && (
          <label className="integration-search">
            <Search aria-hidden className="size-3.5" />
            <input aria-label={tr("Search repositories")} placeholder={tr("Search repositories")} value={query} spellCheck={false}
              onChange={e => setQuery(e.target.value)} />
          </label>
        )}
        <div className="settings-card settings-rows">
          {!repos.length ? (
            <p className="text-ui text-muted-foreground">{tr("No project has a GitHub remote yet. Attach one from Projects & setup.")}</p>
          ) : !shown.length ? (
            <p className="text-ui text-muted-foreground">{tr("No repository matches.")}</p>
          ) : shown.map(({ slug, projects }) => (
            <Row key={slug} icon={<Avatar src={avatarOf(slug.split("/")[0])} name={slug} className="size-8 rounded-lg text-xs" />}
              title={slug} description={tr("Used by {{0}}", projects.join(", "))}>
              <OpenOnGithub path={slug} label={slug} />
            </Row>
          ))}
        </div>
      </section>
    </>
  );
}

function LinearPage({ integrations, busy, error, connect, disconnect }: Integrations) {
  const tr = useTranslate();
  const [confirming, setConfirming] = useState(false);
  const [key, setKey] = useState("");
  const account = integrations?.linear ?? null;

  return (
    <Block setting="Workspace">
      {account ? (
        <Row title={tr("Workspace")} setting="Account" description={confirming
          ? tr("Carbon will forget the key. Sessions keep the issues they are tagged with.")
          : tr("{{0}}, as {{1}}", account.orgName, account.userName)}>
          {confirming ? (
            <CancelOrConfirm verb="Disconnect" busy={busy} onCancel={() => setConfirming(false)}
              onConfirm={async () => { await disconnect(); setConfirming(false); }} />
          ) : <>
            <StatusChip tone="on">{tr("Connected")}</StatusChip>
            <Button variant="outline" size="sm" onClick={() => setConfirming(true)}>{tr("Disconnect")}</Button>
          </>}
        </Row>
      ) : (
        <form className="flex flex-col gap-3" onSubmit={async e => {
          e.preventDefault();
          if (await connect(key)) setKey("");
        }}>
          <Row title={tr("Workspace")} setting="Account" description={tr("Paste a personal API key. Carbon checks it with Linear before saving.")}>
            <StatusChip tone="off">{tr("Not connected")}</StatusChip>
          </Row>
          <div className="flex flex-wrap items-center gap-2">
            <Input type="password" aria-label={tr("Linear API key")} placeholder={tr("lin_api_…")} autoComplete="off" spellCheck={false}
              className="min-w-0 flex-1" value={key} onChange={e => setKey(e.target.value)} />
            <Button type="button" variant="ghost" size="sm" onClick={() => void openUrl(LINEAR_KEYS_URL)}>
              <ExternalLinkOutline18 className="size-3.5" />
              {tr("Get a key")}
            </Button>
            <Button type="submit" variant="outline" size="sm" disabled={busy || !key.trim()}>{tr("Connect")}</Button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
    </Block>
  );
}

/// What connecting asks of the reader, and what agents get for it.
function connectLine({ label, connect }: Service) {
  switch (connect.how) {
    case "browser": return `Sign in with your ${label} account. Agents can do what that account can.`;
    case "app": return `Sign in through an app you make in ${label}. Agents can do what your account can.`;
    case "key": return `Paste an API key. Carbon keeps it on this computer and sends it only to ${label}.`;
    case "variable": return `Agents read your ${label} token from an environment variable you name.`;
    case "open": return "No account needed.";
  }
}

function AppField({ label, value, onChange, type }: { label: string; value: string; onChange: (value: string) => void; type?: "password" }) {
  return (
    <label className="flex flex-col gap-1.5 text-ui">
      <span className="text-muted-foreground">{label}</span>
      <Input type={type} autoComplete="off" spellCheck={false} value={value} onChange={e => onChange(e.target.value)} />
    </label>
  );
}

function ServicePage({ service, onManageMcp }: { service: Service; onManageMcp: () => void }) {
  const tr = useTranslate();
  const mcp = useMcpTools();
  const { label, connect, note } = service;
  const [secret, setSecret] = useState(connect.how === "variable" ? connect.suggested : "");
  const [appId, setAppId] = useState("");
  const [address, setAddress] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const state = mcp.state(service);
  const { server, name, foreign } = state;
  const status = toolStatus(service, state);
  const act = useCallback(async (fn: () => Promise<void>) => {
    setPending(true);
    setMessage("");
    try { await fn(); } catch (e) { setMessage(String(e)); } finally { setPending(false); }
  }, []);
  const waiting = !!state.login?.pending;
  const disabled = !mcp.sources || pending || mcp.busy;
  const off = !!server && !server.enabled;
  const refused = !!server && !foreign && !off && (state.status === "needs_auth" || state.status === "failed");
  // A refused key is replaced in place, so the way back is never remove-then-add.
  const asksKey = connect.how === "key" && (!server || refused);
  const asksVariable = connect.how === "variable" && !server;
  // Stays through a failed sign-in, which is how a mistyped app shows up.
  const asksApp = connect.how === "app" && (!server || refused);
  const appUrl = address ?? server?.url ?? service.url;
  const validApp = connect.how === "app" && !!appId.trim() && (!connect.secret || !!secret.trim())
    && (!connect.base || appUrl.trim().startsWith(connect.base));
  const valid = connect.how === "key" ? !!secret.trim() : connect.how !== "variable" || /^[A-Za-z_][A-Za-z_0-9]*$/.test(secret);

  const submit = () => act(async () => {
    if (connect.how === "app") {
      mcp.cancel(state.key);
      await mcp.save(TARGET, server ? name : null, { ...(server ?? serverFor(service)), url: appUrl.trim() }, appFor(appId, secret));
      // Not awaited: the form has to work while the browser is open, to fix a mistyped app.
      void mcp.signIn(state.key, TARGET, name);
      return;
    }
    const next = serverFor(service, secret);
    await mcp.save(TARGET, server ? name : null, server ? withKey(server, next) : next);
    if (connect.how === "key") setSecret("");
    if (connect.how === "browser") void mcp.signIn(state.key, TARGET, name);
  });

  return (
    <>
      <Block setting="Connection">
        <Row title={tr("Connection")} setting={label} description={foreign
          ? tr("A different server named {{0}} is already in Carbon's MCP list.", name)
          : !server && state.projects.length ? tr("Set up for {{0}} only. Connect it here to use it in every project.", state.projects.join(", ")) : connectLine(service)}>
          {mcp.sources && (status
            ? <StatusChip tone={status.tone}>{status.label}</StatusChip>
            : <StatusChip tone="off">{tr("Not connected")}</StatusChip>)}
          {foreign || off ? (
            <Button variant="outline" size="sm" onClick={onManageMcp}>{tr("Manage server")}</Button>
          ) : server ? <>
            {waiting ? (
              <Button variant="outline" size="sm" onClick={() => mcp.cancel(state.key)}>{tr("Cancel")}</Button>
            ) : (connect.how === "browser" || connect.how === "app") && state.status !== "connected" && (state.status || !mcp.checking) && (
              <Button variant="outline" size="sm" disabled={disabled} onClick={() => mcp.signIn(state.key, TARGET, name)}>{tr("Sign in")}</Button>
            )}
            {/* Removing alone clears the grant, and only where no project still uses it. Signing out would also sign Codex out of Figma. */}
            <Button variant="outline" size="sm" disabled={disabled} onClick={() => act(() => { mcp.cancel(state.key); return mcp.remove(TARGET, name); })}>{tr("Disconnect")}</Button>
          </> : connect.how !== "key" && connect.how !== "app" && (
            <Button variant="outline" size="sm" disabled={disabled || !valid} onClick={submit}>{tr("Connect")}</Button>
          )}
        </Row>
        {asksKey && connect.how === "key" && (
          <form className="flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); void submit(); }}>
            <Input type="password" aria-label={tr("{{0}} API key", label)} placeholder={server ? tr("New API key") : tr("API key")} autoComplete="off"
              spellCheck={false} className="min-w-0 flex-1" value={secret} onChange={e => setSecret(e.target.value)} />
            <Button type="button" variant="ghost" size="sm" onClick={() => void openUrl(connect.keysUrl)}>
              <ExternalLinkOutline18 className="size-3.5" />
              {tr("Get a key")}
            </Button>
            <Button type="submit" variant="outline" size="sm" disabled={disabled || !valid}>{server ? tr("Replace key") : tr("Connect")}</Button>
          </form>
        )}
        {asksApp && connect.how === "app" && (
          <form className="flex flex-col gap-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
            <div className="flex flex-col gap-1.5 text-ui">
              <span className="text-muted-foreground">{tr("Callback address")}</span>
              <CommandChip command={CALLBACK_URL} />
            </div>
            {connect.base && <AppField label={tr("Server address")} value={appUrl} onChange={setAddress} />}
            <AppField label={connect.id} value={appId} onChange={setAppId} />
            {connect.secret && <AppField label={connect.secret} value={secret} onChange={setSecret} type="password" />}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => void openUrl(connect.appsUrl)}>
                <ExternalLinkOutline18 className="size-3.5" />
                {connect.appsLabel}
              </Button>
              <Button type="submit" variant="outline" size="sm" disabled={disabled || !validApp}>{server ? tr("Replace app") : tr("Connect")}</Button>
            </div>
          </form>
        )}
        {asksVariable && (
          <label className="flex flex-col gap-1.5 text-ui">
            <span className="text-muted-foreground">{tr("Token variable")}</span>
            <Input aria-label={tr("{{0}} token variable name", label)} autoComplete="off" spellCheck={false} value={secret}
              onChange={e => setSecret(e.target.value)} />
          </label>
        )}
        {(state.login?.error || message || mcp.error) && (
          <p role="alert" className="text-ui text-destructive">{state.login?.error || message || mcp.error}</p>
        )}
      </Block>
      {note && <p className="px-[var(--settings-inset)] text-ui text-pretty text-muted-foreground">{note}</p>}
      <div className="flex flex-wrap items-center gap-2 px-[var(--settings-inset)]">
        <span className="mr-auto text-ui text-muted-foreground">{label} {tr("reaches local agents as an MCP server. New sessions pick it up.")}</span>
        <Button size="sm" variant="ghost" onClick={mcp.refresh}>{tr("Check again")}</Button>
        <Button size="sm" variant="outline" onClick={onManageMcp}>{tr("Manage MCP")}</Button>
      </div>
    </>
  );
}
