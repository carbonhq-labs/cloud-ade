import { ThreadIcon } from "@/components/icons/ThreadIcon";
import { useTranslate } from "@/lib/i18n";
import { IS_MAC } from "@/lib/platform";
import { useWorkspacePreview } from "@/components/WorkspacePreview";
import { Fragment, useEffect, useEffectEvent, useRef, useState } from "react";
import {
  Shield, Gift, FlaskConical, PanelsTopLeft, MonitorSmartphone, Import, NotebookPen, GitBranch, ListFilter, ShieldCheck, Container, History, GitPullRequest, Activity, CircleUser, ListChecks, Bell, Building2, ChartColumn, Cloud, CreditCard, FolderGit2, Users, Blocks, Boxes, Info, Cpu, Keyboard, MessageSquareText,
  ChartNoAxesCombined, Gauge, HardDrive, Mic, Newspaper, Paintbrush, Plug, Search, X,
} from "lucide-react";

import { useRovingGroup } from "@/components/ThemeSwatches";
import { useFeatureFlags } from "@/hooks/useFeatureFlags";
import { useChromium } from "@/lib/browser";
import { DIGIT_CHORDS } from "@/lib/digitChords";
import { FONT_SLOTS } from "@/lib/fontSize";
import { BUILTIN_HANDOFF } from "@/lib/handoff";
import { useBoardEnabled } from "@/lib/board/enabled";
import { INTEGRATIONS } from "@/lib/integrationCatalog";
import { hasPrivateWorkflows, localOnlyBuild, managedCloud, useCloudAccount } from "@/lib/workspaceCloud";
import { useServers } from "@/lib/servers";
import { SHORTCUTS, SHORTCUT_GROUPS } from "@/lib/shortcuts";

export const SETTINGS_TABS = [
  { id: "general", label: "General", Icon: PanelsTopLeft, group: "", rows: [
    "Interface", "Language", "Sidebar pages", "Open PR links in",
    "Desktop app", "Switch to existing tab", "Open preview links in", "Open external links in", "Open files in",
    "Search engine", "Start at login", "Show in menu bar", "Menu bar organization", "Menu bar item",
    "Input", "Enter behavior", "⌘/Ctrl+Enter behavior", "⌥/Alt+Enter behavior", "Microphone",
    "Workspace", "Auto-hide side tabs outside Chat", "Issue details position", "Sounds", "Browser", "Browsing data", "Saved passwords", "Import from another browser", "Browser extensions",
  ] },
  { id: "appearance", label: "Appearance", Icon: Paintbrush, group: "",
    rows: ["Appearance", "Theme", "Mode", "Appearance sync", "Colors", "Accent", "Background", "Foreground", "Advanced colors", "Account wallpapers", "Chat text size", "Diff colors", "Hidden in pull requests", "Markdown pages", "Typography", "Main font", ...FONT_SLOTS.map(s => s.label), "Zoom", "Dashboard background", "Background effect", "Diff view", "Markdown view"] },
  { id: "personalProfile", label: "Profile", Icon: CircleUser, group: "", rows: ["Profile picture", "Name"] },
  { id: "security", label: "Security", Icon: Shield, group: "", rows: ["Sign-in methods", "Sessions", "Password"] },
  { id: "referrals", label: "Referrals", Icon: Gift, group: "", rows: ["Referral link", "Invite by email", "History"] },
  { id: "experiments", label: "Experiments", Icon: FlaskConical, group: "", rows: ["Updates", "Check for updates", "Beta updates", "Board", "120 Hz rendering"] },
  { id: "notifications", label: "Notifications", Icon: Bell, group: "", rows: ["This device", "Slack", "Email", "Desktop notifications", "Task titles", "In-app alerts", "Task sound", "Custom sound", "Task finished", "Needs input", "Local tasks", "Remote tasks"] },
  { id: "shortcuts", label: "Shortcuts", Icon: Keyboard, group: "", rows: ["Search shortcuts"] },
  { id: "composer", label: "Composer", Icon: MessageSquareText, group: "", rows: ["During a turn", "Enter", "Alt / Option + Enter", "Quick actions", ...BUILTIN_HANDOFF.map(b => b.label), "Add button"] },
  { id: "models", label: "Models", Icon: Cpu, group: "", rows: ["Defaults", "New Thread", "Default model", "Your connections", "Claude Code", "Codex", "GitHub", "Grok Build", "pi", "Google Antigravity", "Devin", "Kimi Code", "OpenCode Go", "Count Claude Code and Codex runs outside Carbon", "Spread usage across my subscriptions", "Organization connections", "Members", "Local agents", "When a subscription or key runs out", "When included usage runs out", "Models"] },
  { id: "workspaceProjects", label: "Projects & setup", Icon: FolderGit2, group: "", rows: ["Projects", "New project", "GitHub repository", "Issue sources", "Setup", "Snapshot", "Deleted"] },
  { id: "mcp", label: "MCP & plugins", Icon: Plug, group: "", rows: ["Add server", "Plugins"] },
  { id: "integrations", label: "Integrations", Icon: Blocks, group: "", rows: INTEGRATIONS.map(i => i.label) },
  { id: "servers", label: "Devices", Icon: MonitorSmartphone, group: "", rows: ["Your devices", "Add server", "Pair an iPhone", "Remote access"] },
  { id: "import", label: "Import", Icon: Import, group: "", rows: ["Session access on this Mac", "Import history", "Claude Code", "Codex"] },
  { id: "instructions", label: "Instructions", Icon: NotebookPen, group: "Agent", rows: ["Organization instructions", "Project instructions", "Personal instructions", "Your project instructions", "Use your instructions in Cloud"] },
  { id: "skills", label: "Skills", Icon: Boxes, group: "Agent", rows: ["Sync personal skills", "Import", "New skill"] },
  { id: "threads", label: "Threads", Icon: ThreadIcon, group: "Agent", rows: ["During a turn", "Enter", "Alt / Option + Enter", "Quick actions", "Title instructions", "Set aside idle threads", "Regenerate the title when", "Archive idle threads", "Concurrent crew members", "Nested crew depth"] },
  { id: "git", label: "Git & pull requests", Icon: GitBranch, group: "Agent", rows: ["Commit author", "Commit email", "Signed commits", "Branch prefix", "Open pull requests as", "Open in Carbon link", "Human feedback", "CI results", "Conflict response", "Merge-conflict max thread age", "Review bot feedback", "Bot list"] },
  { id: "reviewRepositories", label: "Repositories", Icon: GitPullRequest, group: "Review", rows: ["Repositories", "Your pull requests"] },
  { id: "reviewAgent", label: "Agent config", Icon: ListFilter, group: "Review", rows: ["Review mode", "Guides", "PR filters", "Ignore paths", "Custom instructions"] },
  { id: "workspace", label: "General", Icon: Building2, group: "Organization", rows: ["Workspace name", "Workspace ID", "Sharing defaults"] },
  { id: "workspaceIdentity", label: "Identity & access", Icon: ShieldCheck, group: "Organization", rows: ["Domains", "Single sign-on", "Require two-step verification"] },
  { id: "workspaceIssues", label: "Issue states", Icon: ListChecks, group: "Organization", rows: ["Issue prefix", "Issue states", "Labels"] },
  { id: "workspaceDocks", label: "Docks", Icon: Container, group: "Organization", rows: ["Docks"] },
  { id: "workspaceCloud", label: "Cloud", Icon: Cloud, group: "Organization", rows: ["Default machine size"] },
  { id: "workspaceMembers", label: "Members", Icon: Users, group: "Organization", rows: ["Invitations"] },
  { id: "workspaceBilling", label: "Billing", Icon: CreditCard, group: "Organization", rows: ["Plan"] },
  { id: "workspaceUsage", label: "Usage", Icon: ChartColumn, group: "Organization", rows: ["Usage breakdown", "Spend and tokens", "Your subscriptions", "Threads"] },
  { id: "workspaceActivity", label: "Activity", Icon: Activity, group: "Organization", rows: ["Contribution", "Issues detected", "PRs contributed to", "Pull requests merged with Carbon vs without", "Feedback loops", "Agent hours", "Agent hours by weekday and hour"] },
  { id: "workspaceAudit", label: "Audit log", Icon: History, group: "Organization", rows: ["Search by person or subject", "Filter and order"] },
  { id: "agents", label: "Agents", Icon: Cpu, group: "Carbon", rows: ["Filter agents", "Add agent"] },
  { id: "requests", label: "Requests", Icon: ChartNoAxesCombined, group: "Carbon", rows: ["Agent and model comparisons", "Tool reliability", "Pull request outcomes"] },
  { id: "resources", label: "Resources", Icon: Gauge, group: "Carbon", rows: ["Resource usage"] },
  { id: "dataPrivacy", label: "Data & privacy", Icon: HardDrive, group: "Carbon", rows: ["Analytics", "Storage usage", "Cleanup", "Session expiry"] },
  { id: "transcription", label: "Transcription", Icon: Mic, group: "Carbon", rows: ["Model", "Input", "Microphone", "Mute while recording"] },
  { id: "workspaceMachines", label: "Cloud machines", Icon: Cloud, group: "Carbon", rows: [] },
  { id: "workspaceReviews", label: "PR reviews", Icon: GitPullRequest, group: "Carbon", rows: ["Automatic reviews", "Review history"] },
  { id: "changelog", label: "Changelog", Icon: Newspaper, group: "Carbon", rows: [] },
  { id: "about", label: "About", Icon: Info, group: "Carbon", rows: ["Support", "Feedback"] },
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]["id"];

// Pages that only mean something inside a paid workspace, so a free user never sees them.
const PAID_ONLY = new Set<string>(["referrals", "security", "reviewRepositories", "reviewAgent", "workspace", "workspaceIdentity",
  "workspaceIssues", "workspaceDocks", "workspaceCloud", "workspaceMembers", "workspaceActivity", "workspaceAudit"]);
const FREE_CARBON = ["workspaceUsage", "workspaceBilling"];

function useSettingsCatalog() {
  const preview = useWorkspacePreview();
  const { w, overview } = useCloudAccount(true);
  const split = !!(overview?.sandbox || overview?.hosted);
  const catalog = SETTINGS_TABS.filter(page => {
    if ((page.group === "Review" || page.id === "workspaceReviews") && !overview?.codeReviews) return false;
    if (page.id === "workspaceMachines" || page.id === "workspaceReviews") return !split && !!w?.plan;
    return true;
  }).map(page => {
    const unavailable = () => {
      switch (page.id) {
        case "reviewAgent":
        case "reviewRepositories": return !w?.plan || !overview || !!overview.sandbox || (!!overview.hosted && (!w.owner || !hasPrivateWorkflows(overview)));
        case "referrals":
        case "workspaceDocks": return true;
        case "workspace": return !w && !preview;
        case "workspaceIdentity": return !w || !split;
        case "workspaceIssues": return split ? !w?.workflow : !w?.plan;
        case "workspaceAudit": return !w?.plan || !(w.owner || w.admin);
        case "workspaceCloud": return !w?.plan || !split;
        case "workspaceUsage": return false;
        case "workspaceBilling": return !overview;
        case "security": return !overview;
        default: return page.group === "Organization" && !w?.plan;
      }
    };
    return { ...page, group: page.group as string, disabled: unavailable() };
  });
  if (w?.plan) return catalog;
  // A free user has no organization to manage, so the pages it could use join Carbon's and the rest go.
  const kept = catalog.filter(page => !page.disabled && !PAID_ONLY.has(page.id));
  const moved = FREE_CARBON.flatMap(id => kept.filter(page => page.id === id).map(page => ({ ...page, group: "Carbon" })));
  const rest = kept.filter(page => !FREE_CARBON.includes(page.id));
  const at = rest.findIndex(page => page.id === "changelog");
  return [...rest.slice(0, at), ...moved, ...rest.slice(at)];
}

export function useVisibleSettingsTabs() {
  return useSettingsCatalog().filter(page => !page.disabled);
}

/// Rows of a build with a browser in it, and of those the Mac's alone.
const BROWSER_ROWS = new Set(["Browser", "Browsing data", "Saved passwords", "Import from another browser", "Browser extensions"]);
const MAC_BROWSER_ROWS = new Set(["Saved passwords", "Import from another browser", "Browser extensions"]);
const HOSTED_ROWS = new Set([
  "Organization connections", "Members", "When included usage runs out", "Session access on this Mac",
  "Organization instructions", "Project instructions", "Use your instructions in Cloud", "Sync personal skills",
]);

type PickResult = (tab: SettingsTab, row?: string) => void;

function Results({ query, onPick }: { query: string; onPick: PickResult }) {
  const tr = useTranslate();
  const preview = useWorkspacePreview();
  const { pagesEnabled } = useFeatureFlags();
  const boardOn = useBoardEnabled();
  const servers = useServers();
  const chromium = useChromium();
  const terms = query.toLowerCase().split(/\s+/);
  const matches = (text: string) => terms.every(term => text.toLowerCase().includes(term));
  const { w, overview } = useCloudAccount(true);
  const results = useVisibleSettingsTabs().flatMap(page => {
    const rows: string[] = page.rows.filter(row => (!localOnlyBuild || !HOSTED_ROWS.has(row)) && (!BROWSER_ROWS.has(row) || chromium) && (!MAC_BROWSER_ROWS.has(row) || IS_MAC) && (boardOn || row !== "Carbon Board") &&
      (overview?.codeReviews || row !== "Issues detected"));
    if (page.id === "personalProfile" && managedCloud) {
      rows.push("My account");
      if (overview) rows.push("Display name", "Email", "User ID", "Log out");
      else rows.push("Sign in");
    }
    if (page.id === "workspace" && !overview?.hosted && !overview?.sandbox) {
      if (overview?.apiAccess && !overview.preview) rows.push("API keys");
      rows.push(w?.owner ? "Delete workspace" : "Leave workspace");
      if (!w?.plan) rows.splice(rows.indexOf("Sharing defaults"), 1);
    }
    if (page.id === "workspace" && (overview?.hosted || overview?.sandbox)) {
      rows.splice(0, rows.length, "Logo", "Name", "Organization ID", ...w?.workflow ? ["Issue prefix"] : [],
        ...w?.plan ? ["My default for new threads and Atoms", "New work starts as", "Private work"] : [],
        ...w?.owner ? ["Delete organization"] : []);
    }
    if (page.id === "security" && (overview?.hosted || overview?.sandbox)) {
      rows.splice(0, rows.length, "Sign-in methods");
      if (w && overview.apiAccess && !overview.preview) rows.push("API keys");
    }
    if (page.id === "workspaceActivity" && (overview?.hosted || overview?.sandbox)) rows.push("Cloud activity");
    if (page.id === "workspaceUsage" && w?.plan) rows.push("Machine minutes", "Plan allowance");
    if (page.id === "workspaceBilling" && w?.plan) rows.push("Machine minutes", "Balance details", "Workspace", "Payment", "Billing activity");
    if (page.id === "workspaceMembers" && !(w?.admin || w?.owner)) rows.length = 0;
    if (page.id === "servers" && !localOnlyBuild && w?.plan) rows.push("Moving threads", "Cloud checkpoints");
    if (page.id === "servers" && servers.length) {
      rows.push("Connection", "Release", "Release channel");
      if (servers.some(server => !server.id.startsWith("cloud-"))) rows.push("Wake command");
    }
    if (page.id === "shortcuts") {
      rows.push(...SHORTCUT_GROUPS);
      for (const { id, label } of SHORTCUTS) {
        if (preview?.demo && id === "crew.toggle") continue;
        if (!boardOn && id === "atoms.open") continue;
        if (pagesEnabled || (id !== "spaces.open" && id !== "page.new")) rows.push(label);
      }
      rows.push(...DIGIT_CHORDS.map(c => c.label));
    }
    const name = [page.group, page.label, tr(page.group), tr(page.label)].join(" ");
    const match = matches(name);
    const hits = [...new Set(rows)].filter(row => matches(row + " " + tr(row)) || (!match && matches(name + " " + row + " " + tr(row))));
    return match || hits.length ? [{ page, hits, match }] : [];
  });
  results.sort((a, b) => Number(b.match) - Number(a.match));

  return (
    <nav aria-label={tr("Settings search results")} className="flex flex-col gap-3">
      {!results.length && <p role="status" className="px-2 py-3 text-ui text-muted-foreground">{tr("No matching settings")}</p>}
      {results.map(({ page: { id, label, Icon }, hits, match }) => (
        <div key={id}>
          {match ? (
            <button type="button" className="settings-link" onClick={() => onPick(id)}><Icon />{tr(label)}</button>
          ) : (
            <div className="settings-result-heading"><Icon />{tr(label)}</div>
          )}
          {hits.map(row => (
            <button key={row} type="button" className="settings-link settings-result" onClick={() => onPick(id, row)}>
              {tr(row)}
            </button>
          ))}
        </div>
      ))}
    </nav>
  );
}

export default function SettingsNavigation({ tab, onTabChange, onResult, panelId, focusOnMount }: {
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onResult: PickResult;
  panelId: string;
  focusOnMount: boolean;
}) {
  const tr = useTranslate();
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const catalog = useSettingsCatalog();
  const tabs = catalog.filter(t => !t.disabled);
  const index = tabs.findIndex(t => t.id === tab);

  useEffect(() => {
    if (index < 0) onTabChange("general");
  }, [index, onTabChange]);
  const { refs, onKeyDown } = useRovingGroup(tabs.length, index, next => onTabChange(tabs[next].id));
  const search = query.trim();

  const focusInitial = useEffectEvent(() => { if (focusOnMount) refs.current[index]?.focus(); });
  useEffect(() => { focusInitial(); }, []);
  useEffect(() => { setQuery(""); }, [tab]);
  useEffect(() => {
    if (!search) refs.current[index]?.scrollIntoView({ block: "nearest" });
  }, [index, search]);

  function handleKey(event: React.KeyboardEvent) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Escape" && query) {
      event.preventDefault();
      setQuery("");
      input.current?.focus();
      return;
    }
    if (!search || !["Enter", "ArrowDown", "ArrowUp"].includes(event.key)) return;
    const buttons = Array.from(list.current!.querySelectorAll<HTMLButtonElement>("nav button"));
    if (event.key === "Enter" && event.target === input.current) {
      event.preventDefault();
      buttons[0]?.click();
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const position = buttons.indexOf(event.target as HTMLButtonElement);
      const next = position + (event.key === "ArrowDown" ? 1 : -1);
      (position < 0 && event.key === "ArrowUp" ? buttons.at(-1) : buttons[next] ?? input.current)?.focus();
    }
  }

  return (
    <aside className="settings-nav" aria-label={tr("Settings navigation")} onKeyDown={handleKey}>
      <div className="settings-search">
        <Search aria-hidden />
        <input ref={input} aria-label={tr("Search settings")} placeholder={tr("Search settings")} value={query} spellCheck={false}
          onChange={event => { setQuery(event.target.value); list.current!.scrollTop = 0; }} />
        {query && <button type="button" aria-label={tr("Clear search")} onClick={() => { setQuery(""); input.current?.focus(); }}><X /></button>}
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto p-2">
        {search && <Results query={search} onPick={(page, row) => {
          setQuery("");
          onResult(page, row);
        }} />}
        <div hidden={!!search} role="tablist" aria-label={tr("Settings")} aria-orientation="vertical" onKeyDown={onKeyDown}>
          {catalog.map(({ id, label, Icon, group, disabled }, i) => (
            <Fragment key={id}>
              {group && group !== catalog[i - 1]?.group && <div aria-hidden className="settings-nav-heading">{tr(group)}</div>}
              <button type="button" role="tab" disabled={disabled} aria-description={disabled ? tr("Unavailable in this workspace") : undefined}
                ref={el => { if (!disabled) refs.current[tabs.findIndex(t => t.id === id)] = el; }}
                id={`${panelId}-${id}`} aria-selected={tab === id} aria-controls={`${panelId}-panel`}
                tabIndex={tab === id ? 0 : -1} onClick={() => onTabChange(id)} className="settings-link">
                <Icon />{tr(label)}
              </button>
            </Fragment>
          ))}
        </div>
      </div>
    </aside>
  );
}
