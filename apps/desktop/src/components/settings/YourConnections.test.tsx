// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { loadAcpAgents } from "@/lib/acpAgents";
import { invoke } from "@/lib/transport";
import type { Overview } from "@/lib/workspaceCloud";
import type { Account, AcpAgent, AgentAccounts, Harness } from "@/types/events";
import type { Connection, ModelState } from "./modelConnections";
import YourConnections from "./YourConnections";

vi.mock("@/lib/transport", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/transport")>(), invoke: vi.fn(), listen: async () => () => {},
}));

type Props = ComponentProps<typeof YourConnections>;
const account = (label: string, state: Account["state"] = "logged_in", provider: string | null = null): Account =>
  ({ provider, label, state, detail: null, authType: null, canSignOut: true, canChangeMethod: false });
const agent = (harness: Harness, accounts: Account[], installed = true): AgentAccounts =>
  ({ harness, label: harness, installed, accounts, providers: [], providerFreeform: false, loginHint: null, error: null });
const devin = { harness: "acp:devin", id: "devin", name: "Devin", description: "", enabled: false, custom: false,
  installed: true, ready: true, supported: true, executable: "devin", args: [], command: "devin acp" } as unknown as AcpAgent;
const key: Connection = { id: "mine", name: "My key", provider: "openai", baseUrl: "https://api.openai.com/v1",
  models: ["gpt-5.5"], headerNames: [], enabled: true };

let root: ReturnType<typeof createRoot>;
let agents: AgentAccounts[];
let acp: AcpAgent[];
let state: ModelState;
const change = vi.fn<NonNullable<Props["keys"]>["change"]>();
const refresh = vi.fn(async () => []);
const button = (label: string) => [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") || b.textContent) === label)!;
const click = (label: string) => act(async () => button(label).click());
const row = (name: string) => document.querySelector(`fieldset [data-setting="${name}"]`);

async function render(props: Partial<Props> = {}, over: Partial<Props["read"]> = {}) {
  await act(() => loadAcpAgents());
  const read = { agents, busy: false, error: null, refresh, addAccount: vi.fn(), signOut: vi.fn(), askIn: "",
    github: { account: false, busy: false, error: null, refresh, signIn: vi.fn() }, ...over } as unknown as Props["read"];
  await act(async () => root.render(<TooltipProvider><YourConnections read={read} retryKeys={() => {}}
    keys={{ state, catalog: [], change, check: async () => ["k2"] }} {...props} /></TooltipProvider>));
}

async function fill(label: string, value: string) {
  const box = [...document.querySelectorAll("input")].find(el => (el.getAttribute("aria-label") ?? el.closest("label")?.textContent) === label)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  agents = [agent("codex", [account("OpenAI")]), agent("claude_code", [account("Anthropic", "logged_out")]),
    agent("grok", [], false), agent("pi", [account("OpenRouter", "logged_in", "openrouter")])];
  acp = [devin];
  state = { admin: true, personal: [key], organization: [], spread: false, allowPersonal: true, allowOverride: false,
    fallback: "next", override: null, disabled: [] };
  change.mockResolvedValue(undefined);
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "list_acp_agents") return { agents: acp, error: null };
    if (cmd === "set_acp_agent_enabled") acp = [{ ...devin, enabled: (args as { enabled: boolean }).enabled }];
    return null;
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("lists only what is connected, accounts before keys, and offers the rest from one button", async () => {
  await render();
  expect(row("Codex")).not.toBeNull();
  expect(row("pi")?.textContent).toContain("OpenRouter");
  for (const name of ["Claude Code", "Grok Build", "GitHub", "Devin"]) expect(row(name)).toBeNull();
  expect(document.body.textContent).toContain("3 connections");
  expect(document.body.textContent).toContain("My key");
  await click("Add a connection");
  for (const name of ["Codex, connected", "Claude Code", "GitHub", "Grok Build", "pi, connected", "Google Antigravity", "Devin", "Kimi Code", "OpenCode Go"]) {
    expect(button(name), name).toBeTruthy();
  }
  expect([...document.querySelectorAll("[role=dialog] h3")].map(h => h.textContent)).toEqual(["Sign in", "Coding plans", "API keys"]);
});

it("keeps an account whose check failed and says where each one works", async () => {
  agents[1] = agent("claude_code", [account("Anthropic", "unknown")]);
  agents[2] = { ...agent("grok", []), error: "timed out" };
  await render({ cloud: { workspace: "one", overview: { user: { id: "sam" }, versions: { chatgpt: "sub", github: "git" } } as unknown as Overview } });
  expect(row("Codex")?.textContent).toContain("and Cloud");
  expect(row("GitHub")?.textContent).toContain("Cloud only");
  expect(row("Claude Code")?.textContent).toContain("Couldn’t check this sign-in");
  expect(row("Grok Build")?.textContent).toContain("Couldn’t check this sign-in");
});

it("connects an ACP agent by adding it to the picker", async () => {
  await render();
  await click("Add a connection");
  await click("Devin");
  await click("Connect");
  expect(invoke).toHaveBeenCalledWith("set_acp_agent_enabled", { id: "devin", enabled: true }, "local");
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(row("Devin")).not.toBeNull();
});

async function addKimi() {
  await click("Add a connection");
  await click("Kimi Code");
  await fill("API key", "test-key");
  await click("Check key");
}

it("saves a Kimi key for Cloud and in pi, and saves nothing for Cloud when pi refuses it", async () => {
  await render();
  await addKimi();
  vi.mocked(invoke).mockRejectedValueOnce("pi refused");
  await click("Connect");
  expect(document.querySelector("[role=dialog] [role=alert]")?.textContent).toBe("pi refused");
  expect(change).not.toHaveBeenCalled();
  await click("Connect");
  expect(invoke).toHaveBeenLastCalledWith("add_agent_account", { harness: "pi", provider: "kimi-coding", auth: "api_key", key: "test-key" }, "local");
  expect(change).toHaveBeenCalledWith({ op: "save", scope: "personal", id: undefined, draft: expect.objectContaining({ provider: "kimi", models: ["k2"] }) });
});

it("never replaces a sign-in pi already has unless asked", async () => {
  agents[3] = agent("pi", [account("Kimi For Coding", "logged_in", "kimi-coding")]);
  await render();
  await addKimi();
  expect(document.body.textContent).toContain("Replaces any sign-in pi already has");
  await click("Connect");
  expect(change).toHaveBeenCalledOnce();
  expect(invoke).not.toHaveBeenCalledWith("add_agent_account", expect.anything(), expect.anything());
});

it("offers only the plans pi can hold without a workspace", async () => {
  await render({ keys: undefined });
  await click("Add a connection");
  expect([...document.querySelectorAll("[role=dialog] h3")].map(h => h.textContent)).toEqual(["Sign in", "Coding plans"]);
  expect(button("OpenCode Go")).toBeTruthy();
  expect(button("GLM Coding Plan")).toBeUndefined();
});

it("keeps keys removable but offers no new ones when the organization turns them off", async () => {
  state = { ...state, allowPersonal: false };
  await render();
  await click("Add a connection");
  expect(button("Kimi Code")).toBeUndefined();
  expect(button("Devin")).toBeTruthy();
  expect(document.body.textContent).toContain("Your organization has turned off your own coding plans and API keys.");
  await click("Close");
  await click("Remove My key");
  expect(change).not.toHaveBeenCalled();
  await click("Remove");
  expect(change).toHaveBeenCalledWith({ op: "remove", id: "mine" });
});

const here = () => document.querySelector<HTMLInputElement>("form fieldset section:first-child input[type=checkbox]")!;
const inCloud = { workspace: "one", overview: { user: { id: "sam" }, versions: { chatgpt: "sub", github: "git" } } as unknown as Overview };
const unread = (error: string | null) => ({ agents: null, error, github: { account: null, busy: false, error, refresh, signIn: vi.fn() } }) as unknown as Partial<Props["read"]>;

it("says pi has the key when only Cloud refused it, and sends a corrected key to both", async () => {
  await render();
  await addKimi();
  change.mockRejectedValueOnce(new Error("Cloud refused"));
  await click("Connect");
  expect(document.querySelector("[role=dialog] [role=alert]")?.textContent).toBe("Saved in pi, but not in Cloud. Cloud refused");
  agents[3] = agent("pi", [account("Kimi For Coding", "logged_in", "kimi-coding")]);
  await render();
  expect(here().checked).toBe(true);
  await fill("API key", "better-key");
  await click("Connect");
  expect(invoke).toHaveBeenLastCalledWith("add_agent_account", { harness: "pi", provider: "kimi-coding", auth: "api_key", key: "better-key" }, "local");
  expect(change).toHaveBeenCalledTimes(2);
});

it("offers an edited key to pi only once it is typed again", async () => {
  state = { ...state, personal: [{ ...key, name: "Kimi", provider: "kimi" }] };
  await render();
  await act(async () => button("Manage Kimi").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await act(async () => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find(el => el.textContent === "Edit connection")!.click());
  expect([here().checked, here().disabled]).toEqual([false, true]);
  expect(document.body.textContent).toContain("Paste the key again to use it here.");
  await fill("API key", "new-key");
  expect([here().checked, here().disabled]).toEqual([false, false]);
});

it("waits for pi before saying it is missing, then takes its usual answer", async () => {
  await render({}, unread(null));
  await click("Add a connection");
  await click("Kimi Code");
  expect(document.body.textContent).toContain("Checking pi…");
  expect(here().disabled).toBe(true);
  await render();
  expect([here().checked, here().disabled]).toEqual([true, false]);
});

it("warns before a key replaces pi's sign-in without a workspace", async () => {
  agents[3] = { ...agent("pi", [{ ...account("Kimi For Coding", "logged_in", "kimi-coding"), authType: "OAuth" }]),
    providers: [{ id: "kimi-coding", label: "Kimi For Coding" }] };
  vi.mocked(invoke).mockImplementation(async cmd => cmd === "agent_auth_options"
    ? [{ id: "oauth", label: "Sign in with the provider", needsKey: false, command: "pi", hint: null }, { id: "api_key", label: "API key", needsKey: true, command: null, hint: null }]
    : cmd === "list_acp_agents" ? { agents: acp, error: null } : null);
  await render({ keys: undefined });
  await click("Add a connection");
  await click("Kimi Code");
  expect(document.body.textContent).toContain("A new key replaces the sign-in pi already has");
  expect(document.querySelector("[role=radio][aria-checked=true]")?.textContent).toContain("in use");
});

it("never calls an account Cloud only before this computer has answered", async () => {
  await render({ cloud: inCloud }, unread(null));
  for (const name of ["Codex", "GitHub"]) expect(row(name)?.textContent).toContain("Checking this");
  expect(document.body.textContent).toContain("Checking connections…");
  await render({ cloud: inCloud }, unread("no server"));
  for (const name of ["Codex", "GitHub"]) expect(row(name)?.textContent).toContain("Couldn’t check this");
  expect(document.body.textContent).not.toContain("Cloud only");
  expect(document.body.textContent).not.toContain("Checking connections…");
});

it("offers a Cloud sign-in only for the agents this service runs", async () => {
  const cloud = (agentLogins?: string[], versions: object = { devin: "v1", pi_keys: "v1" }) => ({ workspace: "one", overview: { user: { id: "sam" }, versions, agentLogins } as unknown as Overview });
  await render({ cloud: cloud([]) });
  expect(row("Devin")?.textContent).toContain("Cloud only");
  await render({ cloud: cloud(undefined, {}) });
  expect(row("Devin")).toBeNull();
  expect(row("pi")?.textContent).toContain("only");
  await render({ cloud: cloud(["devin", "pi_keys"]) });
  expect(row("Devin")?.textContent).toContain("Cloud only");
  expect(row("pi")?.textContent).toContain("and Cloud");
  const headings = () => [...document.querySelectorAll("[role=dialog] h3")].map(h => h.textContent);
  await click("Manage Devin");
  expect(headings()).toContain("Cloud");
  await click("Close");
  await click("Add a connection");
  await click("Grok Build");
  expect(headings()).not.toContain("Cloud");
});

it("puts focus back and leaves a managed account with no picker behind it", async () => {
  await render();
  button("Manage Codex").focus();
  await click("Manage Codex");
  expect(button("Back to connections")).toBeUndefined();
  await click("Close");
  await act(() => new Promise(done => setTimeout(done, 20)));
  expect(document.activeElement).toBe(button("Manage Codex"));
});
