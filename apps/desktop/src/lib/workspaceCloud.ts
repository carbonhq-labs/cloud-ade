import { useEffect, useSyncExternalStore } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { selectBoard } from "@/lib/board/session";
import { selectSpaces, workspaceServer } from "@/lib/spaceSession";
import { invoke, listen, LOCAL } from "@/lib/transport";
import { IS_MAC } from "@/lib/platform";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { channel } from "@/lib/channel";
import type { PendingAsk } from "@/lib/transcript";

export type ProjectSetup = { projects: true; localPath: string; name?: string; repo?: string };
export const openCloudSettings = channel<"general" | "models" | "workspaceReviews" | "workspaceProjects" | "personalProfile" | "workspaceBilling" | "workspaceMembers" | ProjectSetup>();
export const openCloudTask = channel<string>();
export type Launch = { onboarding?: boolean; projects?: boolean; localPath?: string; machine?: string; kind?: "task" | "atom"; name?: string; repo?: string };
export const cloudDialog = channel<Launch>();
export const localOnlyBuild = import.meta.env.VITE_CARBON_LOCAL_ONLY === "1";
const endpoint = localOnlyBuild ? undefined : import.meta.env.VITE_CARBON_CLOUD_URL?.replace(/\/$/, "");
export const managedCloud = !!endpoint;
export type Person = { email?: string; id: string; name: string };
export type TaskLabels = { folders: string[]; tags: string[] };
export type Transcript = Resource & { name: string; updated: number };
export type CloudUpdate = {
  id: number; machine: string; kind: string; label: string; created: number; actor: string | null;
  alert: "completed" | "asking" | "failed" | null; unread: boolean;
};
export type CloudFeed = { unread: number; latest: CloudUpdate[]; cursor: number };
export type Resource = { labels?: TaskLabels; id: string; creator: string; audience: "private" | "specific" | "workspace"; users: string[] };
export type Project = Resource & { repo: string; name?: string; branch?: string; size?: string; instructions?: string; archived?: number; updated?: number; fileCount?: number; copyVersion?: string | null; setupVersion?: number | null };
export type Machine = Resource & {
  unread?: number;
  publishable?: boolean;
  /// The thread it runs, sent to its creator alone.
  session?: string;
  accessRevision?: number;
  handoff?: { grant: string; email?: string };
  pull?: { number: number; status: string };
  lastRan?: number;
  /// Never sent by the hosted Cloud.
  lease?: {
    heartbeat: number; activity: number; awakeUntil: number | null; reason: string | null;
    working: boolean; waiting: boolean; job: boolean; deadline: number | null;
  };
  harness: string; modelProvider: ModelProvider; needsKey: boolean; name: string; kind: "task" | "atom"; state: string; size: string; deadline: number | null; project: string | null;
};
export type Job = {
  id: string; command: string; started: number; deadline: number;
  state: "starting" | "running" | "cancelled" | "failed" | "succeeded" | "interrupted" | "timed_out";
  finished?: number | null; exitCode?: number | null; output?: string;
};
export type PendingPrompt = { id: string; text: string; state: "queued" | "uncertain" | "interrupted" };
export type ModelProvider = Provider | "chatgpt" | "claude_subscription" | "grok_subscription" | "pi_keys" | "antigravity" | "devin" | `route:${string}`;
export type Provider = "anthropic" | "openai" | "xai" | "mistral" | "vercel" | "github";
export type Catalog = {
  macLogins?: boolean;
  claudeSubscriptions?: boolean;
  /// Other agent sign-ins this service can save and run, by connection.
  agentLogins?: string[];
  sandbox?: { enrollment: boolean; checkout: boolean };
  hosted?: { enrollment: boolean; checkout: boolean; setup: boolean; membership?: boolean };
  privateTasks?: boolean;
  privateModels?: boolean;
  skillSync?: boolean;
  privateCheckouts?: boolean;
  workflows?: boolean;
  delivery?: boolean;
  apiAccess?: boolean;
  taskActivity?: boolean;
  activityReport?: boolean;
  /// `usage` takes `since` and answers earlier billing periods.
  usageHistory?: boolean;
  organizationBoard?: boolean;
  /// The workspace keeps Pages, slides, images, videos and canvases for everyone in it.
  spaces?: boolean;
  /// The workspace keeps its own issues. The machine service always does and never says so.
  issues?: boolean;
  boardHandle?: string;
  artifacts?: boolean; artifactCapture?: boolean;
  inspection?: boolean; portPreviews?: boolean; handoff?: boolean; delegation?: boolean;
  preview?: boolean; compute?: boolean; publishing?: boolean; lifecycle?: boolean; jobs?: boolean;
  projectSetup?: boolean; setupBuilds?: boolean; codeReviews?: boolean; checkoutReviews?: boolean; automationEvents?: boolean;
  agents: Record<string, Provider[]>;
  plans: { id: string; name: string; minutes: number; dollars: number; concurrentSandboxes?: number; startsPerMinute?: number }[];
  sizes: { id: string; ram: number; cpu: number; weight: number; plan?: string; available?: boolean }[];
  providers: string[]; local: boolean; demo: boolean;
};
/// A domain the workspace claims. `verified` is when DNS first proved it; `missing` is when a recheck first found the
/// record gone, and verification ends a week after that unless it returns.
export type Domain = { domain: string; host: string; type: "TXT"; value: string; created: number; verified: number | null;
  checked: number | null; missing: number | null };
export type Workspace = {
  modelSettings?: { routes: { pin: string; harness: string; model: string }[]; disabled: string[]; allowPersonal: boolean };
  feed?: CloudFeed;
  admin?: boolean; workflow?: { prefix: string; states: string[]; labels: string[] };
  /// Pull request defaults for every member; absent on a server older than #4.
  git?: Record<string, unknown>;
  /// Email domains and their DNS proof, sent to owners and admins alone.
  domains?: Domain[];
  /// What every Cloud task in the workspace starts with; owners and admins write it.
  instructions?: string;
  id: string; name: string; owner: boolean; plan: string | null; billing: boolean; portalAvailable?: boolean;
  verifiedUntil?: number;
  handoffs?: { id: string; grant: string; email: string }[];
  transcripts?: Transcript[];
  sources: { id: string; name: string; tracker: "linear" | "github" }[];
  defaultSharing: "private" | "workspace"; mySharing: "private" | "workspace" | "inherit";
  /// A small PNG, JPEG or WebP data URL the owner uploaded, or null for initials.
  logo?: string | null;
  /// Off means nothing in the workspace can be shared with named people only.
  privateWork?: boolean;
  /// The size new Cloud work starts on, or null until the owner picks one. Absent on a service from before it.
  machineSize?: string | null;
  invites: { email?: string; id: string; expires: number }[];
  period?: number; capacity?: { running: number; starts: number };
  /// The reader's own monthly Cloud limit, or null without one. `used` and `reserved` are seconds.
  limit?: { minutes: number; used: number; reserved: number } | null;
  /// A member's `used` seconds and `limit` minutes are sent to owners and admins alone.
  expires: number | null; used: number; reserved: number;
  members: (Person & { role?: string; joined?: number; email: string; owner: boolean; used?: number; limit?: number | null })[]; projects: Project[]; machines: Machine[];
};
export type Overview = Catalog & { versions: Partial<Record<ModelProvider, string>>; mac?: Provider[]; connections: Provider[]; user: Person; workspaces: Workspace[] };
export function hasPrivateWorkflows(overview?: Overview) {
  return !!overview?.hosted && overview.privateTasks === true && overview.workflows === true;
}
export function hasHostedDelivery(overview?: Overview) {
  return overview?.delivery === true && hasPrivateWorkflows(overview);
}
/// Whether the workspace keeps issues on this service.
export function hasIssues(overview: Overview) {
  return !(overview.hosted || overview.sandbox) || overview.issues === true;
}
export function isCloudConversation(m: Machine, overview?: Overview, workspace?: Workspace) {
  if (!overview?.privateTasks) return m.kind === "task";
  if (m.audience !== "private" || !m.project) return false;
  const own = m.creator === overview.user.id;
  const eligible = m.kind === "task" || (hasPrivateWorkflows(overview) && m.kind === "atom");
  if (!hasHostedDelivery(overview)) return own && eligible;
  const w = workspace ?? overview.workspaces.find(w => w.machines.some(item => item.id === m.id));
  // A member runs their own threads. An Atom's machine stays with the owner.
  if (own) return eligible && (w?.owner === true || (!!w?.plan && m.kind === "task"));
  return w?.owner === false && (w.verifiedUntil ?? 0) * 1000 > Date.now() && m.kind === "task" && !!m.handoff?.grant &&
    w.projects.some(p => p.id === m.project && p.audience === "private");
}
export function hasTaskAccess(w: Workspace, overview?: Overview) {
  return !!w.plan || (hasHostedDelivery(overview) && !w.owner && w.machines.some(m => isCloudConversation(m, overview, w)));
}
export function canPublish(catalog: Catalog) {
  return catalog.publishing === true && !catalog.preview && !catalog.local && !catalog.demo && catalog.compute !== false;
}
export type Chat = {
  spend?: import("@/components/cloud/CloudSpend").CloudUsage;
  pending?: boolean; stale?: boolean;
  working: boolean; messages: { role: string; text: string }[]; tasks: { id: string; title: string }[];
  queued?: { id: string; text: string }[]; asks?: PendingAsk[];
};
let token = "";
export const signedIn = () => !!token;

const changed = channel<void>();
type SignupStep = "plans" | "setup" | null;
let account: { overview?: Overview; selected: string; hasSession: boolean; signup: SignupStep } = {
  selected: "", hasSession: false, signup: null,
};
let restored = false;
let revision = 0;
let active = "";
let expiry: ReturnType<typeof setTimeout> | undefined;
const preference = (user: string) => "carbon.workspace." + endpoint + "." + user;
/// What this computer's store is known to hold. "dropped" from the moment a login must not come back, since removing it
/// can fail or finish late, until a new one is saved. Unset on a login saved before this was recorded.
const loginKey = "carbon.login." + endpoint;
/// Set until the account is known to have finished its setup, which a saved login alone can't say.
const setupKey = "carbon.account-setup." + endpoint;
const signupKey = (user: string) => "carbon.signup." + endpoint + "." + user;

function publish(overview?: Overview, selected = "", signup = account.signup) {
  if (overview) {
    const key = signupKey(overview.user.id);
    if (!account.overview && !signup) signup = readLocalStorage<SignupStep>(key, null);
    if (!overview.sandbox && !overview.hosted && signup === "plans" && overview.workspaces.some(w => w.plan)) signup = "setup";
    if (signup && (!account.overview || signup !== account.signup)) writeLocalStorage(key, signup);
    writeLocalStorage(setupKey, !!signup);
  }
  account = { overview, selected, hasSession: signedIn(), signup };
  syncBoard();
  syncSpaces();
  changed.emit();
  clearTimeout(expiry);
  if (!overview) return;
  const deadline = (w: Workspace) => (w.verifiedUntil ?? w.expires ?? 0) * 1000;
  const virtual = (w: Workspace) => hasHostedDelivery(overview) && w.owner === false;
  const deadlines = overview.workspaces.flatMap(w => (w.plan || virtual(w)) && deadline(w) ? [deadline(w)] : []);
  if (!deadlines.length) return;
  const delay = Math.min(...deadlines) - Date.now();
  expiry = setTimeout(() => {
    const current = account.overview;
    if (!current) return;
    const workspaces = current.workspaces.filter(w => !virtual(w) || deadline(w) > Date.now())
      .map(w => w.plan && deadline(w) && deadline(w) <= Date.now()
        ? { ...w, plan: null, feed: undefined, members: [], projects: [], machines: [], transcripts: [], invites: [], sources: [] } : w);
    publish({ ...current, workspaces }, account.selected);
    if (!workspaces.some(w => w.plan) && !current.local) {
      active = "";
      void macConnection(null).catch(() => {});
    }
  }, Math.max(0, Math.min(delay, 2147483647)));
}

export function advanceSignup(step: "setup" | null) {
  if (!account.overview || !account.signup) return;
  writeLocalStorage(signupKey(account.overview.user.id), step);
  writeLocalStorage(setupKey, !!step);
  account = { ...account, signup: step };
  changed.emit();
}

export function selectWorkspace(id: string) {
  const overview = account.overview;
  if (overview && id) writeLocalStorage(preference(overview.user.id), id);
  account = { ...account, selected: id };
  syncBoard();
  syncSpaces();
  changed.emit();
}

function currentWorkspace({ overview, selected }: typeof account, billing = false) {
  if ((overview?.sandbox || overview?.hosted) && !billing) return;
  return overview?.workspaces.find(item => item.id === selected)
    ?? overview?.workspaces.find(item => item.plan) ?? overview?.workspaces[0];
}

export function hasWorkspace(user: string, workspace: string) {
  const { overview } = account;
  return !overview?.sandbox && !overview?.hosted && overview?.user.id === user && overview.workspaces.some(w => w.id === workspace && !!w.plan);
}

export function activeCloudWorkspace(user: string) {
  return account.overview?.user.id === user ? currentWorkspace(account) : undefined;
}

/// The workspace project a local checkout belongs to, matched on its GitHub remote (`github.com/owner/repo`), or
/// `undefined` when none or several match.
export function linkedProject(w: Workspace, remote: string | null | undefined) {
  const repo = remote?.startsWith("github.com/") ? remote.slice(11).toLowerCase() : undefined;
  const matches = repo ? w.projects.filter(p => !p.archived && p.repo.toLowerCase() === repo) : [];
  return matches.length === 1 ? matches[0] : undefined;
}

/// The selected workspace's instructions and its project's for this checkout — what a Cloud task there starts with,
/// so a local thread starts with them too.
export function sharedInstructions(user: string | undefined, remote: string | null | undefined) {
  if (!user || account.overview?.user.id !== user) return [];
  const w = currentWorkspace(account, true);
  if (!w?.plan) return [];
  return [w.instructions ?? "", linkedProject(w, remote)?.instructions ?? ""];
}

export function hasModelConnection(overview: Overview) {
  return Object.values(overview.agents).some(ids => ids.some(id => overview.connections.includes(id)));
}

export function useCloudAccount(scope: boolean | "tasks" = false) {
  const snapshot = useSyncExternalStore(changed.subscribe, () => account);
  const { overview } = snapshot;
  let w = currentWorkspace(snapshot, scope === true || (scope === "tasks" && !!overview?.privateTasks));
  if (scope === "tasks" && hasHostedDelivery(overview) && w && !hasTaskAccess(w, overview)) {
    w = overview?.workspaces.find(item => hasTaskAccess(item, overview)) ?? w;
  }
  const plan = overview?.plans.find(item => item.id === w?.plan);
  const ready = !!plan && !!overview && overview.compute !== false && hasModelConnection(overview);
  return { overview, w, hasSession: snapshot.hasSession, signup: overview ? snapshot.signup : null, plan, ready };
}

/// Whether the login came off this computer, for an account that finished its setup, rather than from signing in just now.
export function useSavedLogin() {
  return useSyncExternalStore(changed.subscribe, () => restored);
}

export function useCloudPlan() {
  const { overview } = useCloudAccount();
  return !overview?.sandbox && !overview?.hosted && !!overview?.workspaces.some(w => w.plan);
}

function syncBoard(force = false) {
  if (!managedCloud || !("__TAURI_INTERNALS__" in window)) return;
  const { overview } = account;
  if (!overview && account.hasSession) return;
  const w = currentWorkspace(account, true);
  const member = overview?.user.id;
  const workspace = overview?.organizationBoard && w?.plan ? w.id : null;
  const scope = workspace ? workspace + ":" + member : "";
  const args = workspace ? { workspace, member, token, handle: overview?.boardHandle } : { workspace: null };
  selectBoard(scope, () => invoke<void>("board_session", args, LOCAL), force);
}

/// `person` is what others in it see this member as.
type SpacesWorkspace = { id: string; name: string; member: string; person?: string };
/// The workspace Spaces last opened, so its copies here still open while Cloud can't be reached.
const spacesKey = "carbon.spaces." + endpoint;
let spaces: SpacesWorkspace | null = null;

function syncSpaces(force = false) {
  const { overview, hasSession } = account;
  const before = readLocalStorage<SpacesWorkspace | null>(spacesKey, null);
  const w = currentWorkspace(account, true);
  const next = !hasSession ? null : !overview ? before
    : overview.spaces && w?.plan ? { id: w.id, name: w.name, member: overview.user.id, person: overview.user.name } : null;
  if (next?.id !== spaces?.id || next?.name !== spaces?.name || next?.member !== spaces?.member || next?.person !== spaces?.person) spaces = next;
  if (next && overview) {
    // Edits waiting to be sent belong to the person who made them.
    if (before && before.member !== next.member) dropWorkspaceDrafts();
    writeLocalStorage(spacesKey, next);
  }
  if (!managedCloud || !("__TAURI_INTERNALS__" in window)) return;
  const args = next ? { workspace: next.id, member: next.member, name: next.person ?? "", token } : { workspace: null };
  selectSpaces(next ? [next.id, next.member, next.person, token].join(":") : "", () => invoke<void>("space_session", args, LOCAL), force);
}

function dropWorkspaceDrafts() {
  const drafts = Object.keys(localStorage).filter(key => key.startsWith("ade.pageDraft." + workspaceServer("")));
  for (const key of drafts) localStorage.removeItem(key);
}

/// The workspace whose shared items Spaces can show, or null while there is none.
export function useSpacesWorkspace() {
  const found = useSyncExternalStore(changed.subscribe, () => spaces);
  return found && { ...found, server: workspaceServer(found.id) };
}

export function useCloudSync() {
  useEffect(() => {
    if (!managedCloud) return;
    function refresh() {
      if (signedIn()) void loadOverview().catch(() => {});
    }
    refresh();
    const connected = "__TAURI_INTERNALS__" in window && listen("live_state", ({ server }) => {
      if (server !== LOCAL) return;
      syncBoard(true);
      syncSpaces(true);
    });
    const timer = setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      if (connected) void connected.then(off => off(), () => {});
    };
  }, []);
}

async function setSession(value: string, source: "login" | "restore" | "signup" = "login") {
  token = value;
  if (value && source !== "restore") writeLocalStorage(setupKey, true);
  restored = source === "restore" && !readLocalStorage(setupKey, false);
  revision++;
  active = "";
  publish(undefined, "", value && source === "signup" ? "plans" : null);
  // What the workspace shared leaves this computer with the login.
  if (!value && managedCloud && nativeDesktop) void invoke("space_session", { forget: true }, LOCAL).catch(() => {});
  if (source !== "restore" && nativeDesktop && endpoint) await saveLogin(value);
}

async function saveLogin(value: string) {
  const before = readLocalStorage<"kept" | "dropped" | null>(loginKey, null);
  writeLocalStorage(loginKey, "dropped");
  try {
    await invoke("cloud_session", { endpoint, write: true, token: value || null }, LOCAL);
  } catch {
    if (!value && before !== "dropped") throw new Error("Couldn’t remove the saved login from this computer.");
    return;
  }
  if (value && value === token) writeLocalStorage(loginKey, "kept");
}

export async function restoreCloudSession() {
  if (!nativeDesktop || !endpoint || token) return;
  if (readLocalStorage(loginKey, null) === "dropped") {
    // One may be left from a removal that failed. Nothing waits on this, and a new sign-in replaces it.
    void invoke("cloud_session", { endpoint, write: true, token: null }, LOCAL).catch(() => {});
    return;
  }
  const previous = revision;
  const saved = await invoke<string | null>("cloud_session", { endpoint, write: false, token: null }, LOCAL).catch(() => null);
  if (saved && previous === revision) await setSession(saved, "restore");
}

export async function loadOverview() {
  const session = token;
  const n = ++revision;
  const overview = await request<Overview>("overview", {});
  if (!session || session !== token) throw new Error("Sign in again.");
  if (!overview.user?.id) throw new Error("Couldn’t verify your account.");
  if (n !== revision) return overview;
  if (!overview.local && nativeMac && (overview.compute !== false || overview.hosted?.setup)) {
    const owner = overview.workspaces.some(w => w.plan) ? overview.user.id : null;
    const version = JSON.stringify([owner, overview.versions]);
    overview.mac = active === version ? account.overview?.mac : await macConnection(owner, overview.versions);
    if (n !== revision) return overview;
    active = version;
  }
  const id = account.selected || readLocalStorage(preference(overview.user.id), "");
  publish(overview, overview.workspaces.some(w => w.id === id) ? id : "");
  return overview;
}

function hostedOrigin() {
  if (!endpoint || new URL(endpoint).origin !== endpoint) return false;
  return endpoint.startsWith("https://") || (import.meta.env.DEV &&
    /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(endpoint));
}

export function hostedHandoff(url: string) {
  return !!endpoint && hostedOrigin() && typeof url === "string" && url.startsWith(endpoint) &&
    /^\/handoff\/[\w-]{43}$/.test(url.slice(endpoint.length));
}

export function canProvision(overview: Overview, workspace: string, repo?: string) {
  const latest = account.overview;
  const w = currentWorkspace(account, true);
  return latest?.hosted?.setup && latest.user.id === overview.user.id && w?.id === workspace && !!w.plan &&
    latest.versions.anthropic === overview.versions.anthropic && latest.versions.github === overview.versions.github &&
    (repo === undefined ? !w.projects.some(p => !p.archived) :
      !!latest.privateTasks && !!latest.macLogins && !!latest.versions.github &&
      !w.projects.some(p => p.creator === latest.user.id && p.repo.toLowerCase() === repo.toLowerCase()));
}

export async function request<T>(path: string, data?: object, bearer = token, previewCode?: string): Promise<T> {
  if (!endpoint || !/^(https:\/\/[^/]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/.test(endpoint)) {
    throw new Error("Use an HTTPS or local Carbon Cloud address.");
  }
  const response = await fetch(endpoint + "/" + path, {
    method: data ? "POST" : "GET",
    credentials: "omit", redirect: "error",
    headers: { ...(previewCode && { "X-Carbon-Preview": previewCode }), ...(data && { "Content-Type": "application/json" }), ...(bearer && { Authorization: "Bearer " + bearer }) },
    body: data ? JSON.stringify(data) : undefined,
  });
  if (response.status === 401 && bearer && bearer === token) {
    await Promise.all([setSession(""), macConnection(null)]);
  }
  const result = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(result.message || "Couldn’t reach Carbon Cloud."), { status: response.status });
  }
  if ((path === "plans" || path === "overview") && result.hosted && !hostedOrigin()) {
    throw new Error("Use an HTTPS address for hosted Carbon Cloud.");
  }
  if (path === "api/auth/sign-up/email" || path === "api/auth/sign-in/email") {
    await setSession(response.headers.get("set-auth-token") ?? "", path === "api/auth/sign-up/email" ? "signup" : "login");
    if (!token) throw new Error("No sign-in token returned.");
  }
  return result;
}

export async function signInAfterVerification(email: string, password: string) {
  await request("api/auth/sign-in/email", { email, password });
  publish(undefined, "", "plans");
}

/// A machine on the reader's own sign-in or keys. It stays private to them.
export const usesOwnLogin = (machine: Machine) => usesSubscription(machine) || machine.modelProvider === "pi_keys";
export const usesSubscription = (machine: Machine) =>
  ["chatgpt", "claude_subscription", "grok_subscription", "antigravity", "devin"].includes(machine.modelProvider);

const nativeDesktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
export const nativeMac = IS_MAC && nativeDesktop;
export async function macConnection(owner: string | null, versions: Overview["versions"] = {}, provider?: Provider, key?: string) {
  if (nativeMac) return invoke<Provider[]>("mac_provider_connection", { owner, versions, provider: provider ?? null, key: key ?? null }, LOCAL);
}

export const githubApp = nativeMac && import.meta.env.VITE_CARBON_GITHUB_APP_CLIENT_ID;
export type DeviceLogin = { device_code: string; user_code: string; interval: number; expires_in: number };

export async function githubDevice() {
  const grant = await invoke<DeviceLogin>("github_device_login", { clientId: githubApp, device: null }, LOCAL);
  if (!grant.device_code || !grant.user_code) throw new Error("Enable device sign-in for the Carbon GitHub App.");
  return grant;
}

export function checkDevice(device: string) {
  return invoke<{ access_token?: string; error?: string }>("github_device_login", { clientId: githubApp, device }, LOCAL);
}

export async function signOut() {
  const previous = token;
  if (!previous) return;
  await Promise.all([
    setSession(""),
    macConnection(null),
    request("api/auth/sign-out", {}, previous).catch(() => {
      throw new Error("You’re logged out on this device. Carbon couldn’t confirm that the Cloud session ended.");
    }),
  ]);
}

export function external(url: string) {
  if ("__TAURI_INTERNALS__" in window) return openUrl(url);
  window.open(url, "_blank", "noopener,noreferrer");
}

export async function socialLogin(provider: string) {
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  await external(endpoint + "/login/" + provider + "/" + challenge);
  return async (code: string) => {
    const result = await request<{ token: string; newAccount?: boolean }>("login/exchange/" + encodeURIComponent(code.trim()), {}, verifier);
    await setSession(result.token, result.newAccount ? "signup" : "login");
  };
}

export function transferScope(user: string, workspace: string) {
  return JSON.stringify([endpoint, user, workspace]);
}

export function currentTransferScope() {
  const w = currentWorkspace(account, true);
  return w?.modelSettings && account.overview && transferScope(account.overview.user.id, w.id);
}

export async function transferThread<T>(scope: string, action: object, grant?: string): Promise<T> {
  const w = currentWorkspace(account, true);
  if (!w || scope !== currentTransferScope()) throw new Error("Open this workspace in Carbon Cloud first.");
  let ticket: string;
  const deadline = Date.now() + 125_000;
  for (;;) {
    try {
      ({ ticket } = await request<{ ticket: string }>("onboarding/setup", { workspace: w.id, models: true }));
      break;
    } catch (error) {
      if (!grant || (error as { status?: number }).status !== 429 ||
          Date.now() >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, 5000));
      if (scope !== currentTransferScope() || grant !== await invoke("session_import_access", { scope }, LOCAL))
        throw new Error("Session access changed.");
    }
  }
  if (scope !== currentTransferScope()) throw new Error("Workspace changed.");
  if ("method" in action && action.method === "import" &&
      (!grant || grant !== await invoke("session_import_access", { scope }, LOCAL))) throw new Error("Session access changed.");
  if (scope !== currentTransferScope()) throw new Error("Workspace changed.");
  const result = await request<T>("provision", { models: { op: "threads", ...action } }, ticket);
  if (scope !== currentTransferScope()) throw new Error("Workspace changed.");
  return result;
}
