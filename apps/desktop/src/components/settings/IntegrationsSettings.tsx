import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ChevronLeft, ChevronRight, CircleCheck, Search } from "lucide-react";

import Avatar from "@/components/Avatar";
import GitHubIcon from "@/components/GitHubIcon";
import LinearIcon from "@/components/LinearIcon";
import { DotsOutline18, ExternalLinkOutline18, MsgSmileGlyph18, PenNib2Outline18, SlackGlyph32 } from "@/components/icons/nucleo";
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
import { invoke, listen, LOCAL } from "@/lib/transport";
import { cn } from "@/lib/utils";
import { openCloudSettings, useCloudAccount } from "@/lib/workspaceCloud";
import type { Project } from "@/types/events";

export type IntegrationId = "github" | "linear" | "slack" | "paper" | "board";

type Integrations = ReturnType<typeof useIntegrations>;

/// Each row's name is also its `data-setting`, which is what Settings search
/// lands on, so a rename here is a rename in `SETTINGS_TABS` too.
const CATALOG: { id: IntegrationId; label: string; description: string }[] = [
  { id: "github", label: "GitHub", description: "Pull requests, checks, and issues, through your GitHub CLI sign-in" },
  { id: "linear", label: "Linear", description: "Issues in the sidebar, the composer, and every session" },
  { id: "slack", label: "Slack", description: "Agents search and reply in Slack as you" },
  { id: "paper", label: "Paper", description: "Agents read and edit your Paper designs" },
  { id: "board", label: "Carbon Board", description: "Channels your agents post to and follow" },
];

const LINEAR_KEYS_URL = "https://linear.app/settings/account/security";

function IntegrationIcon({ id, large = false }: { id: IntegrationId; large?: boolean }) {
  const glyph = large ? "size-5" : "size-4";
  return (
    <span aria-hidden className={cn(
      "grid shrink-0 place-items-center border border-hairline-strong bg-muted/60 text-foreground",
      large ? "size-10 rounded-xl" : "size-8 rounded-lg",
    )}>
      {id === "github" && <GitHubIcon className={glyph} />}
      {id === "linear" && <LinearIcon className={glyph} />}
      {id === "slack" && <SlackGlyph32 className={glyph} />}
      {id === "paper" && <PenNib2Outline18 className={glyph} />}
      {id === "board" && <MsgSmileGlyph18 className={glyph} />}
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

/// The two MCP servers this page offers, with what each needs to connect.
const TOOLS = {
  paper: { label: "Paper", url: "https://mcp.paper.design", detail: "Sign in with your Paper account. Agents read and edit the designs it can open." },
  slack: { label: "Slack", url: "https://mcp.slack.com/mcp", detail: "Agents read your Slack MCP user token from an environment variable you name." },
} as const;
type Tool = keyof typeof TOOLS;
const TARGET = { file: "carbon", project: null } as const;

/// Paper and Slack as servers in Carbon's own MCP config, shared by the list's
/// statuses and each page's controls. Mounted only while Integrations is on
/// screen, which is the gate the hook already relies on.
function useMcpTools() {
  const servers = useMcpServers();
  const login = useMcpLogin();
  const group = servers.sources?.find(s => s.file === "carbon" && !s.project);
  const state = (name: Tool) => {
    const server = group?.servers.find(s => s.name === name);
    const key = (group?.id ?? "carbon:") + "\n" + name;
    return {
      server,
      key,
      foreign: !!server && server.url !== TOOLS[name].url,
      status: server && servers.status?.statuses.find(s => s.owner === group?.owner && !s.project && s.name === name)?.status,
      login: login.states[key],
    };
  };
  return { ...servers, signIn: login.signIn, state };
}

function toolStatus(tool: ReturnType<ReturnType<typeof useMcpTools>["state"]>): { tone: Tone; label: string } {
  if (!tool.server) return { tone: "off", label: "Not connected" };
  if (tool.foreign) return { tone: "warn", label: "Custom server" };
  if (tool.login?.pending) return { tone: "warn", label: "Waiting for sign-in" };
  switch (tool.status) {
    case "connected": return { tone: "on", label: "Connected" };
    case "failed": return { tone: "warn", label: "Check connection" };
    case "needs_auth": return { tone: "warn", label: "Sign in required" };
    case "disabled": return { tone: "off", label: "Disabled" };
    default: return { tone: "on", label: "Configured" };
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

/// Settings → Integrations: one row per integration, each opening its page.
export function IntegrationsList({ integrations, onOpen }: {
  integrations: Integrations;
  onOpen: (id: IntegrationId) => void;
}) {
  const mcp = useMcpTools();
  const board = useBoardOn();
  const status = (id: IntegrationId): { tone: Tone; label: string } | null => {
    switch (id) {
      case "github": return integrations.integrations?.github ? { tone: "on", label: "Connected" } : { tone: "off", label: "Not connected" };
      case "linear": return integrations.integrations?.linear ? { tone: "on", label: "Connected" } : { tone: "off", label: "Not connected" };
      case "slack":
      case "paper": return mcp.sources ? toolStatus(mcp.state(id)) : null;
      case "board": return board === null ? null : board ? { tone: "on", label: "On" } : { tone: "off", label: "Not running" };
    }
  };
  return (
    <div className="settings-card integration-list">
      {CATALOG.map(({ id, label, description }) => {
        const s = status(id);
        return (
          <button key={id} type="button" data-setting={label} className="integration-row" onClick={() => onOpen(id)}>
            <IntegrationIcon id={id} />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate text-ui text-foreground">{label}</span>
              <span className="truncate text-ui text-muted-foreground">{description}</span>
            </span>
            {s && <StatusChip tone={s.tone}>{s.label}</StatusChip>}
            <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </button>
        );
      })}
    </div>
  );
}

/// Takes the page heading's place while an integration is open: the way back,
/// then the integration's mark, name and line.
export function IntegrationHeading({ id, onBack }: { id: IntegrationId; onBack: () => void }) {
  const { label, description } = CATALOG.find(c => c.id === id)!;
  return (
    <>
      <button type="button" className="integration-back" onClick={onBack}>
        <ChevronLeft aria-hidden className="size-4" />
        Integrations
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
export function IntegrationPage({ id, integrations, projects, onManageMcp, onCloudCredentials, onOpenBoardChannel }: {
  id: IntegrationId;
  integrations: Integrations;
  projects: Project[];
  onManageMcp: () => void;
  /// Where Cloud's GitHub connection is managed when it lives with the cloud credentials.
  onCloudCredentials?: () => void;
  onOpenBoardChannel?: (path: string) => void;
}) {
  switch (id) {
    case "github": return <GithubPage projects={projects} onCloudCredentials={onCloudCredentials} />;
    case "linear": return <LinearPage {...integrations} />;
    case "slack":
    case "paper": return <ToolPage tool={id} onManageMcp={onManageMcp} />;
    case "board": return <BoardRow onOpenChannel={onOpenBoardChannel} />;
  }
}

/// `host/owner/name` → `owner/name`, for GitHub remotes alone.
function githubSlug(remote: string | null) {
  const [host, owner, name] = remote?.split("/") ?? [];
  return host?.toLowerCase() === "github.com" && owner && name ? `${owner}/${name}` : null;
}

const avatarOf = (owner: string) => `https://github.com/${owner}.png?size=64`;

function OpenOnGithub({ path, label }: { path: string; label: string }) {
  return (
    <Button variant="ghost" size="icon-sm" aria-label={`Open ${label} on GitHub`}
      onClick={() => void openUrl(`https://github.com/${path}`)}>
      <ExternalLinkOutline18 className="size-3.5" />
    </Button>
  );
}

function GithubPage({ projects, onCloudCredentials }: { projects: Project[]; onCloudCredentials?: () => void }) {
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
        <Row title="Your account" setting="Account" description={
          account === null ? "Checking the GitHub CLI…"
            : account === false ? "Install the GitHub CLI to see pull requests, checks, and issues."
              : login ? `Signed in as ${login}. Carbon reads pull requests, checks, and issues as you.`
                : "Sign in with the GitHub CLI so Carbon can read pull requests, checks, and issues."
        }>
          {account === null ? <Spinner className="size-4 text-muted-foreground" />
            : account === false ? <CommandChip command="brew install gh" className="w-auto" />
              : login ? <>
                <StatusChip tone="on">Connected</StatusChip>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label="GitHub account options" disabled={github.busy}>
                      <DotsOutline18 className="size-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-40">
                    <DropdownMenuItem onSelect={() => void github.signIn()}>Reauthorize</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void github.refresh()}>Check again</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void openUrl(`https://github.com/${login}`)}>Open profile</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </> : <>
                <Button variant="ghost" size="sm" disabled={github.busy} onClick={() => void github.refresh()}>Check again</Button>
                <Button variant="outline" size="sm" disabled={github.busy} onClick={() => void github.signIn()}>Sign in</Button>
              </>}
        </Row>
        {github.error && <p role="alert" className="text-ui text-destructive">{github.error}</p>}
      </Block>

      {plan && (
        <Block title="Carbon Cloud" description="The GitHub connection Cloud machines check out and review with.">
          <Row setting="Carbon Cloud" icon={<IntegrationIcon id="github" />} title="Cloud machines"
            description="Private checkouts and automatic reviews">
            {cloudGithub && <StatusChip tone="on">Active</StatusChip>}
            <Button variant="outline" size="sm" onClick={() => onCloudCredentials ? onCloudCredentials() : openCloudSettings.emit("accounts")}>
              {cloudGithub ? "Manage" : "Connect"}
            </Button>
          </Row>
        </Block>
      )}

      {owners.length > 0 && (
        <Block title="Organizations" description="The accounts that own your projects' repositories.">
          {owners.map(([owner, n]) => (
            <Row key={owner} icon={<Avatar src={avatarOf(owner)} name={owner} className="size-8 rounded-lg text-xs" />}
              title={owner} description={`${n} ${n === 1 ? "repository" : "repositories"} in your projects`}>
              <OpenOnGithub path={owner} label={owner} />
            </Row>
          ))}
        </Block>
      )}

      <section className="settings-section" data-setting="Repositories">
        <header className="flex flex-col gap-1">
          <h2>Repositories</h2>
          <p className="text-ui text-muted-foreground">The GitHub repositories behind your projects, and which projects use each.</p>
        </header>
        {repos.length > 3 && (
          <label className="integration-search">
            <Search aria-hidden className="size-3.5" />
            <input aria-label="Search repositories" placeholder="Search repositories" value={query} spellCheck={false}
              onChange={e => setQuery(e.target.value)} />
          </label>
        )}
        <div className="settings-card settings-rows">
          {!repos.length ? (
            <p className="text-ui text-muted-foreground">No project has a GitHub remote yet. Attach one from Projects & setup.</p>
          ) : !shown.length ? (
            <p className="text-ui text-muted-foreground">No repository matches.</p>
          ) : shown.map(({ slug, projects }) => (
            <Row key={slug} icon={<Avatar src={avatarOf(slug.split("/")[0])} name={slug} className="size-8 rounded-lg text-xs" />}
              title={slug} description={`Used by ${projects.join(", ")}`}>
              <OpenOnGithub path={slug} label={slug} />
            </Row>
          ))}
        </div>
      </section>
    </>
  );
}

function LinearPage({ integrations, busy, error, connect, disconnect }: Integrations) {
  const [confirming, setConfirming] = useState(false);
  const [key, setKey] = useState("");
  const account = integrations?.linear ?? null;

  return (
    <Block setting="Workspace">
      {account ? (
        <Row title="Workspace" setting="Account" description={confirming
          ? "Carbon will forget the key. Sessions keep the issues they are tagged with."
          : `${account.orgName}, as ${account.userName}`}>
          {confirming ? (
            <CancelOrConfirm verb="Disconnect" busy={busy} onCancel={() => setConfirming(false)}
              onConfirm={async () => { await disconnect(); setConfirming(false); }} />
          ) : <>
            <StatusChip tone="on">Connected</StatusChip>
            <Button variant="outline" size="sm" onClick={() => setConfirming(true)}>Disconnect</Button>
          </>}
        </Row>
      ) : (
        <form className="flex flex-col gap-3" onSubmit={async e => {
          e.preventDefault();
          if (await connect(key)) setKey("");
        }}>
          <Row title="Workspace" setting="Account" description="Paste a personal API key. Carbon checks it with Linear before saving.">
            <StatusChip tone="off">Not connected</StatusChip>
          </Row>
          <div className="flex flex-wrap items-center gap-2">
            <Input type="password" aria-label="Linear API key" placeholder="lin_api_…" autoComplete="off" spellCheck={false}
              className="min-w-0 flex-1" value={key} onChange={e => setKey(e.target.value)} />
            <Button type="button" variant="ghost" size="sm" onClick={() => void openUrl(LINEAR_KEYS_URL)}>
              <ExternalLinkOutline18 className="size-3.5" />
              Get a key
            </Button>
            <Button type="submit" variant="outline" size="sm" disabled={busy || !key.trim()}>Connect</Button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
    </Block>
  );
}

function ToolPage({ tool, onManageMcp }: { tool: Tool; onManageMcp: () => void }) {
  const mcp = useMcpTools();
  const [variable, setVariable] = useState("SLACK_USER_TOKEN");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const { label, url, detail } = TOOLS[tool];
  const state = mcp.state(tool);
  const slack = tool === "slack";
  const status = toolStatus(state);
  const act = useCallback(async (fn: () => Promise<void>) => {
    setPending(true);
    setMessage("");
    try { await fn(); } catch (e) { setMessage(String(e)); } finally { setPending(false); }
  }, []);
  const disabled = !mcp.sources || pending || mcp.busy || !!state.login?.pending;

  return (
    <>
      <Block setting="Connection">
        <Row title="Connection" setting={label} description={state.foreign ? `A server named ${tool} already exists in Carbon's MCP config.` : detail}>
          {mcp.sources && <StatusChip tone={status.tone}>{status.label}</StatusChip>}
          {state.foreign ? (
            <Button variant="outline" size="sm" onClick={onManageMcp}>Manage server</Button>
          ) : state.server ? <>
            {!slack && state.status !== "connected" && (
              <Button variant="outline" size="sm" disabled={disabled} onClick={() => mcp.signIn(state.key, TARGET, tool)}>Sign in</Button>
            )}
            <Button variant="outline" size="sm" disabled={disabled} onClick={() => act(async () => {
              if (!slack) await mcp.logout(TARGET, tool);
              await mcp.remove(TARGET, tool);
            })}>Disconnect</Button>
          </> : (
            <Button variant="outline" size="sm" disabled={disabled || (slack && !/^[A-Z_][A-Z_0-9]*$/.test(variable))} onClick={() => act(async () => {
              await mcp.save(TARGET, null, {
                name: tool, url, transport: "http", enabled: true, inherited: false, command: null, args: [], env: [],
                headers: slack ? [{ name: "Authorization", value: "Bearer ${" + variable + "}" }] : [],
              });
              if (!slack) await mcp.signIn(state.key, TARGET, tool);
            })}>Connect</Button>
          )}
        </Row>
        {slack && !state.server && (
          <label className="flex flex-col gap-1.5 text-ui">
            <span className="text-muted-foreground">Token variable</span>
            <Input aria-label="Slack token variable name" autoComplete="off" spellCheck={false} value={variable}
              onChange={e => setVariable(e.target.value)} />
          </label>
        )}
        {(state.login?.error || message || mcp.error) && (
          <p role="alert" className="text-ui text-destructive">{state.login?.error || message || mcp.error}</p>
        )}
      </Block>
      <div className="flex flex-wrap items-center gap-2 px-[var(--settings-inset)]">
        <span className="mr-auto text-ui text-muted-foreground">{label} reaches local agents as an MCP server. New sessions pick it up.</span>
        <Button size="sm" variant="ghost" onClick={mcp.refresh}>Check again</Button>
        <Button size="sm" variant="outline" onClick={onManageMcp}>Manage MCP</Button>
      </div>
    </>
  );
}
