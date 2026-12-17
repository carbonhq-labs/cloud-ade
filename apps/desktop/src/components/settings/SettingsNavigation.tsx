import { useWorkspacePreview } from "@/components/WorkspacePreview";
import { Fragment, useEffect, useRef, useState } from "react";
import {
  Shield, Gift, FlaskConical, PanelsTopLeft, MonitorSmartphone, Import, NotebookPen, GitBranch, ListFilter, ShieldCheck, Container, ScrollText, GitPullRequest, Activity, CircleUser, ListChecks, Bell, Building2, ChartColumn, Cloud, CreditCard, FolderGit2, Users, Blocks, Boxes, Info, Cpu, Keyboard, KeyRound, Layers, MessageSquareText,
  Mic, Newspaper, Paintbrush, Plug, Search, X,
} from "lucide-react";

import { useRovingGroup } from "@/components/ThemeSwatches";
import { useFeatureFlags } from "@/hooks/useFeatureFlags";
import { useChromium } from "@/lib/browser";
import { DIGIT_CHORDS } from "@/lib/digitChords";
import { FONT_SLOTS } from "@/lib/fontSize";
import { BUILTIN_HANDOFF } from "@/lib/handoff";
import { hasPrivateWorkflows, managedCloud, useCloudAccount, useCloudPlan } from "@/lib/workspaceCloud";
import { useServers } from "@/lib/servers";
import { SHORTCUTS, SHORTCUT_GROUPS } from "@/lib/shortcuts";

export const SETTINGS_TABS = [
  { id: "general", label: "General", Icon: PanelsTopLeft, group: "", rows: ["Sidebar pages", "Workspace", "Auto-hide side tabs outside Chat", "Issue details position", "Sounds", "During a turn", "Enter", "Alt / Option + Enter", "Open files with", "Browser", "Start at login"] },
  { id: "appearance", label: "Appearance", Icon: Paintbrush, group: "",
    rows: ["Appearance", "Theme", "Mode", "Typography", "Main font", ...FONT_SLOTS.map(s => s.label), "Zoom", "Dashboard background", "Background effect", "Diff view", "Markdown view"] },
  { id: "personalProfile", label: "Profile", Icon: CircleUser, group: "", rows: ["Profile picture", "Name", "Email", "User ID"] },
  { id: "security", label: "Security", Icon: Shield, group: "", rows: ["Sign-in methods", "Sessions", "Password", "Passkeys", "Two-step verification"] },
  { id: "referrals", label: "Referrals", Icon: Gift, group: "", rows: ["Referral link", "Invite by email", "History"] },
  { id: "experiments", label: "Experiments", Icon: FlaskConical, group: "", rows: ["Beta updates", "Memory"] },
  { id: "notifications", label: "Notifications", Icon: Bell, group: "", rows: ["This device", "Slack", "Email", "Desktop notifications", "Task titles", "In-app alerts", "Task sound", "Custom sound", "Task finished", "Needs input", "Local tasks", "Remote tasks"] },
  { id: "shortcuts", label: "Shortcuts", Icon: Keyboard, group: "", rows: ["Search shortcuts"] },
  { id: "models", label: "Models", Icon: Cpu, group: "", rows: ["Defaults", "Your connections", "Organization connections", "Members"] },
  { id: "workspaceProjects", label: "Projects & setup", Icon: FolderGit2, group: "", rows: ["Projects", "New project", "GitHub repository", "Issue sources", "Setup", "Snapshot", "Deleted"] },
  { id: "mcp", label: "MCP & plugins", Icon: Plug, group: "", rows: ["Add server", "Plugins"] },
  { id: "integrations", label: "Integrations", Icon: Blocks, group: "", rows: ["GitHub", "Linear", "Slack", "Paper", "Carbon Board"] },
  { id: "credentials", label: "Cloud credentials", Icon: Cloud, group: "", rows: ["GitHub", "Cloud connections", "Google Cloud", "AWS", "Vault", "Azure", "Turborepo Remote Cache", "Generic OIDC"] },
  { id: "api", label: "API", Icon: KeyRound, group: "", rows: ["API keys", "Service users"] },
  { id: "servers", label: "Devices", Icon: MonitorSmartphone, group: "", rows: ["Paired devices", "Add server", "Remote access"] },
  { id: "import", label: "Import", Icon: Import, group: "", rows: ["Import history", "Claude Code", "Codex"] },
  { id: "instructions", label: "Instructions", Icon: NotebookPen, group: "Agent", rows: ["Organization instructions", "Project instructions", "Personal instructions", "Your project instructions", "Use your instructions in Cloud"] },
  { id: "skills", label: "Skills", Icon: Boxes, group: "Agent", rows: ["Import", "New skill"] },
  { id: "threads", label: "Threads", Icon: MessageSquareText, group: "Agent", rows: ["During a turn", "Enter", "Alt / Option + Enter", "Quick actions", "Title instructions", "Set aside idle threads", "Regenerate the title when", "Archive idle threads", "Concurrent subagents", "Nested subagent depth"] },
  { id: "git", label: "Git & pull requests", Icon: GitBranch, group: "Agent", rows: ["Commit author", "Commit email", "Signed commits", "Branch prefix", "Open pull requests as", "Open in Carbon link", "Human feedback", "CI results", "Conflict response", "Merge-conflict max thread age", "Review bot feedback", "Bot list"] },
  { id: "reviewRepositories", label: "Repositories", Icon: GitPullRequest, group: "Review", rows: ["Repositories", "Review mode", "Review history"] },
  { id: "reviewAgent", label: "Agent config", Icon: ListFilter, group: "Review", rows: ["Review agent", "Review instructions", "PR filters", "Daily limit"] },
  { id: "workspace", label: "General", Icon: Building2, group: "Organization", rows: ["Workspace name", "Workspace ID", "Sharing defaults"] },
  { id: "workspaceIdentity", label: "Identity & access", Icon: ShieldCheck, group: "Organization", rows: ["Domains", "Require two-step verification", "Access"] },
  { id: "workspaceIssues", label: "Issue states", Icon: ListChecks, group: "Organization", rows: ["Issue prefix", "Issue states", "Labels"] },
  { id: "workspaceDocks", label: "Docks", Icon: Container, group: "Organization", rows: ["Docks"] },
  { id: "workspaceMembers", label: "Members", Icon: Users, group: "Organization", rows: ["Invitations"] },
  { id: "workspaceBilling", label: "Billing", Icon: CreditCard, group: "Organization", rows: ["Plan"] },
  { id: "workspaceUsage", label: "Usage", Icon: ChartColumn, group: "Organization", rows: ["Machine minutes", "Usage breakdown"] },
  { id: "workspaceActivity", label: "Activity", Icon: Activity, group: "Organization", rows: ["Audit log"] },
  { id: "workspaceAudit", label: "Audit log", Icon: ScrollText, group: "Organization", rows: ["Audit log"] },
  { id: "cloudAccount", label: "My account", Icon: CircleUser, group: "Carbon", rows: ["Display name", "Plans and workspaces", "Password", "Sessions"] },
  { id: "spaces", label: "Profiles", Icon: Layers, group: "Carbon", rows: ["Project profiles", "New profile", "Projects"] },
  { id: "composer", label: "Composer", Icon: MessageSquareText, group: "Carbon", rows: ["During a turn", "Enter", "Alt / Option + Enter", "Quick actions", ...BUILTIN_HANDOFF.map(b => b.label), "Add button"] },
  { id: "accounts", label: "Accounts", Icon: KeyRound, group: "Carbon", rows: ["Count Claude Code and Codex runs outside Carbon", "GitHub"] },
  { id: "agents", label: "Agents", Icon: Cpu, group: "Carbon", rows: ["Filter agents", "Add agent"] },
  { id: "transcription", label: "Transcription", Icon: Mic, group: "Carbon", rows: ["Model", "Input", "Microphone", "Mute while recording"] },
  { id: "workspaceMachines", label: "Cloud machines", Icon: Cloud, group: "Carbon", rows: [] },
  { id: "workspaceReviews", label: "PR reviews", Icon: GitPullRequest, group: "Carbon", rows: ["Automatic reviews", "PR filters", "Review history"] },
  { id: "changelog", label: "Changelog", Icon: Newspaper, group: "Carbon", rows: [] },
  { id: "about", label: "About", Icon: Info, group: "Carbon", rows: ["Software", "Updates", "Beta updates", "What's new", "Support", "Feedback"] },
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]["id"];

function useSettingsCatalog() {
  const preview = useWorkspacePreview();
  const { w, overview } = useCloudAccount(true);
  const { pagesEnabled } = useFeatureFlags();
  const split = !!(overview?.sandbox || overview?.hosted);
  return SETTINGS_TABS.filter(page => {
    if (page.id === "cloudAccount") return managedCloud;
    if (page.id === "workspaceMachines" || page.id === "workspaceReviews") return !split && !!w?.plan;
    return true;
  }).map(page => {
    const unavailable = () => {
      switch (page.id) {
        case "import": return !pagesEnabled;
        case "reviewAgent":
        case "reviewRepositories": return !w?.plan || !overview || !!overview.sandbox || (!!overview.hosted && (!w.owner || !hasPrivateWorkflows(overview)));
        case "referrals":
        case "workspaceDocks": return true;
        case "workspace": return !w && !preview;
        case "workspaceIdentity": return !w || !split;
        case "workspaceIssues": return split ? !w?.workflow : !w?.plan;
        case "workspaceAudit": return split || !w?.admin || !w.plan;
        case "workspaceActivity": return !w?.plan || (!split && !w.admin);
        case "workspaceBilling": return !w;
        case "api": return !w || !overview?.apiAccess || !!overview.preview;
        case "security": return !overview;
        case "credentials": return !w?.plan || !overview || (split && (!overview.macLogins || !overview.hosted?.setup || !w.owner));
        default: return page.group === "Organization" && !w?.plan;
      }
    };
    return { ...page, disabled: unavailable() };
  });
}

export function useVisibleSettingsTabs() {
  return useSettingsCatalog().filter(page => !page.disabled);
}

type PickResult = (tab: SettingsTab, row?: string) => void;

function Results({ query, onPick }: { query: string; onPick: PickResult }) {
  const preview = useWorkspacePreview();
  const { pagesEnabled } = useFeatureFlags();
  const servers = useServers();
  const chromium = useChromium();
  const hasPlan = useCloudPlan();
  const terms = query.toLowerCase().split(/\s+/);
  const matches = (text: string) => terms.every(term => text.toLowerCase().includes(term));
  const { w, overview } = useCloudAccount(true);
  const results = useVisibleSettingsTabs().flatMap(page => {
    const rows: string[] = page.id === "cloudAccount" && !overview ? ["Sign in"] : page.rows.filter(row =>
      (row !== "Browser" || chromium) &&
      !(page.id === "cloudAccount" && (overview?.sandbox || overview?.hosted) && (row === "Password" || row === "Sessions"))
    );
    if (page.id === "workspace" && !overview?.hosted && !overview?.sandbox) {
      if (overview?.apiAccess && !overview.preview) rows.push("API keys");
      rows.push(w?.owner ? "Delete workspace" : "Leave workspace");
      if (!w?.plan) rows.splice(rows.indexOf("Sharing defaults"), 1);
    }
    if (page.id === "security" && (overview?.hosted || overview?.sandbox)) rows.splice(0, rows.length, "Sign-in methods", "Passkeys", "Two-step verification");
    if (page.id === "workspaceActivity" && (overview?.hosted || overview?.sandbox)) rows.splice(0, rows.length, "Cloud activity");
    if (page.id === "workspaceMembers" && !(w?.admin || w?.owner)) rows.length = 0;
    if (page.id === "accounts" && hasPlan) rows.push("Your connections");
    if (page.id === "servers" && servers.length) {
      rows.push("Connection", "Release", "Release channel");
      if (servers.some(server => !server.id.startsWith("cloud-"))) rows.push("Wake command");
    }
    if (page.id === "shortcuts") {
      rows.push(...SHORTCUT_GROUPS);
      for (const { id, label } of SHORTCUTS) {
        if (preview?.demo && id === "crew.toggle") continue;
        if (pagesEnabled || (id !== "spaces.open" && id !== "page.new")) rows.push(label);
      }
      rows.push(...DIGIT_CHORDS.map(c => c.label));
    }
    const match = matches(page.group + " " + page.label);
    const hits = [...new Set(rows)].filter(row => matches(row) || (!match && matches(page.label + " " + row)));
    return match || hits.length ? [{ page, hits, match }] : [];
  });
  results.sort((a, b) => Number(b.match) - Number(a.match));

  return (
    <nav aria-label="Settings search results" className="flex flex-col gap-3">
      {!results.length && <p role="status" className="px-2 py-3 text-ui text-muted-foreground">No matching settings</p>}
      {results.map(({ page: { id, label, Icon }, hits, match }) => (
        <div key={id}>
          {match ? (
            <button type="button" className="settings-link" onClick={() => onPick(id)}><Icon />{label}</button>
          ) : (
            <div className="settings-result-heading"><Icon />{label}</div>
          )}
          {hits.map(row => (
            <button key={row} type="button" className="settings-link settings-result" onClick={() => onPick(id, row)}>
              {row}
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

  useEffect(() => { if (focusOnMount) refs.current[index]?.focus(); }, []);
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
    <aside className="settings-nav" aria-label="Settings navigation" onKeyDown={handleKey}>
      <div className="settings-search">
        <Search aria-hidden />
        <input ref={input} aria-label="Search settings" placeholder="Search settings" value={query} spellCheck={false}
          onChange={event => { setQuery(event.target.value); list.current!.scrollTop = 0; }} />
        {query && <button type="button" aria-label="Clear search" onClick={() => { setQuery(""); input.current?.focus(); }}><X /></button>}
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto p-2">
        {search && <Results query={search} onPick={(page, row) => {
          setQuery("");
          onResult(page, row);
        }} />}
        <div hidden={!!search} role="tablist" aria-label="Settings" aria-orientation="vertical" onKeyDown={onKeyDown}>
          {catalog.map(({ id, label, Icon, group, disabled }, i) => (
            <Fragment key={id}>
              {group && group !== catalog[i - 1]?.group && <div aria-hidden className="settings-nav-heading">{group}</div>}
              <button type="button" role="tab" disabled={disabled} aria-description={disabled ? "Unavailable in this workspace" : undefined}
                ref={el => { if (!disabled) refs.current[tabs.findIndex(t => t.id === id)] = el; }}
                id={`${panelId}-${id}`} aria-selected={tab === id} aria-controls={`${panelId}-panel`}
                tabIndex={tab === id ? 0 : -1} onClick={() => onTabChange(id)} className="settings-link">
                <Icon />{label}
              </button>
            </Fragment>
          ))}
        </div>
      </div>
    </aside>
  );
}
