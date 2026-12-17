import { readLocalStorage } from "@/hooks/useLocalStorage";
import { sharedInstructions } from "@/lib/workspaceCloud";

export type AgentPreferences = {
  personal: string;
  projects: Record<string, string>;
  cloud: boolean;
  author: "default" | "me" | "coauthor";
  sign: boolean;
  prefix: string;
  pull: "default" | "draft" | "ready";
};

export const agentKey = (user?: string) =>
  "carbon.agentPreferences." + JSON.stringify([import.meta.env.VITE_CARBON_CLOUD_URL, user]);
export const cloudScope = (workspace: string, project: string) => "cloud:" + JSON.stringify([workspace, project]);
export const validPrefix = (value: string) => !value || /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value);

export function readAgentPreferences(user?: string): AgentPreferences {
  const raw = readLocalStorage<Partial<AgentPreferences> | null>(agentKey(user), null);
  const projects = raw?.projects;
  return {
    personal: typeof raw?.personal === "string" ? raw.personal : "",
    projects: projects && typeof projects === "object" ? Object.fromEntries(
      Object.entries(projects).filter(([, text]) => typeof text === "string"),
    ) : {},
    cloud: raw?.cloud === true,
    author: raw?.author === "me" || raw?.author === "coauthor" ? raw.author : "default",
    sign: raw?.sign === true,
    prefix: typeof raw?.prefix === "string" && validPrefix(raw.prefix) ? raw.prefix : "",
    pull: raw?.pull === "draft" || raw?.pull === "ready" ? raw.pull : "default",
  };
}

export function gitInstructions(prefs: AgentPreferences, commitOnly = false) {
  return [
    prefs.author === "me" && "Use my configured Git identity as the sole author, without a co-author trailer.",
    prefs.author === "coauthor" && "Use my configured Git identity and credit the agent as co-author if it has a configured identity.",
    prefs.sign && "Sign commits with my configured Git key. If signing fails, stop and tell me.",
    !commitOnly && prefs.prefix && validPrefix(prefs.prefix) && `Prefix new branches you create with ${prefs.prefix}/.`,
    !commitOnly && prefs.pull === "draft" && "Open pull requests as drafts unless I ask otherwise.",
    !commitOnly && prefs.pull === "ready" && "Open pull requests ready for review unless I ask otherwise.",
  ].filter(Boolean).join(" ");
}

/// Your own instructions for `scope`: personal (kept out of Cloud unless allowed), this project's, and Git preferences.
export function personalInstructions(prefs: AgentPreferences, scope: string) {
  const personal = !scope.startsWith("cloud:") || prefs.cloud;
  const git = personal && gitInstructions(prefs);
  return [
    personal && prefs.personal.trim(),
    prefs.projects[scope]?.trim(),
    git && "When asked to work with Git, follow these preferences. " + git,
  ].filter(Boolean).join("\n\n");
}

/// The first message of a new thread with its instructions appended. A Cloud task gets the workspace's and the
/// project's from the server, so only a local thread, whose checkout is `remote`, adds them here.
export function firstPrompt(message: string, user: string | undefined, scope: string, remote?: string | null) {
  if (!message.trim() || message.trimStart().startsWith("/")) return message;
  const shared = scope.startsWith("cloud:") ? [] : sharedInstructions(user, remote);
  const instructions = [...shared.map(text => text.trim()), personalInstructions(readAgentPreferences(user), scope)]
    .filter(Boolean).join("\n\n");
  return instructions ? message + "\n\n---\nMy Carbon instructions\n" + instructions : message;
}
