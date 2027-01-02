import { dateFormatter, displayLocale, translate } from "@/lib/i18n";
import { savedSignIns } from "./cloudAccounts";
import { useSyncExternalStore } from "react";
import type { Atom } from "@/components/atoms/types";
import { pendingCloudSkills } from "@/hooks/useSkillSync";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { channel } from "./channel";
import { PROVISIONAL_PREFIX } from "./provisional";
import { shorten } from "./shorten";
import { canLaunchOnSize, defaultSize, sizeAllowed, type Checkout } from "./taskOptions";
import { automaticMove } from "./threadMoves";
import { invoke, LOCAL, noteSession, qualify, serverOfPath, type ServerId } from "./transport";
import {
  hasHostedDelivery, isCloudConversation, loadOverview, nativeMac, request, transferScope,
  type Chat, type Machine, type Overview, type Workspace,
} from "./workspaceCloud";
import type { AgentEvent, Harness, Project, SessionIndexItem } from "@/types/events";

/// A thread on Carbon Cloud is an ordinary thread whose server is a machine
/// Carbon runs. This module is all that differs: which threads there are,
/// starting and waking their machines, and what a sleeping one still shows.

const endpoint = import.meta.env.VITE_CARBON_CLOUD_URL?.replace(/\/$/, "");
export const CLOUD_FOLDER = "/home/user/project";

/// `project` is empty for an Atom, which belongs to none.
type Link = { server: ServerId; workspace: string; project: string; task: string | null; running: boolean };
export type CloudThread = Link & { task: string; machine: Machine; repo: string; branch: string | null };

export const cloudServer = (session: string): ServerId => "cloud-" + session;
const sessionOf = (server: ServerId) => server.slice(6);

/// The reader's own tasks. A teammate's, an Atom's and any on a service too old
/// to say which session a machine runs keep the screen they have.
export function isOwnThread(m: Machine, overview: Overview | undefined, w: Workspace) {
  return nativeMac && !!m.session && m.kind === "task" && m.creator === overview?.user.id &&
    hasHostedDelivery(overview) && isCloudConversation(m, overview, w);
}

/// The reader's own task still being made. The thread that asked for it is already on screen.
export function isOwnStart(m: Machine, overview: Overview | undefined, w: Workspace) {
  return m.state === "starting" && !m.session && isOwnThread({ ...m, session: m.id }, overview, w);
}

export function ownThreads(overview: Overview | undefined): CloudThread[] {
  return (overview?.workspaces ?? []).flatMap(w => w.machines.filter(m => isOwnThread(m, overview, w)).map(m => {
    const project = w.projects.find(p => p.id === m.project);
    return { server: cloudServer(m.session!), workspace: w.id, project: m.project!, task: m.id, running: m.state === "running",
      machine: m, repo: project?.repo ?? "", branch: project?.branch ?? null };
  }));
}

/// The reader's own Atoms on Cloud, each on a machine of its own that carries
/// no project. An older one made for a project keeps the screen it has.
export function ownAtoms(overview: Overview | undefined): CloudThread[] {
  if (!nativeMac || !hasHostedDelivery(overview)) return [];
  return (overview?.workspaces ?? []).flatMap(w => w.machines
    .filter(m => m.kind === "atom" && !m.project && !!m.session && m.audience === "private" && w.owner && m.creator === overview?.user.id)
    .map(m => ({ server: cloudServer(m.session!), workspace: w.id, project: "", task: m.id, running: m.state === "running",
      machine: m, repo: "", branch: null })));
}

/// What an Atom on Cloud is drawn as until this Mac has read it from its machine.
export type AtomSketch = Pick<Atom, "name" | "look" | "harness">;
export type CloudAtom = { server: ServerId; placeholder: Atom | null };
/// Threads whose machine is still being made, which the account cannot list yet.
const starting = new Map<ServerId, Link & { repo: string; atom?: AtomSketch; since: number }>();
/// Threads being deleted, off the list before the account says so.
const deleting = new Set<ServerId>();
let latest: Overview | undefined;
let threads: CloudThread[] = [];
let atoms: CloudThread[] = [];
let cloudAtoms: CloudAtom[] = [];
let syncing: Promise<unknown> = Promise.resolve();
const changed = channel<void>();

const hosted = (server: ServerId) => threads.find(t => t.server === server) ?? atoms.find(t => t.server === server);
/// Whether Cloud runs this machine for one thread, or one Atom, of the reader's.
export const isHostedThread = (server: ServerId) => starting.has(server) || !!hosted(server);
/// Whether the account lists an Atom's machine, so it was made.
export const cloudAtomMade = (server: ServerId) => atoms.some(t => t.server === server);
export const isCloudAtom = (server: ServerId) => !!starting.get(server)?.atom || atoms.some(t => t.server === server);
/// Whether deleting this session means deleting its machine, rather than one
/// of the other sessions that ran there.
export const isMachinesThread = (session: string, server: ServerId) => cloudServer(session) === server && isHostedThread(server) && !isCloudAtom(server);
export const useCloudThreads = () => useSyncExternalStore(changed.subscribe, () => threads);
export const useCloudAtoms = () => useSyncExternalStore(changed.subscribe, () => cloudAtoms);

const lastActive = (machine: Machine) => machine.lease?.activity ?? machine.lastRan;

function placeholder(server: ServerId, { name, look, harness }: AtomSketch, created: number): Atom {
  const id = sessionOf(server);
  return { id, name, role: "", look, harness, sessionId: id, folder: qualify(`/home/user/.carbon/atoms/${id}`, server),
    template: null, created: new Date(created * 1000).toISOString(), routines: [], favorite: false };
}

/// Machines made for an Atom still on its way there, so it is not drawn twice.
/// A move cut short by a quit is still on its way.
export const ATOM_MOVES = "carbon.atomMoves";
const arriving = new Set<ServerId>(Object.values(readLocalStorage<Record<string, { kind: string; to: ServerId }>>(ATOM_MOVES, {}))
  .filter(p => p.kind === "move").map(p => p.to));
export function hideCloudAtom(server: ServerId, hide: boolean) {
  if (hide) arriving.add(server);
  else if (!arriving.delete(server)) return;
  announceAtoms();
}

function announceAtoms() {
  const next = [
    ...atoms.map(({ server, machine }) => ({ server, placeholder: arriving.has(server) ? null : placeholder(server,
      { name: machine.name, look: "carbon-blue", harness: machine.harness as Harness, ...starting.get(server)?.atom }, lastActive(machine) ?? starting.get(server)?.since ?? 0) })),
    ...[...starting].flatMap(([server, { atom, since }]) => atom && !atoms.some(a => a.server === server) ? [{ server, placeholder: placeholder(server, atom, since) }] : []),
  ];
  if (JSON.stringify(next) === JSON.stringify(cloudAtoms)) return;
  cloudAtoms = next;
  changed.emit();
}

/// Brings the app's connections in line with the account's threads, one at a
/// time, so an older list can never land after a newer one.
export function syncCloudThreads(overview: Overview | undefined) {
  latest = overview;
  const next = ownThreads(overview).filter(t => !deleting.has(t.server));
  if (JSON.stringify(next) !== JSON.stringify(threads)) {
    threads = next;
    changed.emit();
  }
  atoms = ownAtoms(overview).filter(t => !deleting.has(t.server));
  announceAtoms();
  for (const { server } of [...next, ...atoms]) {
    starting.delete(server);
    noteSession(sessionOf(server), server);
  }
  return push();
}

function push() {
  const list = [...threads, ...atoms, ...starting.values()]
    .map(({ server, workspace, project, task, running }) => ({ server, workspace, project, task, running }));
  syncing = syncing.catch(() => {}).then(() => invoke("sync_cloud_threads", { threads: list }, LOCAL));
  return syncing;
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

type Receipt = {
  state: "queued" | "claimed" | "succeeded" | "failed" | "expired";
  status: number | null; taskId?: string | null; login?: unknown;
};

/// Follows a request until it settles. A dropped connection is asked again,
/// since the work goes on without it.
async function settled(read: () => Promise<Receipt>, each?: (receipt: Receipt) => Promise<void>) {
  for (let missed = 0; ;) {
    let receipt: Receipt | undefined;
    try {
      receipt = await read();
      missed = 0;
    } catch (e) {
      const status = (e as { status?: number }).status;
      if ((status && status < 500 && status !== 429) || ++missed > 20) throw e;
    }
    if (receipt && !["queued", "claimed"].includes(receipt.state)) return receipt;
    if (receipt) await each?.(receipt);
    await pause(1500);
  }
}

const limitDay = dateFormatter("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });

/// Why the reader's own monthly limit refuses a start, or null where it does not. The worker's refusal carries a
/// status alone, so this says in the app what the service says when it can answer at once.
function limitRefusal(overview: Overview | undefined, workspace: string) {
  const w = overview?.workspaces.find(w => w.id === workspace);
  // A start needs a minute at its machine's rate. One with more than that left was refused for something else.
  const heaviest = Math.max(1, ...overview?.sizes.map(s => s.weight) ?? []);
  if (!w?.limit || !w.expires || w.limit.minutes * 60 - w.limit.reserved >= 60 * heaviest) return null;
  const { minutes, used } = w.limit;
  const values = [minutes.toLocaleString(displayLocale("en-US")), limitDay(w.expires * 1000)];
  return used >= minutes * 60 ? translate("You have used your {{0}} Cloud minutes for this month. They reset on {{1}}.", ...values)
    : translate("Your running threads hold the rest of your {{0}} Cloud minutes for this month. Stop one, or wait until {{1}}.", ...values);
}

async function refusal({ status }: Receipt, fallback: string, workspace: string) {
  const limit = status === 402 && limitRefusal(await loadOverview().catch(() => latest), workspace);
  return new Error(limit || (status === 402 || status === 403 ? "Cloud refused this. Check your plan and connections in Settings." :
    status === 424 ? "Cloud has no key for this model. Add one in pi and save it again in Settings → Models, or pick another model." :
    status === 408 ? "Claude couldn’t be connected on the Cloud machine. Try again." :
    status === 429 ? "All your Cloud machines are busy. Try again shortly." : fallback));
}

/// What a start agrees to, read once so the machine runs on what was on screen.
export type CloudTerms = {
  overview: Overview; workspace: string; project: string; repo: string; branch: string | null; body: object; claude: string | null;
  move?: { returnToDevice: boolean };
  /// The one model an organization's connection serves, which the agent must run on.
  model?: string;
};

/// The terms for a start, or the one sentence saying what is missing.
export function cloudTerms(overview: Overview, w: Workspace, projectId: string, sizeId: string | undefined, harness: string, model?: string | null): CloudTerms | string {
  const project = w.projects.find(p => p.id === projectId);
  if (!project || !w.plan || project.creator !== overview.user.id || project.audience !== "private") return translate("Choose your own Cloud project.");
  return terms(overview, w, project, sizeId, harness, model);
}

/// The same for an Atom, which has a machine but no project.
export function atomTerms(overview: Overview | undefined, w: Workspace | undefined, harness: string): CloudTerms | string {
  if (!w?.owner || !w.plan || !hasHostedDelivery(overview)) return translate("Choose a Cloud plan in Settings to use Cloud.");
  return terms(overview!, w, undefined, undefined, harness);
}

/// Which saved sign-in runs this agent. pi has two, and the model says which.
function signInFor(overview: Overview, harness: string, model?: string | null) {
  const saved = savedSignIns(overview).filter(s => s.harness === harness);
  return saved.find(s => s.agent === "pi_grok" && model?.startsWith("xai/")) ?? saved[0];
}

function terms(overview: Overview, w: Workspace, project: Workspace["projects"][number] | undefined, sizeId: string | undefined, harness: string, wanted?: string | null): CloudTerms | string {
  const sizes = overview.sizes.filter(s => sizeAllowed(w, s));
  const size = sizeId ? sizes.find(s => s.id === sizeId) : defaultSize(sizes, w, project);
  if (sizeId && !size && canLaunchOnSize(overview, sizes[0])) return translate("This machine size is unavailable. Choose another in Task options.");
  if (!canLaunchOnSize(overview, size)) return translate("Cloud machines are unavailable right now.");
  const { versions } = overview;
  const personal = w.modelSettings?.allowPersonal !== false;
  const signIn = personal ? signInFor(overview, harness, wanted) : undefined;
  const agent = signIn ? signIn.agent : personal && harness === "claude_code" && versions.anthropic ? undefined : null;
  const route = agent === null ? w.modelSettings?.routes.find(r => r.harness === harness) : undefined;
  if (agent === null && !route) return translate("Connect this agent in Settings → Models to use it on Cloud.");
  if (agent === "pi" && wanted && !/^(anthropic|openai|xai)\//.test(wanted)) return translate("Cloud runs pi on Anthropic, OpenAI and xAI models. Choose one of those.");
  if (agent === "pi_grok" && wanted && !wanted.startsWith("xai/")) return translate("Choose a Grok model, or save your pi keys for Cloud in Settings → Models.");
  if (!versions.github) return translate("Connect GitHub in Settings → Models to use Cloud.");
  const model = route?.pin ?? signIn?.version ?? versions.anthropic;
  const move = project && w.modelSettings ? automaticMove(transferScope(overview.user.id, w.id)) : undefined;
  return { overview, workspace: w.id, project: project?.id ?? "", repo: project?.repo ?? "", branch: project?.branch ?? null,
    claude: agent === "claude_subscription" ? model! : null,
    model: route?.model, move, body: { size: size!.id, move, ...(!project && { kind: "atom" }),
      ...((route || agent) && { agent: route?.pin ?? agent }), ...(route && project && { model: route.model }),
      consent: { model, github: versions.github, weight: size!.weight, setup: project?.setupVersion ?? 0,
        copy: project?.copyVersion ?? null, branch: project?.branch ?? "" } } };
}

export type CloudStart = {
  terms: CloudTerms; prompt: string; model?: string; effort?: string; checkouts?: Checkout[];
  /// The saved local thread this one carries on from. It then waits for its next message.
  source?: { id: string; version: string };
  /// Makes a machine for an Atom, which the app then puts there.
  atom?: AtomSketch;
};

/// Lists the thread's server before its machine exists, so the thread can be
/// drawn there at once.
export function reserveCloudThread(session: string, { terms, atom }: Pick<CloudStart, "terms" | "atom">) {
  const server = cloudServer(session);
  starting.set(server, { server, workspace: terms.workspace, project: terms.project, repo: terms.repo, task: null, running: false, atom, since: Math.floor(Date.now() / 1000) });
  if (atom) announceAtoms();
  return push();
}

export function releaseCloudThread(session: string) {
  if (!starting.delete(cloudServer(session))) return;
  announceAtoms();
  void push().catch(console.error);
}

/// Makes the machine, starts the agent on the prompt and connects to it.
export async function startCloudThread(session: string, { terms, prompt, model, effort, checkouts, source }: CloudStart) {
  const { overview, workspace, project, claude, body } = terms;
  const owner = overview.user.id;
  if (claude && !await invoke<string | null>("hosted_claude_label", { endpoint, owner, version: claude }, LOCAL).catch(() => null)) {
    throw new Error("Reconnect Claude in Settings → Models, then try again.");
  }
  if (overview.skillSync) await pendingCloudSkills(workspace);
  const scope = { workspace, project, requestId: session };
  try {
    await request("desktop/create", { ...scope, prompt, ...body, ...(checkouts && { checkouts }),
      ...(source && { move: { returnToDevice: false, ...terms.move, source, idle: true } }),
      ...(overview.privateModels && model && !("model" in body) && { model, effort }) });
  } catch (e) {
    const status = (e as { status?: number }).status;
    // Without an answer it may still have landed; its receipt says.
    if (status && status < 500) throw e;
  }
  const receipt = await settled(() => request<Receipt>("desktop/receipt", scope), async r => {
    if (r.login && r.state === "claimed" && claude) await invoke("deliver_hosted_claude", { endpoint, owner, workspace, project, requestId: session }, LOCAL);
  });
  if (receipt.state !== "succeeded") throw await refusal(receipt, source && receipt.status === 409
    ? "Cloud couldn’t open this thread’s work. Push its commits, then try again." : "The Cloud machine couldn’t start. Try again.", workspace);
  await syncCloudThreads(await loadOverview());
  await invoke("wake_server", { server: cloudServer(session) }, LOCAL);
}

const waking = new Map<ServerId, Promise<void>>();

async function order(thread: CloudThread, action: "taskResume" | "taskDelete", data: object, failed: string) {
  const requestId = crypto.randomUUID();
  const { workspace } = thread;
  await request("workflows/submit", { workspace, requestId, action, data: { id: thread.task, ...data } });
  const receipt = await settled(() => request<Receipt>("workflows/receipt", { workspace, requestId }));
  if (receipt.state !== "succeeded") throw await refusal(receipt, failed, workspace);
}

/// The thread running on a machine the account lists, where it is the reader's.
export const cloudSession = (machine: string) => threads.find(t => t.machine.id === machine)?.machine.session;

/// Whether a failed read only means the thread's machine is asleep.
export const machineGone = (server: ServerId, error: unknown) =>
  isHostedThread(server) && /^(lost the connection to|the connection closed)|is not connected$/.test(String(error));

/// Whether the machine is there to take a message. One that just fell asleep
/// still reads as connected for up to 45 seconds, and one on its way there
/// takes a message whose reply it would cut short.
export async function cloudAnswers(server: ServerId) {
  const answers = invoke("agent_availability", undefined, server).then(() => true, e => !machineGone(server, e));
  const stays = loadOverview().then(o => [...ownThreads(o), ...ownAtoms(o)].find(t => t.server === server)?.running !== false, () => true);
  return Promise.race([Promise.all([answers, stays]).then(all => all.every(Boolean)), pause(4000).then(() => false)]);
}

/// Starts a sleeping thread's machine again and waits until the app is on it.
export function wakeCloudThread(server: ServerId): Promise<void> {
  const running = waking.get(server);
  if (running) return running;
  const wake = (async () => {
    let overview = await loadOverview();
    const find = () => [...ownThreads(overview), ...ownAtoms(overview)].find(t => t.server === server);
    // One on its way to sleep can only be started once it is there.
    for (let i = 0; i < 40 && find()?.machine.state === "stopping"; i++) {
      await pause(1500);
      overview = await loadOverview();
    }
    await syncCloudThreads(overview);
    const thread = hosted(server);
    if (!thread) throw new Error("This Cloud machine is gone.");
    if (!thread.running) {
      const { size } = thread.machine;
      const rate = overview.sizes.find(s => s.id === size);
      if (!rate || !overview.sizes.some(s => s.available !== false)) throw new Error("Cloud machines are unavailable right now.");
      if (rate.available === false) throw new Error("This thread’s machine size is unavailable right now. Try again later.");
      await order(thread, "taskResume", { confirm: true, size, weight: rate.weight }, "The Cloud machine couldn’t wake. Try again.");
      await syncCloudThreads(await loadOverview());
    }
    await invoke("wake_server", { server, fresh: true }, LOCAL);
  })().finally(() => waking.delete(server));
  waking.set(server, wake);
  return wake;
}

/// Deletes the machine and everything on it.
export async function deleteCloudThread(server: ServerId) {
  const thread = hosted(server);
  if (!thread) return;
  deleting.add(server);
  void syncCloudThreads(latest).catch(console.error);
  try {
    await order(thread, "taskDelete", {}, "The Cloud machine couldn’t be deleted. Try again.");
    latest = await loadOverview();
  } finally {
    deleting.delete(server);
    void syncCloudThreads(latest).catch(console.error);
  }
}

export type CloudFlags = Partial<Pick<SessionIndexItem, "archived" | "pinned" | "hidden" | "aside">>;
type Kept = { flags: CloudFlags; unsent?: boolean };
const flagsKey = "carbon.cloudFlags";
const kept = () => readLocalStorage<Record<string, Kept>>(flagsKey, {});

/// A sleeping machine cannot store a flag, so this Mac holds it until it wakes.
export function holdCloudFlags(session: string, flags: CloudFlags, unsent: boolean) {
  const all = kept();
  writeLocalStorage(flagsKey, { ...all, [session]: { flags: { ...all[session]?.flags, ...flags }, unsent } });
}

export const withCloudFlags = (item: SessionIndexItem): SessionIndexItem => ({ ...item, ...kept()[item.sessionId]?.flags });

export const unsentFlagSessions = () => Object.entries(kept()).filter(([, held]) => held.unsent).map(([session]) => session);

/// The flags set while the machine slept, handed over once.
export function takeUnsentFlags(session: string): CloudFlags | null {
  const all = kept();
  const held = all[session];
  if (!held?.unsent) return null;
  writeLocalStorage(flagsKey, { ...all, [session]: { flags: held.flags } });
  return held.flags;
}

/// The sidebar row for a thread this Mac has never read from its machine.
export function sleepingRow({ server, machine, branch }: CloudThread): SessionIndexItem {
  return row(server, machine.name, machine.harness as Harness, branch, lastActive(machine) ?? 0);
}

function row(server: ServerId, name: string, harness: Harness, branch: string | null, active: number): SessionIndexItem {
  const cwd = qualify(CLOUD_FOLDER, server);
  const at = new Date(active * 1000).toISOString();
  return withCloudFlags({
    sessionId: sessionOf(server), harness, cwd, projectPath: cwd, branch,
    worktreeName: null, worktreeRemoved: false, title: shorten(name.replace(/\s+/g, " ").trim(), 60), titleLocked: false,
    model: "", effort: null, permissionMode: "bypassPermissions", fast: false, status: "idle", forkFrom: null, threadId: null,
    issues: [], parentSessionId: null, created: at, modified: at, archived: false, pinned: false, hidden: false, aside: false,
    continueOff: false,
  });
}

/// `sessionId` is the machine's own thread, or the chat of the Atom it runs.
/// A new Atom has one while its machine is made, so its chat opens at once.
export function sleepingThread(server: ServerId, sessionId: string) {
  const thread = hosted(server);
  const made = starting.get(server);
  if (!thread && made?.atom) return { ...row(server, made.atom.name, made.atom.harness, null, made.since), sessionId };
  return thread && (thread.project ? sleepingRow(thread) : { ...sleepingRow(thread), sessionId });
}

/// Files a Cloud folder under the local project of the same repository.
export function cloudProject(server: ServerId, repo: string, projects: Project[]): Project {
  const path = qualify(CLOUD_FOLDER, server);
  const remote = "github.com/" + repo;
  const local = projects.find(p => p.remote?.toLowerCase() === remote.toLowerCase() && !serverOfPath(p.path).startsWith("cloud-"));
  return { path, name: local?.name ?? repo.split("/").pop() ?? repo, folders: [], icon: local?.icon ?? null, color: local?.color ?? null,
    pinned: false, space: null, lastSelected: "", remote: local?.remote ?? remote };
}

/// The machine calls its folder "project"; the reader knows it by the name it
/// has here.
export function nameCloudProjects(projects: Project[], list: CloudThread[]): Project[] {
  return projects.map(p => {
    const server = serverOfPath(p.path);
    const thread = list.find(t => t.server === server) ?? starting.get(server);
    return thread?.repo ? { ...p, ...cloudProject(server, thread.repo, projects), path: p.path, folders: p.folders } : p;
  });
}

const SAVED = PROVISIONAL_PREFIX + "saved:";
export const isSavedMessage = (e: AgentEvent) => e.id.startsWith(SAVED);

/// Cloud keeps a prompt's words and not who sent them, and a routine names itself there.
const routine = (session: string, text: string) => {
  const title = /^\[(Routine: [^\n]+)\]\n\n/.exec(text)?.[1];
  return title ? { sessionId: session, title, machine: null } : null;
};

/// What Carbon Cloud kept of the conversation, drawn while the machine sleeps
/// and replaced by the machine's own transcript once it wakes.
export async function savedMessages(server: ServerId, session = sessionOf(server)): Promise<AgentEvent[]> {
  const thread = hosted(server);
  if (!thread) return [];
  const { workspace, project, task, machine } = thread;
  const { messages } = await request<Chat>("desktop/read", { workspace, project, id: task });
  return messages.flatMap(({ role, text }, seq): AgentEvent[] => {
    const payload: AgentEvent["payload"] | null = role === "user" ? { type: "user_message", text, images: [], issues: [], mcpServers: [],
      baseline: null, queued: false, from: routine(session, text), cwd: null } : role === "assistant" ? { type: "assistant_text", block: null, text } : null;
    return payload ? [{ id: SAVED + seq, sessionId: session, harness: machine.harness as Harness, seq, ts: "", turnId: null,
      subagent: null, payload }] : [];
  });
}
