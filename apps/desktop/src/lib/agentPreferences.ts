import { readLocalStorage } from "@/hooks/useLocalStorage";
import { LOCAL, type ServerId } from "@/lib/transport";
import { sharedInstructions } from "@/lib/workspaceCloud";

/// Who authors commits. Carbon's identity is fixed so GitHub groups its commits under one name.
export type Author = "coauthor" | "me" | "carbon-coauthor" | "carbon";
export const CARBON_IDENTITY = "Carbon <agent@carbonhq.sh>";

/// The pull request rows a workspace sets for every member (#4). A member's
/// own value wins; a key absent from their overrides inherits the workspace's.
export type PrDefaults = {
  pull: "ready" | "draft";
  openLink: boolean;
  human: boolean;
  ci: boolean;
  conflict: boolean;
  conflictMaxDays: number;
  bots: boolean;
  botList: string[];
};

/// What Carbon assumes with no workspace, and what a workspace starts from.
export const PR_DEFAULTS: PrDefaults = {
  pull: "ready", openLink: true, human: true, ci: true, conflict: true, conflictMaxDays: 3, bots: false, botList: [],
};

export type AgentPreferences = {
  personal: string;
  projects: Record<string, string>;
  cloud: boolean;
  author: Author;
  email: string;
  sign: boolean;
  prefix: string;
  pr: Partial<PrDefaults>;
  /// Saved from the Git page at least once. Until then the first message carries no Git
  /// instructions, so a reader who never chose any sees nothing added to theirs.
  git: boolean;
};

export const agentKey = (user?: string) =>
  "carbon.agentPreferences." + JSON.stringify([import.meta.env.VITE_CARBON_CLOUD_URL, user]);
/// The selected workspace's defaults as last read, so a prompt sent offline still follows them.
export const orgKey = (user?: string) =>
  "carbon.gitDefaults." + JSON.stringify([import.meta.env.VITE_CARBON_CLOUD_URL, user]);
export const cloudScope = (workspace: string, project: string) => "cloud:" + JSON.stringify([workspace, project]);
/// Which instructions a thread on `server` starts with; see `personalInstructions`. A Cloud machine's id is minted `cloud-…`.
export const promptScope = (server: ServerId, cwd = "") =>
  (server === LOCAL ? "local:" : server.startsWith("cloud-") ? "cloud:" : "server:") + cwd;
export const validPrefix = (value: string) => !value || /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value);
export const validEmail = (value: string) => !value || /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);
export const validBot = (value: string) => /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/.test(value);
/// A bot as typed into the list: GitHub shows it as `name[bot]`, the API as `name`.
export const botName = (value: string) => value.trim().toLowerCase().replace(/\[bot\]$/, "");
export const validDays = (value: number) => Number.isInteger(value) && value >= 1 && value <= 30;

/// Reads pull request rows leniently: a field this build cannot read is dropped alone.
export function readPrRows(raw: unknown): Partial<PrDefaults> {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const out: Partial<PrDefaults> = {};
  if (r.pull === "ready" || r.pull === "draft") out.pull = r.pull;
  for (const key of ["openLink", "human", "ci", "conflict", "bots"] as const) {
    if (typeof r[key] === "boolean") out[key] = r[key];
  }
  if (typeof r.conflictMaxDays === "number" && validDays(r.conflictMaxDays)) out.conflictMaxDays = r.conflictMaxDays;
  if (Array.isArray(r.botList)) out.botList = r.botList.filter((b): b is string => typeof b === "string" && validBot(b));
  return out;
}

export function readAgentPreferences(user?: string): AgentPreferences {
  const raw = readLocalStorage<(Partial<AgentPreferences> & { pull?: string }) | null>(agentKey(user), null);
  const projects = raw?.projects;
  const pr = readPrRows(raw?.pr);
  // Before #4 the draft pick lived on `pull`, with "default" meaning no instruction.
  if (!pr.pull && (raw?.pull === "draft" || raw?.pull === "ready")) pr.pull = raw.pull;
  const author = raw?.author;
  return {
    personal: typeof raw?.personal === "string" ? raw.personal : "",
    projects: projects && typeof projects === "object" ? Object.fromEntries(
      Object.entries(projects).filter(([, text]) => typeof text === "string"),
    ) : {},
    cloud: raw?.cloud === true,
    author: author === "me" || author === "carbon-coauthor" || author === "carbon" ? author : "coauthor",
    email: typeof raw?.email === "string" && validEmail(raw.email) ? raw.email : "",
    sign: raw?.sign === true,
    prefix: typeof raw?.prefix === "string" && validPrefix(raw.prefix) ? raw.prefix : "",
    pr,
    // A save from before #4 has no `git`, and counts as a choice where it picked an author or a draft mode.
    // Every later save writes `git`, since "coauthor" is now the default any save carries.
    git: typeof raw?.git === "boolean" ? raw.git
      : ["me", "coauthor"].includes(author as string) || raw?.pull === "draft" || raw?.pull === "ready",
  };
}

/// The selected workspace's defaults as last read, or `null` with none.
export function readOrgDefaults(user?: string): PrDefaults | null {
  const raw = readLocalStorage<unknown>(orgKey(user), null);
  return raw ? { ...PR_DEFAULTS, ...readPrRows(raw) } : null;
}

/// What a member's pull requests follow: their overrides over the workspace's defaults.
export function effectivePr(prefs: AgentPreferences, org: PrDefaults | null): PrDefaults {
  return { ...PR_DEFAULTS, ...org, ...prefs.pr };
}

/// Whether any setting can wake a watching thread.
export const reacts = (pr: PrDefaults) => pr.human || pr.ci || pr.conflict || (pr.bots && pr.botList.length > 0);

/// Whether a Cloud thread's pull request starts as a draft: it does until the reader or their workspace picked
/// ready. Saving some other Git setting picks nothing here.
export const startsDraft = (prefs: AgentPreferences, org: PrDefaults | null) =>
  (prefs.pr.pull ?? org?.pull ?? "draft") === "draft";

/// The link a pull request body carries back to its thread. GitHub strips
/// custom schemes from links, so it goes through carbonhq.sh, which hands off to `carbon://`.
export const openLink = (sessionId: string) => `https://carbonhq.sh/open/session/${encodeURIComponent(sessionId)}`;

type Context = { org?: PrDefaults | null; commitOnly?: boolean; sessionId?: string; local?: boolean };

/// What the Commit and Create PR buttons and a first message ask of Git; nothing until the reader or their workspace chose.
export function gitInstructions(prefs: AgentPreferences, { org = null, commitOnly = false, sessionId, local = true }: Context = {}) {
  if (!prefs.git && !org) return "";
  const pr = effectivePr(prefs, org);
  const me = prefs.email ? `my configured Git name with the email ${prefs.email}` : "my configured Git identity";
  return [
    prefs.author === "coauthor" && `Author commits as ${me}, and credit Carbon with the trailer "Co-authored-by: ${CARBON_IDENTITY}" instead of any other agent's.`,
    prefs.author === "me" && `Author commits as ${me}, without any co-author trailer.`,
    prefs.author === "carbon-coauthor" && `Author commits as ${CARBON_IDENTITY} (pass --author), and credit me with a "Co-authored-by:" trailer using ${me}. Make that the only co-author trailer: add none for yourself or any other agent.`,
    prefs.author === "carbon" && `Author commits as ${CARBON_IDENTITY} (pass --author), without any co-author trailer.`,
    prefs.sign && "Sign commits with my configured Git key. If signing fails, stop and tell me.",
    !commitOnly && prefs.prefix && validPrefix(prefs.prefix) && `Prefix new branches you create with ${prefs.prefix}/.`,
    !commitOnly && (pr.pull === "draft" ? "Open pull requests as drafts unless I ask otherwise."
      : "Open pull requests ready for review unless I ask otherwise."),
    !commitOnly && pr.openLink && sessionId && `End each pull request body you write with the line "[Open in Carbon](${openLink(sessionId)})".`,
    !commitOnly && local && reacts(pr) && "After you open a pull request, run `carbon pr watch <number>` so Carbon wakes you when it needs you.",
  ].filter(Boolean).join(" ");
}

/// Your own instructions for `scope`: personal (kept out of Cloud unless allowed), this project's, and Git preferences.
/// Another server's thread (`server:`) takes the Git preferences alone.
export function personalInstructions(prefs: AgentPreferences, scope: string, sessionId?: string, org: PrDefaults | null = null) {
  const personal = !scope.startsWith("cloud:") || prefs.cloud;
  const git = personal && gitInstructions(prefs, { org, sessionId, local: !scope.startsWith("cloud:") });
  return [
    personal && !scope.startsWith("server:") && prefs.personal.trim(),
    prefs.projects[scope]?.trim(),
    git && "When asked to work with Git, follow these preferences. " + git,
  ].filter(Boolean).join("\n\n");
}

/// The first message of a new thread with its instructions appended. A Cloud task gets the workspace's and the
/// project's from the server, so only a local thread, whose checkout is `remote`, adds them here.
export function firstPrompt(message: string, user: string | undefined, scope: string, remote?: string | null, sessionId?: string) {
  if (!message.trim() || message.trimStart().startsWith("/")) return message;
  const shared = scope.startsWith("local:") ? sharedInstructions(user, remote) : [];
  const own = personalInstructions(readAgentPreferences(user), scope, sessionId, readOrgDefaults(user));
  const instructions = [...shared.map(text => text.trim()), own].filter(Boolean).join("\n\n");
  // Rust cuts a title at this heading (`title::typed`), so the two must match.
  return instructions ? message + "\n\n---\nMy Carbon instructions\n" + instructions : message;
}
