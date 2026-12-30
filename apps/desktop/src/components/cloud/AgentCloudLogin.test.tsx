// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@/lib/transport";
import { loadOverview, type Overview } from "@/lib/workspaceCloud";
import type { LoginAgent } from "@/lib/cloudAccounts";
import AgentCloudLogin from "./AgentCloudLogin";

vi.mock("@/lib/transport", async original => ({ ...await original<typeof import("@/lib/transport")>(), invoke: vi.fn() }));
vi.mock("@/lib/workspaceCloud", async original => ({ ...await original<typeof import("@/lib/workspaceCloud")>(), nativeMac: true, loadOverview: vi.fn() }));

let root: ReturnType<typeof createRoot>;
let overview: Overview;
let account: { pin: string; label: string } | null;
const calls = (name: string) => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === name).map(([, args]) => args);
const button = (label: string) => [...document.querySelectorAll("button")].find(b => b.textContent?.trim() === label);
const click = (label: string) => act(async () => button(label)!.click());
const show = (id: LoginAgent) => act(async () => root.render(<AgentCloudLogin overview={{ ...overview }} workspace="one" id={id} />));
const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(1600); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  account = null;
  overview = { user: { id: "sam" }, versions: {}, agentLogins: ["grok_subscription", "pi_keys", "antigravity", "devin"] } as unknown as Overview;
  vi.mocked(loadOverview).mockImplementation(async () => overview);
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    const { provider, checked } = (args ?? {}) as { provider: "grok_subscription"; checked: string | null };
    if (cmd === "start_hosted_agent_login") return { id: "login", url: "https://accounts.example", code: provider === "grok_subscription" ? "ABCD-1234" : null };
    if (cmd === "poll_hosted_login" || cmd === "hosted_login") return account;
    if (cmd === "save_hosted_login") overview = { ...overview, versions: checked ? { [provider]: "v1" } : {} };
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("signs in to Grok in the browser, then saves only what the reader confirms", async () => {
  await show("grok");
  await click("Sign in");
  expect(document.body.textContent).toContain("ABCD-1234");
  await poll();
  expect(document.body.textContent).toContain("Waiting for you to approve it");
  account = { pin: "device:1", label: "sam@example.test" };
  await poll();
  expect(document.body.textContent).toContain("sam@example.test");
  expect(calls("save_hosted_login")).toEqual([]);
  await click("Use in Cloud");
  expect(calls("save_hosted_login")).toEqual([expect.objectContaining({ provider: "grok_subscription", owner: "sam", workspace: "one", previous: null, checked: "device:1" })]);
  await show("grok");
  expect(document.body.textContent).toContain("Saved in Cloud");
});

it("passes on the code Google shows", async () => {
  await show("acp:antigravity-acp");
  await click("Sign in");
  const input = document.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "4/code");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Continue");
  expect(calls("answer_hosted_login")).toEqual([{ id: "login", code: "4/code" }]);
  expect(document.body.textContent).toContain("Finishing sign-in");
});

it("drops the pending sign-in when the panel closes or the sign-in ends", async () => {
  await show("grok");
  await click("Sign in");
  vi.mocked(invoke).mockRejectedValueOnce("ended");
  await poll();
  expect(document.querySelector("[role=alert]")?.textContent).toContain("didn’t finish");
  await click("Sign in");
  expect(calls("cancel_hosted_login")).toEqual([{ id: "login" }]);
  await act(async () => root.render(null));
  expect(calls("cancel_hosted_login")).toHaveLength(2);
});

it("takes pi's keys from this Mac, says when there are none, and shows why Cloud refused one", async () => {
  await show("pi");
  await click("Check sign-in");
  expect(document.querySelector("[role=alert]")?.textContent).toContain("pi has no Anthropic, OpenAI or xAI API key");
  account = { pin: "hash", label: "OpenAI, xAI" };
  await click("Check sign-in");
  expect(document.body.textContent).toContain("OpenAI, xAI");
  vi.mocked(invoke).mockRejectedValueOnce("xAI key saved in pi: Check this key.");
  await click("Use in Cloud");
  expect(document.querySelector("[role=alert]")?.textContent).toBe("xAI key saved in pi: Check this key.");
});

it("only disconnects a sign-in Cloud no longer offers", async () => {
  overview.versions = { devin: "v1" };
  overview.agentLogins = [];
  await show("acp:devin");
  expect(document.body.textContent).toContain("Devin isn’t available on Cloud right now");
  expect(button("Check for changes")).toBeUndefined();
  expect(button("Disconnect from Cloud")).toBeDefined();
});

it("asks before taking a sign-in off Cloud", async () => {
  overview.versions = { devin: "v1" };
  await show("acp:devin");
  await click("Disconnect from Cloud");
  expect(calls("save_hosted_login")).toEqual([]);
  await click("Disconnect");
  expect(calls("save_hosted_login")).toEqual([expect.objectContaining({ provider: "devin", previous: "v1", checked: null })]);
});
