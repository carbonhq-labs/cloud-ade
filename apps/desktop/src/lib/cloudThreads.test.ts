// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { Machine, Overview, Workspace } from "./workspaceCloud";

const { invoke, request, state } = vi.hoisted(() => ({
  invoke: vi.fn(), request: vi.fn(), state: { overview: undefined as unknown },
}));
vi.mock("./transport", async original => ({ ...await original<object>(), invoke }));
vi.mock("@/hooks/useSkillSync", () => ({ pendingCloudSkills: vi.fn() }));
vi.mock("./workspaceCloud", async original => ({ ...await original<object>(), nativeMac: true, request, loadOverview: async () => state.overview }));

const lib = await import("./cloudThreads");

const machine = (value: Partial<Machine>) => ({ id: "task", name: "Fix  the login\nloop", creator: "sam", kind: "task", audience: "private",
  project: "app", harness: "claude_code", state: "running", size: "small", session: "s1", ...value }) as Machine;
function account(machines: Machine[]) {
  const w = { id: "team", owner: true, plan: "plus", machines, projects: [
    { id: "app", repo: "Sam/App", branch: "main", creator: "sam", audience: "private" }] } as unknown as Workspace;
  return { user: { id: "sam" }, workspaces: [w], hosted: {}, delivery: true, workflows: true, privateTasks: true, macLogins: true, claudeSubscriptions: true,
    plans: [{ id: "plus" }], sizes: [{ id: "small", weight: 1, plan: "plus", available: true }],
    versions: { github: "git", claude_subscription: "sub" } } as unknown as Overview;
}
const synced = () => invoke.mock.calls.filter(([name]) => name === "sync_cloud_threads").map(([, args]) => args.threads);

beforeEach(async () => {
  localStorage.clear();
  invoke.mockReset().mockResolvedValue(null);
  request.mockReset();
  await lib.syncCloudThreads(undefined);
  invoke.mockClear();
});

it("lists the reader's own tasks alone", () => {
  const overview = account([machine({}), machine({ id: "atom", kind: "atom" }), machine({ id: "theirs", creator: "lee" }),
    machine({ id: "old", session: undefined }), machine({ id: "shared", audience: "workspace" })]);
  const [w] = overview.workspaces;
  expect(lib.isOwnStart(machine({ state: "starting", session: undefined }), overview, w)).toBe(true);
  expect(lib.isOwnStart(machine({ session: undefined }), overview, w)).toBe(false);
  expect(lib.isOwnStart(machine({ state: "starting", session: undefined, creator: "lee" }), overview, w)).toBe(false);
  expect(lib.ownThreads(overview).map(t => [t.server, t.task, t.running, t.repo])).toEqual([["cloud-s1", "task", true, "Sam/App"]]);
});

it("gives a member their own threads and projects, and nothing of the owner's", () => {
  const overview = account([machine({}), machine({ id: "atom", kind: "atom", project: null, session: "s8" }), machine({ id: "theirs", creator: "lee", session: "s9" })]);
  const [w] = overview.workspaces;
  w.owner = false;
  w.projects.push({ ...w.projects[0], id: "owners", creator: "lee" }, { ...w.projects[0], id: "shared", audience: "workspace" });
  expect(lib.ownThreads(overview).map(t => t.task)).toEqual(["task"]);
  expect(lib.ownAtoms(overview)).toEqual([]);
  expect(lib.cloudTerms(overview, w, "app", "small", "claude_code")).toMatchObject({ project: "app" });
  for (const project of ["owners", "shared"]) expect(lib.cloudTerms(overview, w, project, "small", "claude_code")).toBe("Choose your own Cloud project.");
  expect(lib.atomTerms(overview, w, "claude_code")).toMatch(/Choose a Cloud plan/);
  w.plan = null;
  expect(lib.ownThreads(overview)).toEqual([]);
  expect(lib.cloudTerms(overview, w, "app", "small", "claude_code")).toBe("Choose your own Cloud project.");
});

it("says when a member's own limit refused a start, and when it resets", async () => {
  const overview = account([]);
  const [w] = overview.workspaces;
  Object.assign(w, { owner: false, expires: Date.UTC(2027, 1, 3) / 1000 });
  const terms = lib.cloudTerms(overview, w, "app", "small", "claude_code");
  if (typeof terms === "string") throw new Error(terms);
  invoke.mockResolvedValue("Sam");
  request.mockImplementation(async (path: string) => path === "desktop/create" ? {} : { state: "failed", status: 402 });
  state.overview = overview;
  const start = () => lib.startCloudThread("s6", { terms, prompt: "Hi" });
  w.limit = { minutes: 1200, used: 72000, reserved: 72000 };
  await expect(start()).rejects.toThrow("You have used your 1,200 Cloud minutes for this month. They reset on 3 February.");
  w.limit = { minutes: 1200, used: 60, reserved: 72000 };
  await expect(start()).rejects.toThrow("Stop one, or wait until 3 February.");
  w.limit = { minutes: 1200, used: 60, reserved: 60 };
  await expect(start()).rejects.toThrow("Check your plan");
  w.limit = null;
  await expect(start()).rejects.toThrow("Check your plan");
});

it("starts a thread under its own id, signs Claude in once and connects to it", async () => {
  const overview = account([]);
  const terms = lib.cloudTerms(overview, overview.workspaces[0], "app", "small", "claude_code");
  if (typeof terms === "string") throw new Error(terms);
  const start = { terms, prompt: "Hi", model: "opus" };
  invoke.mockImplementation(async (name: string) => name === "hosted_claude_label" ? "Sam" : null);
  await lib.reserveCloudThread("s2", start);
  expect(synced()).toEqual([[{ server: "cloud-s2", workspace: "team", project: "app", task: null, running: false }]]);
  expect(lib.isHostedThread("cloud-s2")).toBe(true);
  const answers = [{ state: "queued" }, { state: "claimed", login: {} }, { state: "succeeded", status: 201, taskId: "new" }];
  request.mockImplementation(async (path: string) => {
    if (path === "desktop/create") throw new Error("dropped");
    const answer = answers.shift()!;
    if (answer.state === "succeeded") state.overview = account([machine({ id: "new", session: "s2" })]);
    return answer;
  });
  vi.useFakeTimers();
  const started = lib.startCloudThread("s2", start);
  await vi.advanceTimersByTimeAsync(4000);
  await started;
  vi.useRealTimers();
  expect(request.mock.calls[0][1]).toMatchObject({ requestId: "s2", prompt: "Hi", size: "small", agent: "claude_subscription", consent: { model: "sub", github: "git" } });
  expect(invoke.mock.calls.filter(([name]) => name === "deliver_hosted_claude")).toHaveLength(1);
  expect(synced().at(-1)).toEqual([{ server: "cloud-s2", workspace: "team", project: "app", task: "new", running: true }]);
  expect(invoke).toHaveBeenLastCalledWith("wake_server", { server: "cloud-s2" }, "local");
});

it("moves a thread without sending a message, and asks for a push when Cloud lacks its commits", async () => {
  const overview = account([]);
  const terms = lib.cloudTerms(overview, overview.workspaces[0], "app", undefined, "claude_code");
  if (typeof terms === "string") throw new Error(terms);
  invoke.mockResolvedValue("Sam");
  const start = { terms, prompt: "Fix the login loop", source: { id: "local", version: "v1" } };
  request.mockImplementation(async (path: string) => path === "desktop/create" ? {} : { state: "failed", status: 409 });
  await expect(lib.startCloudThread("s4", start)).rejects.toThrow("Push its commits, then try again.");
  expect(request.mock.calls[0][1]).toMatchObject({ requestId: "s4", size: "small",
    move: { returnToDevice: false, source: { id: "local", version: "v1" }, idle: true } });
  await expect(lib.startCloudThread("s5", { terms, prompt: "Hi" })).rejects.toThrow("couldn’t start");
});

it("starts on the project's size, then the workspace's, then the smallest offered", () => {
  const overview = account([]);
  const [w] = overview.workspaces;
  const [small] = overview.sizes;
  overview.sizes.push({ ...small, id: "default", weight: 2 }, { ...small, id: "large", weight: 4 });
  const size = () => {
    const both = [lib.cloudTerms(overview, w, "app", undefined, "claude_code"), lib.atomTerms(overview, w, "claude_code")];
    return both.map(terms => typeof terms === "string" ? terms : (terms.body as { size: string }).size);
  };
  expect(size()).toEqual(["small", "small"]);
  w.machineSize = "default";
  expect(size()).toEqual(["default", "default"]);
  w.projects[0].size = "large";
  expect(size()).toEqual(["large", "default"]);
  for (const s of overview.sizes) s.available = s === small;
  expect(size()).toEqual(["small", "small"]);
});

it("says plainly why a start cannot go ahead", async () => {
  const overview = account([]);
  const [w] = overview.workspaces;
  expect(lib.cloudTerms(overview, w, "app", "small", "codex")).toMatch(/Settings → Models/);
  expect(lib.cloudTerms({ ...overview, sizes: [] }, w, "app", "small", "claude_code")).toMatch(/unavailable right now/);
  expect(lib.cloudTerms(overview, w, "app", "large", "claude_code")).toMatch(/size is unavailable. Choose another/);
  const terms = lib.cloudTerms(overview, w, "app", "small", "claude_code");
  if (typeof terms === "string") throw new Error(terms);
  await expect(lib.startCloudThread("s3", { terms, prompt: "Hi" })).rejects.toThrow("Reconnect Claude");
  invoke.mockResolvedValue("Sam");
  request.mockImplementation(async (path: string) => path === "desktop/create" ? {} : { state: "failed", status: 502 });
  await expect(lib.startCloudThread("s3", { terms, prompt: "Hi" })).rejects.toThrow("couldn’t start");
  request.mockImplementation(async (path: string) => path === "desktop/create" ? {} : { state: "failed", status: 424 });
  await expect(lib.startCloudThread("s3", { terms, prompt: "Hi" })).rejects.toThrow("no key for this model");
});

it("runs each agent on the sign-in saved for it, and lets pi's model pick between its two", () => {
  const overview = { ...account([]), agentLogins: ["grok_subscription", "pi_keys", "antigravity", "devin"] };
  const start = (harness: string, versions: object, model?: string) => {
    const terms = lib.cloudTerms({ ...overview, versions: { github: "git", ...versions } }, overview.workspaces[0], "app", "small", harness, model);
    return typeof terms === "string" ? terms : terms.body;
  };
  const both = { pi_keys: "keys", grok_subscription: "grok" };
  expect(start("grok", both)).toMatchObject({ agent: "grok", consent: { model: "grok" } });
  expect(start("acp:antigravity-acp", { antigravity: "google" })).toMatchObject({ agent: "antigravity", consent: { model: "google" } });
  expect(start("acp:devin", { devin: "cog" })).toMatchObject({ agent: "devin", consent: { model: "cog" } });
  expect(start("pi", both, "xai/grok-4.7")).toMatchObject({ agent: "pi_grok", consent: { model: "grok" } });
  expect(start("pi", both, "openai/gpt-5.5")).toMatchObject({ agent: "pi", consent: { model: "keys" } });
  expect(start("pi", { pi_keys: "keys" }, "xai/grok-4.7")).toMatchObject({ agent: "pi" });
  expect(start("pi", both, "kimi-coding/k2.5")).toMatch(/Anthropic, OpenAI and xAI/);
  expect(start("pi", { grok_subscription: "grok" }, "openai/gpt-5.5")).toMatch(/Choose a Grok model/);
  expect(start("acp:devin", {})).toMatch(/Connect this agent/);
});

it("wakes a sleeping machine once however many messages wait on it", async () => {
  state.overview = account([machine({ state: "stopped" })]);
  request.mockImplementation(async (path: string) => {
    if (path !== "workflows/receipt") return {};
    state.overview = account([machine({})]);
    return { state: "succeeded", status: 200 };
  });
  await Promise.all([lib.wakeCloudThread("cloud-s1"), lib.wakeCloudThread("cloud-s1")]);
  expect(request.mock.calls.filter(([path]) => path === "workflows/submit").map(([, body]) => [body.action, body.data]))
    .toEqual([["taskResume", { id: "task", confirm: true, size: "small", weight: 1 }]]);
  expect(synced().at(-1)[0].running).toBe(true);
});

it("says when the size of a sleeping machine is gone, and asks for no start", async () => {
  const overview = account([machine({ state: "stopped" })]);
  const [small] = overview.sizes;
  const gone = { ...small, available: false };
  state.overview = { ...overview, sizes: [gone, { ...small, id: "default", weight: 2 }] };
  await expect(lib.wakeCloudThread("cloud-s1")).rejects.toThrow("machine size is unavailable");
  state.overview = { ...overview, sizes: [gone] };
  await expect(lib.wakeCloudThread("cloud-s1")).rejects.toThrow("Cloud machines are unavailable");
  expect(request).not.toHaveBeenCalled();
});

it("waits for a machine on its way to sleep, then wakes it on a new connection", async () => {
  vi.useFakeTimers();
  state.overview = account([machine({ state: "stopping" })]);
  request.mockImplementation(async (path: string) => {
    if (path !== "workflows/receipt") return {};
    state.overview = account([machine({})]);
    return { state: "succeeded", status: 200 };
  });
  const woken = lib.wakeCloudThread("cloud-s1");
  await vi.advanceTimersByTimeAsync(1000);
  expect(request).not.toHaveBeenCalled();
  state.overview = account([machine({ state: "stopped" })]);
  await vi.advanceTimersByTimeAsync(2000);
  await woken;
  vi.useRealTimers();
  expect(request.mock.calls.filter(([path]) => path === "workflows/submit")).toHaveLength(1);
  expect(invoke).toHaveBeenLastCalledWith("wake_server", { server: "cloud-s1", fresh: true }, "local");
});

it("notices a machine that fell asleep without closing its connection", async () => {
  state.overview = account([machine({ state: "stopping" })]);
  await lib.syncCloudThreads(account([machine({})]));
  expect(await lib.cloudAnswers("cloud-s1")).toBe(false);
  state.overview = account([machine({})]);
  expect(await lib.cloudAnswers("cloud-s1")).toBe(true);
  invoke.mockRejectedValue("lost the connection to Cloud");
  expect(await lib.cloudAnswers("cloud-s1")).toBe(false);
  invoke.mockRejectedValue("some other refusal");
  expect(await lib.cloudAnswers("cloud-s1")).toBe(true);
  vi.useFakeTimers();
  invoke.mockReturnValue(new Promise(() => {}));
  const silent = lib.cloudAnswers("cloud-s1");
  await vi.advanceTimersByTimeAsync(4000);
  vi.useRealTimers();
  expect(await silent).toBe(false);
  expect(lib.machineGone("cloud-s1", "Cloud is not connected")).toBe(true);
  expect(lib.machineGone("boat", "boat is not connected")).toBe(false);
});

it("opens a new Atom's chat while its machine is made", async () => {
  const terms = { workspace: "w", project: "", repo: "" } as Parameters<typeof lib.reserveCloudThread>[1]["terms"];
  const atom = { name: "Scout", look: "carbon-blue", harness: "codex" } as const;
  void lib.reserveCloudThread("a1", { terms, atom });
  expect(lib.sleepingThread("cloud-a1", "a1")).toMatchObject({ sessionId: "a1", title: "Scout", harness: "codex" });
  expect(new Date(lib.sleepingThread("cloud-a1", "a1")!.modified).getFullYear()).toBeGreaterThan(2000);
  lib.releaseCloudThread("a1");
  expect(lib.sleepingThread("cloud-a1", "a1")).toBeFalsy();
});

it("takes a deleted thread away at once and puts it back where that failed", async () => {
  state.overview = account([machine({})]);
  await lib.syncCloudThreads(state.overview as Overview);
  let answer!: (receipt: object) => void;
  request.mockImplementation((path: string) => path === "workflows/receipt" ? new Promise(done => { answer = done; }) : Promise.resolve({}));
  const deleted = lib.deleteCloudThread("cloud-s1");
  expect(lib.isHostedThread("cloud-s1")).toBe(false);
  await vi.waitFor(() => expect(answer).toBeDefined());
  answer({ state: "failed", status: 500 });
  await expect(deleted).rejects.toThrow("couldn’t be deleted");
  expect(lib.isHostedThread("cloud-s1")).toBe(true);
});

it("dates a sleeping thread and Atom by when the machine last ran", async () => {
  await lib.syncCloudThreads(account([machine({ state: "stopped", lastRan: 1_800_000_000 }),
    machine({ id: "atom", kind: "atom", project: null, session: "a1", state: "stopped", lastRan: 1_800_000_060 })]));
  expect(lib.sleepingThread("cloud-s1", "s1")?.modified).toBe("2027-01-15T08:00:00.000Z");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let atom: string | undefined;
  const Probe = () => { atom = lib.useCloudAtoms()[0]?.placeholder?.created; return null; };
  const root = createRoot(document.createElement("div"));
  act(() => root.render(createElement(Probe)));
  act(() => root.unmount());
  vi.unstubAllGlobals();
  expect(atom).toBe("2027-01-15T08:01:00.000Z");
});

it("draws a sleeping thread from what Cloud kept, with the flags set here", async () => {
  const overview = account([machine({ state: "stopped", lease: { activity: 1_800_000_000 } as Machine["lease"] })]);
  await lib.syncCloudThreads(overview);
  lib.holdCloudFlags("s1", { pinned: true }, true);
  expect(lib.sleepingThread("cloud-s1", "s1")).toMatchObject({ sessionId: "s1", title: "Fix the login loop", pinned: true, archived: false, status: "idle" });
  request.mockResolvedValue({ messages: [{ role: "user", text: "Hi" }, { role: "tool", text: "Read" }, { role: "assistant", text: "Done" }] });
  const events = await lib.savedMessages("cloud-s1");
  expect(events.map(e => e.payload.type)).toEqual(["user_message", "assistant_text"]);
  expect(events.every(lib.isSavedMessage)).toBe(true);
  request.mockResolvedValue({ messages: [{ role: "user", text: "[Routine: Morning brief]\n\nSay hello" }] });
  expect((await lib.savedMessages("cloud-s1"))[0].payload).toMatchObject({ from: { sessionId: "s1", title: "Routine: Morning brief" } });
  expect(lib.takeUnsentFlags("s1")).toEqual({ pinned: true });
  expect(lib.takeUnsentFlags("s1")).toBeNull();
});
