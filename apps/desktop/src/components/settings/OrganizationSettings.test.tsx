// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setAgentRecords } from "@/lib/agentRecords";
import * as transport from "@/lib/transport";
import * as cloud from "@/lib/workspaceCloud";
import * as flow from "@/components/cloud/PrivateWorkflow";
import { TooltipProvider } from "@/components/ui/tooltip";
import AuditLog from "./AuditLog";
import OrganizationSettings from "./OrganizationSettings";

type Section = ComponentProps<typeof OrganizationSettings>["section"];
const text = () => document.body.textContent;
const button = (label: string) => [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") || b.textContent) === label);
const click = (label: string) => act(async () => button(label)!.click());
const nothingOutside = { readsAgentRecords: true, runs: [] };
const local = (rows: unknown[] = [], outside: unknown = nothingOutside) =>
  vi.spyOn(transport, "invoke").mockImplementation(async cmd => cmd === "session_usage" ? rows : cmd === "outside_usage" ? outside : []);

let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const user = { id: "owner", name: "Alex", email: "alex@example.test" };
  const members = [{ ...user, owner: true, joined: 12345 }, { id: "other", name: "Lin", email: "lin@example.test", owner: false, role: "admin" }];
  const machine: cloud.Machine = {
    id: "task", creator: user.id, kind: "task", name: "Build", harness: "codex", modelProvider: "chatgpt",
    project: "project", size: "small", state: "running", deadline: null, audience: "private", users: [], needsKey: false,
    handoff: { grant: "grant", email: members[1].email },
  };
  const w: cloud.Workspace = {
    id: "org", name: "Studio", owner: true, admin: true, members, invites: [], plan: "plus", billing: true,
    defaultSharing: "private", mySharing: "inherit", sources: [], expires: 2000000000, reserved: 120, used: 60,
    projects: [{ id: "project", creator: user.id, audience: "private", users: [], repo: "studio/app" }],
    machines: [machine, { ...machine, id: "other", creator: "other", name: "Hidden", handoff: undefined }],
    workflow: { prefix: "ST", states: ["Backlog", "Done"], labels: ["Bug"] },
  };
  const plan = { id: "plus", name: "Carbon Plus", dollars: 15, minutes: 100 };
  const overview: cloud.Overview = {
    user, workspaces: [w], plans: [plan], agents: {}, sizes: [], local: false, demo: false, providers: [],
    versions: {}, connections: [], hosted: { enrollment: false, checkout: true, setup: true },
    privateTasks: true, workflows: true, delivery: true,
  };
  const account = vi.spyOn(cloud, "useCloudAccount").mockImplementation(() =>
    ({ overview, w, hasSession: true, ready: true, signup: null, plan: w.plan ? plan : undefined }));
  const request = vi.spyOn(cloud, "request").mockResolvedValue({});
  const refresh = vi.spyOn(cloud, "loadOverview").mockResolvedValue(overview);
  const render = (section: Section) => act(async () => root.render(<TooltipProvider><OrganizationSettings section={section} /></TooltipProvider>));
  return { w, overview, render, request, refresh, account };
}

it("uses the hosted scope and keeps unsupported actions disabled", async () => {
  const { render, request, account, overview } = fixture();
  await render("workspace");
  expect(account).toHaveBeenCalledWith(true);
  expect(text()).toContain("Organization ID");
  expect(document.querySelector<HTMLInputElement>("#organization-id")?.value).toBe("org");
  await render("workspaceMembers");
  expect(text()).toContain("lin@example.test");
  expect(text()).toContain("Admin");
  expect(button("Invite members")?.disabled).toBe(true);
  await render("workspaceIdentity");
  expect(button("Set up")?.getAttribute("aria-disabled")).toBe("true");
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Require two-step verification"]')?.disabled).toBe(true);
  expect(text()).toContain("No domains yet");
  await render("workspaceIssues");
  expect(text()).toContain("Backlog");
  expect(text()).toContain("Bug");
  expect(button("Edit workflow")?.disabled).toBe(true);
  await render("workspaceDocks");
  expect(button("Add dock")?.disabled).toBe(true);
  expect(request).not.toHaveBeenCalled();
  delete overview.hosted;
  await render("workspace");
  expect(text()).toBe("");
});

it("requires confirmation and targets only the selected handoff", async () => {
  const { render, request, refresh } = fixture();
  await render("workspaceIdentity");
  await click("Revoke");
  await click("Cancel");
  expect(request).not.toHaveBeenCalled();
  await click("Revoke");
  await click("Revoke access");
  expect(request.mock.calls).toEqual([["team/revoke", { workspace: "org", id: "task", grant: "grant" }]]);
  expect(refresh).toHaveBeenCalledOnce();
});

it("opens only a verified hosted portal for an owner", async () => {
  const { render, w, overview, request } = fixture();
  const external = vi.spyOn(cloud, "external").mockResolvedValue(undefined);
  const validate = vi.spyOn(cloud, "hostedHandoff").mockReturnValue(false);
  request.mockResolvedValue({ url: "untrusted" });
  await render("workspaceBilling");
  expect(text()).toContain("Carbon Plus");
  expect(text()).not.toContain("$15");
  await click("Manage subscription");
  expect(request).toHaveBeenCalledWith("portal", { workspace: "org" });
  expect(external).not.toHaveBeenCalled();
  expect(text()).toContain("Couldn’t verify");
  validate.mockReturnValue(true);
  request.mockResolvedValue({ url: "verified" });
  await click("Manage subscription");
  expect(external).toHaveBeenCalledWith("verified");
  w.owner = false;
  await render("workspaceBilling");
  expect(button("Manage subscription")?.disabled).toBe(true);
  expect(button("Change plan")?.disabled).toBe(true);
  expect(button("View invoices")?.disabled).toBe(true);
  w.owner = true;
  overview.hosted!.checkout = false;
  await render("workspaceBilling");
  expect(button("Manage subscription")?.disabled).toBe(true);
  expect(button("Change plan")?.disabled).toBe(true);
  expect(button("View invoices")?.disabled).toBe(true);
});

it("combines local and authorized Cloud readings without sending local details", async () => {
  const { render, request, w } = fixture();
  const at = Date.now() - 60000;
  w.period = Math.floor(at / 1000) - 60;
  const model = "gpt-6.1-sol";
  const usage = { model, inputTokens: 100000, outputTokens: 0, perModel: [] };
  const invoke = local([{ id: "local", title: "Device only", model, turns: [{ at, harness: "codex", usage }] }]);
  request.mockResolvedValueOnce([{ machine: "task", creator: "owner", size: "small", kind: "task",
    started: w.period, seconds: 60, weight: 1 }]).mockResolvedValueOnce({ spend: { model, turns: [{ at, ...usage }] } });
  await render("workspaceUsage");
  expect(invoke).toHaveBeenCalledWith("session_usage", { since: w.period * 1000, after: "" }, transport.LOCAL);
  expect(request.mock.calls).toEqual([
    ["usage", { workspace: "org" }],
    ["desktop/read", { workspace: "org", id: "task", project: "project", usageOnly: true }],
  ]);
  expect(text()).toContain("Device only");
  expect(text()).not.toContain("Hidden");
  expect(text()).toContain("$0.40");
  await act(async () => document.querySelector<HTMLInputElement>('input[aria-label="Tokens"]')!.click());
  await click("Token type");
  expect(text()).toContain("Input200K");
  await click("Plan allowance");
  expect(text()).toContain("1 of 100");
});

it("keeps local usage available without a Cloud account", async () => {
  const { render, account, request } = fixture();
  account.mockReturnValue({ hasSession: false, ready: true, signup: null, overview: undefined, w: undefined, plan: undefined });
  local();
  await render("workspaceUsage");
  expect(text()).toContain("Your subscriptions");
  expect(text()).toContain("Est. API value");
  expect(text()).not.toContain("Machine minutes");
  expect(request).not.toHaveBeenCalled();
});

it("drops a late usage snapshot after access is removed", async () => {
  const { render, w, request } = fixture();
  const at = Date.now() - 1000;
  w.period = Math.floor(at / 1000) - 60;
  local();
  let resolve!: (value: unknown) => void;
  request.mockResolvedValueOnce([]).mockReturnValueOnce(new Promise(done => { resolve = done; })).mockResolvedValue([]);
  await render("workspaceUsage");
  w.machines = [];
  await render("workspaceUsage");
  await act(async () => resolve({ spend: { model: "opus", turns: [{ at, costUsd: 99, perModel: [] }] } }));
  expect(text()).not.toContain("$99");
  expect(text()).not.toContain("Build");
});

async function pick(label: string, option: string) {
  await act(async () => {
    const trigger = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }));
    trigger.click();
  });
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(o => o.textContent === option)!.click());
}

it("asks for earlier billing periods only of a Cloud that has them, and never counts them against the plan", async () => {
  const { render, request, w, overview } = fixture();
  const now = Date.now();
  w.period = Math.floor(now / 1000) - 7200;
  w.machines = [];
  const row = { machine: "task", creator: "owner", size: "small", kind: "task", weight: 1 };
  const current = { ...row, period: w.period, started: w.period, seconds: 60 };
  const past = { ...row, period: w.period - 2592000, started: w.period - 86400 * 20, seconds: 36000 };
  const invoke = local([{ id: "gone", title: "", deleted: true, model: "gpt-6.1-sol",
    turns: [{ at: now - 86400000 * 40, harness: "codex", usage: { model: "gpt-6.1-sol", inputTokens: 500000, outputTokens: 0 } }] }]);
  request.mockImplementation(async (_, body) => (body as { since?: number }).since === undefined ? [current] : [current, past]);
  await render("workspaceUsage");
  await pick("Date range", "Last 90 days");
  expect(request.mock.calls).toEqual([["usage", { workspace: "org" }], ["usage", { workspace: "org" }]]);
  expect(text()).toContain("can’t show earlier billing periods yet");
  expect(text()).toContain("Deleted thread");
  expect(text()).toContain("per week");

  overview.usageHistory = true;
  await render("workspaceIssues");
  await render("workspaceUsage");
  await pick("Date range", "Last 90 days");
  const since = (invoke.mock.calls.filter(call => call[0] === "session_usage").at(-1)![1] as { since: number }).since;
  expect(request).toHaveBeenLastCalledWith("usage", { workspace: "org", since: Math.floor(since / 1000) });
  expect(text()).not.toContain("can’t show earlier billing periods yet");
  expect(text()).toContain("601");
  await click("Plan allowance");
  expect(text()).toContain("small1 min1");
});

it("marks runs outside Carbon, and says what is missing while they are not read", async () => {
  const { render, account } = fixture();
  account.mockReturnValue({ hasSession: false, ready: true, signup: null, overview: undefined, w: undefined, plan: undefined });
  const quarter = Math.floor(Date.now() / 900000);
  const invoke = local([], { readsAgentRecords: true, runs: [{ harness: "claude_code", starter: "other", cwd: "/code/shop/.claude/worktrees/a",
    spent: [[quarter, "claude-opus-5-5", 1000000, 0, 0, 0, 0], [quarter, "", 0, 0, 0, 0, 2000]] }] });
  await render("workspaceUsage");
  expect(text()).toContain("shop · Claude Code");
  expect(text()).toContain("Outside Carbon$4.00+");
  expect(text()).toContain("recorded only a token total");
  invoke.mockImplementation(async cmd => cmd === "outside_usage" ? { readsAgentRecords: false, runs: [] } : []);
  await render("workspaceIssues");
  await render("workspaceUsage");
  expect(text()).toContain("runs outside Carbon aren’t counted");
  invoke.mockImplementation(async cmd => { if (cmd === "outside_usage") throw "unknown command: outside_usage"; return []; });
  await render("workspaceIssues");
  await render("workspaceUsage");
  expect(text()).toContain("once Carbon’s background server restarts");
});

it("drops outside runs, their filter and a late answer once the reader says no", async () => {
  const { render, account } = fixture();
  account.mockReturnValue({ hasSession: false, ready: true, signup: null, overview: undefined, w: undefined, plan: undefined });
  const now = Date.now();
  const counted = { readsAgentRecords: true, runs: [{ harness: "claude_code", starter: "other", cwd: "/code/shop", spent: [[Math.floor(now / 900000), "", 0, 0, 0, 0, 2000]] }] };
  const rows = [{ id: "local", title: "Device only", model: "gpt-6.1-sol", turns: [{ at: now - 1000, harness: "codex", usage: { model: "gpt-6.1-sol", inputTokens: 500, outputTokens: 0 } }] }];
  const invoke = local(rows, counted);
  await render("workspaceUsage");
  await pick("Source", "Outside Carbon");
  expect(text()).not.toContain("Device only");

  let late = (_: unknown) => {};
  invoke.mockImplementation(async cmd => cmd === "session_usage" ? rows : cmd === "outside_usage" ? new Promise(resolve => { late = resolve; }) : []);
  await act(async () => { await setAgentRecords(true, []); });
  // What was shown goes at once, not when the next answer comes.
  expect(text()).not.toContain("shop · Claude Code");
  invoke.mockImplementation(async cmd => cmd === "session_usage" ? rows : cmd === "outside_usage" ? { readsAgentRecords: false, runs: [] } : []);
  await act(async () => { await setAgentRecords(false, []); });
  await act(async () => late(counted));
  expect(text()).not.toContain("shop · Claude Code");
  expect(text()).toContain("Device only");
});

it("reads local usage a page at a time and keeps what it has when a page fails", async () => {
  const { render, account } = fixture();
  account.mockReturnValue({ hasSession: false, ready: true, signup: null, overview: undefined, w: undefined, plan: undefined });
  const row = (id: string, inputTokens: number) => ({ id, title: "Thread " + id, model: "gpt-6.1-sol",
    turns: [{ at: Date.now() - 1000, harness: "codex", usage: { model: "gpt-6.1-sol", inputTokens, outputTokens: 0 } }] });
  let broken = false;
  const invoke = local();
  invoke.mockImplementation(async (cmd, args) => {
    if (cmd === "outside_usage") return nothingOutside;
    if (cmd !== "session_usage") return [];
    if ((args as { after: string }).after === "") return { rows: [row("a", broken ? 700 : 100)], next: "a#1" };
    if (broken) throw "Reply exceeds the available stream budget.";
    // The first page ended inside "a".
    const [{ turns, ...a }] = [row("a", 50)];
    return { rows: [{ ...a, turns: [{ ...turns[0], at: turns[0].at + 1 }] }, row("b", 200)], next: null };
  });
  await render("workspaceUsage");
  expect(text()).toContain("Thread a");
  expect(text()).toContain("Thread b");
  expect(text()).toMatch(/Threads\s2Thread/);
  expect(text()).toContain("350");
  broken = true;
  await pick("Date range", "Last 90 days");
  expect(text()).toContain("Some local session usage couldn’t be loaded.");
  expect(text()).toContain("Thread b");
  // "a" was cut off halfway, so what was already loaded of it stays: 150 and not 700.
  expect(text()).toContain("350");
});

it("shows only accessible activity and loads usage on request without showing messages", async () => {
  const { render, request, w } = fixture();
  const open = vi.spyOn(cloud.openCloudTask, "emit");
  await render("workspaceActivity");
  expect(text()).toContain("1 of 1 running");
  expect(text()).not.toContain("Hidden");
  await click("Open Build");
  expect(open).toHaveBeenCalledWith("task");
  await render("workspaceUsage");
  expect(text()).toContain("1 reserved · 98 available");
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValue({ messages: [{ text: "Private message" }], spend: { model: "gpt-6.1-sol", tokens: 100000, turns: [] } });
  await click("View usage");
  expect(request.mock.calls).toEqual([["desktop/read", { workspace: "org", id: "task", project: "project" }]]);
  expect(text()).toContain("$0.20");
  expect(text()).not.toContain("Private message");
  w.plan = null;
  await render("workspaceUsage");
  expect(text()).not.toContain("$0.20");
  expect(button("View usage")).toBeUndefined();
});

it("never restores access to a previous task when its usage request resolves late", async () => {
  const { render, request, w } = fixture();
  let resolve!: (value: cloud.Chat) => void;
  request.mockReturnValueOnce(new Promise<cloud.Chat>(done => { resolve = done; }));
  await render("workspaceUsage");
  await click("View usage");
  w.machines = [];
  await render("workspaceUsage");
  await act(async () => resolve({ working: false, messages: [], tasks: [], spend: { model: "opus", tokens: 100000, turns: [] } }));
  expect(text()).not.toContain("$0.40");
  expect(text()).toContain("No Cloud tasks available");
});

it("allows retry after usage errors and never renders the server error body", async () => {
  const { render, request } = fixture();
  request.mockRejectedValueOnce(new Error("private diagnostic")).mockResolvedValueOnce({ pending: true });
  await render("workspaceUsage");
  await click("View usage");
  expect(text()).toContain("Usage unavailable");
  expect(text()).not.toContain("private diagnostic");
  await click("Refresh usage for Build");
  expect(text()).toContain("Waiting for usage");
  expect(text()).not.toContain("Usage unavailable");
});

it("keeps revocation available for suspended grants only on servers with delivery", async () => {
  const { render, w, overview, request } = fixture();
  w.plan = null;
  w.machines = [];
  w.handoffs = [{ id: "suspended", grant: "saved-grant", email: "former@example.test" }];
  overview.delivery = false;
  await render("workspaceIdentity");
  expect(button("Revoke")).toBeUndefined();
  overview.delivery = true;
  await render("workspaceIdentity");
  expect(text()).toContain("former@example.test");
  await click("Revoke");
  await click("Revoke access");
  expect(request.mock.calls).toEqual([["team/revoke", { workspace: "org", id: "suspended", grant: "saved-grant" }]]);
});

it("sorts and filters members and limits invitation retries to failed addresses", async () => {
  const { render, request, refresh, overview } = fixture();
  overview.hosted!.membership = true;
  await render("workspaceMembers");
  const rows = () => [...document.querySelectorAll(".member-row")].map(r => r.children[1].textContent);
  expect(rows()).toEqual(["alex@example.test", "lin@example.test"]);
  await click("Status");
  expect(rows()).toEqual(["lin@example.test", "alex@example.test"]);
  async function fill(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  await fill(document.querySelector("input[type=search]")!, "LIN@");
  expect(rows()).toEqual(["lin@example.test"]);
  await click("Invite");
  const input = document.querySelector("textarea")!;
  const submit = () => act(async () => input.form!.requestSubmit());
  await fill(input, "bad");
  await submit();
  expect(request).not.toHaveBeenCalled();
  await fill(input, "a@example.test, A@example.test\nb@example.test");
  request.mockResolvedValueOnce({ failed: ["b@example.test"] }).mockResolvedValueOnce({ failed: [] });
  await submit();
  expect(input.value).toBe("b@example.test");
  await submit();
  expect(request.mock.calls).toEqual([
    ["members/invite", { workspace: "org", emails: "a@example.test,b@example.test" }],
    ["members/invite", { workspace: "org", emails: "b@example.test" }],
  ]);
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("keeps all management actions off the directory for regular members", async () => {
  const { render, overview, w } = fixture();
  overview.hosted!.membership = true;
  w.owner = w.admin = false;
  w.invites = [{ email: "private@example.test", id: "pending", expires: 2000000000 }];
  await render("workspaceMembers");
  expect(button("Invite")).toBeUndefined();
  expect(button("Actions for Lin")).toBeUndefined();
  expect(text()).not.toContain("private@example.test");
  expect(text()).toContain("lin@example.test");
});

async function openMemberMenu(name: string) {
  await act(async () => {
    button("Actions for " + name)!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }));
  });
}
const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(item => item.textContent === label)!;

it("protects the owner and lets the owner set a teammate’s role", async () => {
  const { render, request, overview } = fixture();
  overview.hosted!.membership = true;
  await render("workspaceMembers");
  await openMemberMenu("Alex");
  expect(menuItem("Remove from organization").hasAttribute("data-disabled")).toBe(true);
  await act(async () => menuItem("Set role").click());
  expect(menuItem("Owner").getAttribute("aria-checked")).toBe("true");
  for (const role of ["Admin", "Member"]) expect(menuItem(role).hasAttribute("data-disabled")).toBe(true);
  await act(async () => menuItem("Owner").click());
  await openMemberMenu("Lin");
  await act(async () => menuItem("Set role").click());
  expect(menuItem("Owner").hasAttribute("data-disabled")).toBe(true);
  await act(async () => menuItem("Member").click());
  expect(request).toHaveBeenCalledExactlyOnceWith("members/role", { workspace: "org", member: "other", role: "member" });
});

it("requires confirmation before an admin removes a regular member", async () => {
  const { render, request, overview, w } = fixture();
  overview.hosted!.membership = true;
  w.owner = false;
  w.members.push({ id: "third", name: "Pat", email: "pat@example.test", owner: false, role: "member" });
  await render("workspaceMembers");
  await openMemberMenu("Pat");
  await act(async () => menuItem("Remove from organization").click());
  expect(text()).toContain("Pat (pat@example.test) will lose access to Studio");
  expect(text()).toContain("stops their Cloud machines");
  expect(request).not.toHaveBeenCalled();
  await click("Remove");
  expect(request).toHaveBeenCalledExactlyOnceWith("members/remove", { workspace: "org", member: "third" });
});

it("shows what each member used, and sets or clears a monthly limit within the manager’s rank", async () => {
  const { render, request, overview, w } = fixture();
  overview.hosted!.membership = true;
  await render("workspaceMembers");
  expect(text()).not.toContain("Cloud this month");
  w.members = [{ ...w.members[0], used: 60, limit: null }, { ...w.members[1], used: 0, limit: null },
    { id: "third", name: "Pat", email: "pat@example.test", owner: false, role: "member", used: 7201, limit: 500 }];
  await render("workspaceMembers");
  expect(text()).toContain("Cloud this month");
  expect(text()).toContain("121 of 500 min");
  await openMemberMenu("Alex");
  expect(menuItem("Set monthly limit…").hasAttribute("data-disabled")).toBe(true);
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  const limit = async (value: string) => {
    await openMemberMenu("Pat");
    await act(async () => menuItem("Set monthly limit…").click());
    const field = document.querySelector<HTMLInputElement>('input[placeholder="No limit"]')!;
    expect(field.value).toBe("500");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Save");
  };
  await limit("12.5");
  expect(text()).toContain("Enter a limit from 1 to 1,000,000 minutes.");
  expect(request).not.toHaveBeenCalled();
  await click("Cancel");
  await limit("1200");
  expect(request).toHaveBeenLastCalledWith("members/limit", { workspace: "org", member: "third", minutes: 1200 });
  await limit("");
  expect(request).toHaveBeenLastCalledWith("members/limit", { workspace: "org", member: "third", minutes: null });
  w.owner = false;
  await render("workspaceMembers");
  await openMemberMenu("Lin");
  expect(menuItem("Set monthly limit…").hasAttribute("data-disabled")).toBe(true);
});

it("separates used and reserved minutes and opens this workspace’s members", async () => {
  const { render, w, overview, request } = fixture();
  const open = vi.spyOn(cloud.openCloudSettings, "emit");
  overview.sizes = [{ id: "small", cpu: 1, ram: 4, weight: 1 }, { id: "large", cpu: 8, ram: 32, weight: 12, plan: "pro" }];
  w.used = 61;
  w.reserved = 180;
  await render("workspaceBilling");
  const meter = () => document.querySelector('[role="meter"]')!;
  expect(meter().getAttribute("aria-valuenow")).toBe("97");
  expect(text()).toContain("About 1 hour on 1 CPU / 4 GB");
  const details = document.querySelector("details")!;
  expect(details.open).toBe(false);
  details.querySelector("summary")!.click();
  expect(details.open).toBe(true);
  expect([...details.querySelectorAll("td")].map(cell => cell.textContent)).toEqual(["2", "1", "97"]);
  w.reserved = 6000;
  await render("workspaceBilling");
  expect(meter().getAttribute("aria-valuenow")).toBe("0");
  await click("Members");
  expect(open).toHaveBeenCalledWith("workspaceMembers");
  expect(request).not.toHaveBeenCalled();
});

it("compares the catalog without starting a second checkout and verifies the portal link", async () => {
  const { render, overview, request } = fixture();
  overview.plans.push({ id: "pro", name: "Carbon Pro", minutes: 50000, dollars: 50 });
  overview.sizes = [{ id: "small", cpu: 1, ram: 4, weight: 1 }];
  const external = vi.spyOn(cloud, "external").mockResolvedValue(undefined);
  const validate = vi.spyOn(cloud, "hostedHandoff").mockReturnValue(false);
  request.mockResolvedValue({ url: "untrusted" });
  await render("workspaceBilling");
  await click("Change plan");
  expect(button("Current plan")?.disabled).toBe(true);
  expect(text()).toContain("50,000 machine minutes");
  expect(text()).toContain("$50");
  expect(request).not.toHaveBeenCalled();
  await click("Upgrade in Polar for Carbon Pro");
  expect(request.mock.calls).toEqual([["portal", { workspace: "org" }]]);
  expect(external).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Couldn’t verify");
  validate.mockReturnValue(true);
  request.mockResolvedValue({ url: "verified" });
  await click("Upgrade in Polar for Carbon Pro");
  expect(external).toHaveBeenCalledWith("verified");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

const input = (id: string) => document.querySelector<HTMLInputElement>("#" + id)!;
async function type(id: string, value: string) {
  await act(async () => {
    const el = input(id);
    el.focus();
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.blur();
  });
}

it("saves each General row, and only when it changed", async () => {
  const { render, refresh } = fixture();
  const save = vi.spyOn(flow, "saveSetting").mockResolvedValue({});
  await render("workspace");
  expect(input("issue-prefix").value).toBe("ST");
  await type("organization-name", "Studio");
  expect(save).not.toHaveBeenCalled();
  await type("organization-name", "Atelier");
  await type("issue-prefix", "at-1x");
  await act(async () => (document.querySelector("#private-work") as HTMLButtonElement).click());
  expect(save.mock.calls).toEqual([
    ["org", "organization", { name: "Atelier" }],
    ["org", "organization", { prefix: "ATX" }],
    ["org", "organization", { privateWork: false }],
  ]);
  expect(refresh).toHaveBeenCalledTimes(3);
});

it("lets the owner edit issue states and labels where hosted Cloud keeps issues", async () => {
  const { render, overview, w, refresh } = fixture();
  const save = vi.spyOn(flow, "saveSetting").mockResolvedValue({});
  overview.issues = true;
  await render("workspaceIssues");
  document.querySelector<HTMLTextAreaElement>('[name="labels"]')!.value = "Bug\n Feature \n";
  await click("Save");
  expect(save.mock.calls).toEqual([["org", "workflow", { prefix: "ST", states: ["Backlog", "Done"], labels: ["Bug", "Feature"] }]]);
  expect(refresh).toHaveBeenCalledTimes(1);
  w.owner = false;
  await render("workspaceIssues");
  expect(button("Save")).toBeUndefined();
  expect(text()).toContain("Backlog");
});

it("lets the owner pick the default machine size, even while Cloud is off", async () => {
  const { render, w, overview } = fixture();
  const save = vi.spyOn(flow, "saveSetting").mockResolvedValue({});
  overview.sizes = [{ id: "small", cpu: 1, ram: 4, weight: 1, available: false }, { id: "default", cpu: 2, ram: 8, weight: 2, available: false },
    { id: "xlarge", cpu: 8, ram: 32, weight: 12, plan: "pro", available: false }];
  w.machineSize = null;
  await render("workspaceCloud");
  expect(button("Default machine size")?.textContent).toBe("1 CPU / 4 GB");
  await pick("Default machine size", "2 CPU / 8 GB");
  expect(save.mock.calls).toEqual([["org", "organization", { machineSize: "default" }]]);
  w.machineSize = "default";
  overview.sizes[0].available = true;
  await render("workspaceCloud");
  expect(text()).toContain("2 CPU / 8 GB is unavailable right now, so new Cloud threads start on 1 CPU / 4 GB.");
  overview.sizes[1].available = true;
  w.owner = false;
  await render("workspaceCloud");
  expect(button("Default machine size")?.disabled).toBe(true);
  expect(text()).toContain("Only the owner can change it.");
  w.owner = true;
  delete w.machineSize;
  await render("workspaceCloud");
  expect(button("Default machine size")?.disabled).toBe(true);
  expect(text()).toContain("can’t save a default size yet");
});

it("locks owner rows for members and explains why, and keeps hosted deletion offline", async () => {
  const { render, w, overview } = fixture();
  await render("workspace");
  expect(button("Delete organization")?.disabled).toBe(true);
  expect(text()).toContain("Contact support");
  w.owner = false;
  await render("workspace");
  expect(input("organization-name").readOnly).toBe(true);
  expect(button("Change logo")).toBeUndefined();
  expect(button("Delete organization")).toBeUndefined();
  expect(text()).toContain("Only the owner can change this.");
  w.owner = true;
  overview.workflows = false;
  await render("workspace");
  expect(input("organization-name").readOnly).toBe(true);
  expect(text()).toContain("can’t save organization settings yet");
});

it("deletes a self-run organization only after its name is typed", async () => {
  const { render, request, overview, refresh } = fixture();
  delete overview.hosted;
  overview.sandbox = { enrollment: false, checkout: false };
  await render("workspace");
  await click("Delete organization");
  expect(button("Delete organization")?.disabled).toBe(true);
  await act(async () => {
    const el = input("confirm-organization");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "Studio");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Delete organization");
  expect(request.mock.calls).toEqual([["deleteWorkspace", { workspace: "org", confirm: "Studio" }]]);
  expect(refresh).toHaveBeenCalledOnce();
});

it("keeps plan changes available to subscribers when hosted machines are offline", async () => {
  const { render, overview, w, request } = fixture();
  overview.plans.push({ id: "pro", name: "Carbon Pro", minutes: 50000, dollars: 50 });
  overview.sizes = [{ id: "small", cpu: 1, ram: 4, weight: 1, available: false }];
  w.plan = "pro";
  await render("workspaceBilling");
  await click("Change plan");
  expect(text()).toContain("Machines unavailable");
  expect(button("Current plan")?.disabled).toBe(true);
  await click("Downgrade in Polar for Carbon Plus");
  expect(request.mock.calls).toEqual([["portal", { workspace: "org" }]]);
});

it("limits audit access to admins and searches full names, emails and subjects in either time order", async () => {
  const { w, overview, request } = fixture();
  const render = () => act(async () => root.render(<TooltipProvider><AuditLog w={w} overview={overview} /></TooltipProvider>));
  w.owner = w.admin = false;
  await render();
  expect(request).not.toHaveBeenCalled();
  w.admin = true;
  request.mockResolvedValue([
    { id: "1", created: 12345, actor: "owner", action: "Created organization", subject: "Studio", kind: "organization" },
    { id: "2", created: 12346, actor: "other", action: "Created a project", subject: "new-project", kind: "project" },
    { id: "3", created: 12347, actor: "gone", action: "Left the workspace" },
  ]);
  await render();
  expect(request.mock.calls).toEqual([["activity", { workspace: "org" }]]);
  const first = () => document.querySelector("tbody tr")?.textContent;
  expect(first()).toContain("Former member");
  await click("When");
  expect(first()).toContain("Alex");
  const input = document.querySelector("input")!;
  const search = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  for (const term of ["  NEW-Proj ", "LIN", "lin@example"]) {
    await search(term);
    expect(document.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(first()).toContain("new-project");
  }
  await search("missing");
  expect(text()).toContain("No matching events");
});

it("retries an unavailable audit log without falling back to membership dates", async () => {
  const { w, overview, request } = fixture();
  request.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([]);
  await act(async () => root.render(<TooltipProvider><AuditLog w={w} overview={overview} /></TooltipProvider>));
  expect(text()).toContain("Couldn’t load");
  await click("Try again");
  expect(text()).toContain("No events yet");
});
