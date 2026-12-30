// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { loadOverview, request, type Machine, type Overview } from "@/lib/workspaceCloud";
import { TooltipProvider } from "@/components/ui/tooltip";
import { invoke } from "@/lib/transport";
import { PrivateProjectSetup } from "./PrivateProjectSetup";
import { HostedLogins } from "./HostedLogins";
import { WorkerComposer } from "./WorkerComposer";

vi.hoisted(() => vi.stubEnv("VITE_CARBON_CLOUD_URL", "https://cloud.example.test"));
vi.mock("@/lib/transport", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/transport")>(), invoke: vi.fn(), listen: async () => () => {},
}));
vi.mock("@/lib/workspaceCloud", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/workspaceCloud")>(), canProvision: () => true,
  nativeMac: true, request: vi.fn(), loadOverview: vi.fn(),
}));

let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(() => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function fixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const overview = {
    user: { id: "sam" }, hosted: { setup: true }, macLogins: true, claudeSubscriptions: true, versions: {},
    sizes: [{ id: "small", weight: 1, cpu: 1, ram: 2 }], plans: [{ id: "plus", name: "Plus" }],
    workspaces: [{ id: "one", name: "Studio", plan: "plus", owner: true, projects: [{ id: "project", repo: "sam/demo" }] }],
  } as unknown as Overview;
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "agent_accounts") return ["codex","claude_code","grok","vibe","pi","fx"].map(harness =>
      ({ harness, installed: harness !== "fx", accounts: [] }));
    if (cmd === "list_acp_agents") return { agents: [{ installed: true, name: "Custom agent" }] };
    if (cmd === "hosted_claude_label") return "Personal";
    if (cmd === "hosted_login") return { label: "Sam", pin: "checked" };
    if (cmd === "save_hosted_login") {
      const { provider } = args as { provider: keyof Overview["versions"] };
      overview.versions[provider] = "version";
    }
  });
  vi.mocked(loadOverview).mockResolvedValue(overview);
  vi.mocked(request).mockResolvedValue({ ticket: "ticket" });
  return overview;
}

async function click(label: string) {
  const button = [...document.querySelectorAll("button")].find(b => b.textContent.trim() === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}

async function fill(name: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(`[name="${name}"],[aria-label="${name}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("connects GitHub first, guides installed agents and submits no keys with the project", async () => {
  const overview = fixture();
  await act(() => root.render(<PrivateProjectSetup workspace="one" overview={overview} />));
  expect(document.body.textContent).toContain("gh auth login --hostname github.com");
  for (const name of ["Claude","Codex","Grok Build","Mistral Vibe","pi","Custom agent"]) expect(document.body.textContent).toContain(name);
  expect(document.body.textContent).not.toContain("fx");
  expect(document.querySelector('[name="repo"]')).toBeNull();
  await click("Run in Terminal");
  expect(invoke).toHaveBeenCalledWith("run_gh_login", { server: null }, "local");
  await click("Check sign-in");
  await click("Use in Cloud");
  expect(document.body.textContent).toContain("Connect Codex");
  expect(document.body.textContent).not.toContain("codex login");
  await click("Check Mac sign-in");
  expect(invoke).toHaveBeenCalledWith("hosted_login", { provider: "chatgpt" }, "local");
  await click("Use in Cloud");
  await click("Connect Claude");
  expect(document.body.textContent).toContain("claude setup-token");
  expect(document.querySelector<HTMLInputElement>('[name="token"]')?.type).toBe("password");
  await fill("token", "fixture-private");
  await fill("label", "Personal");
  await click("Verify and connect");
  expect(invoke).toHaveBeenCalledWith("save_hosted_login", expect.objectContaining({
    owner: "sam", provider: "claude_subscription", token: "fixture-private", label: "Personal",
  }), "local");
  await click("Continue to project");
  expect(document.querySelectorAll('[type="password"]')).toHaveLength(0);
  await fill("repo", "sam/demo");
  await click("Create private project");
  expect(request).toHaveBeenCalledWith("provision", { repo: "sam/demo", useAccounts: true, initialize: "", branch: "", variables: {} }, "ticket");
  expect(JSON.stringify(vi.mocked(request).mock.calls)).not.toContain("fixture-private");
  expect(JSON.stringify(localStorage)).not.toContain("fixture-private");
});

it.each([["chatgpt","codex"],["claude_subscription","claude_subscription"]])("pins %s instead of the API key", async (provider, agent) => {
  const overview = fixture();
  overview.versions = { [provider]: "subscription-version", anthropic: "api-version", github: "git-version" };
  vi.mocked(request).mockImplementation(async (path, data) =>
    path === "desktop/receipt" ? { ...data, action: "create", state: "failed", status: 409 } : {});
  await act(() => root.render(<WorkerComposer overview={overview} workspace="one" />));
  await fill("Task", "Count files");
  await click("Start task");
  expect(request).toHaveBeenCalledWith("desktop/create", expect.objectContaining({
    agent, consent: expect.objectContaining({ model: "subscription-version", github: "git-version" }),
  }));
});

it("never bills the API key for a machine whose own sign-in is gone", async () => {
  const overview = fixture();
  overview.versions = { anthropic: "api-version", github: "git-version" };
  const machine = { id: "atom", kind: "atom", state: "stopped", creator: "sam", size: "small", project: "project", harness: "claude_code", modelProvider: "claude_subscription" };
  const show = (modelProvider: string) => act(() => root.render(<TooltipProvider><WorkerComposer key={modelProvider} overview={overview} workspace="one" machine={{ ...machine, modelProvider } as Machine} /></TooltipProvider>));
  await show("anthropic");
  expect(document.body.textContent).toContain("Anthropic bills");
  await show("claude_subscription");
  expect(document.body.textContent).not.toContain("Anthropic bills");
});

it("says to connect an agent only while none is saved", async () => {
  const overview = fixture();
  await act(() => root.render(<HostedLogins overview={overview} workspace="one" done={() => {}} />));
  expect(document.body.textContent).toContain("to run private tasks");
  await act(() => root.render(<HostedLogins overview={{ ...overview, agentLogins: ["devin"], versions: { devin: "v" } }} workspace="one" done={() => {}} />));
  expect(document.body.textContent).not.toContain("to run private tasks");
});

it("keeps a missing Claude login from starting compute or falling back to an API key", async () => {
  const overview = fixture();
  overview.versions = { claude_subscription: "new-version", anthropic: "api-version", github: "git-version" };
  vi.mocked(invoke).mockResolvedValue(null);
  await act(() => root.render(<WorkerComposer overview={overview} workspace="one" />));
  await fill("Task", "Count files");
  await click("Start task");
  expect(invoke).toHaveBeenCalledWith("hosted_claude_label", expect.objectContaining({ version: "new-version" }), "local");
  expect(document.body.textContent).toContain("Reconnect Claude on this Mac");
  expect(request).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
});

it("hands only a claimed Claude receipt to the native Mac on the user's behalf", async () => {
  const overview = fixture();
  overview.versions = { claude_subscription: "login", github: "git" };
  vi.mocked(request).mockImplementation(async (path, data) =>
    path === "desktop/receipt" ? { ...data, action: "create", state: "claimed", login: { key: "webview-key" } } : {});
  await act(() => root.render(<WorkerComposer overview={overview} workspace="one" />));
  await fill("Task", "Count files");
  await click("Start task");
  expect(invoke).toHaveBeenCalledWith("deliver_hosted_claude", {
    endpoint: "https://cloud.example.test", owner: "sam", workspace: "one", project: "project", requestId: expect.any(String),
  }, "local");
  expect(JSON.stringify(vi.mocked(request).mock.calls)).not.toContain("needsMac");
  expect(document.body.textContent).toContain("Keep this window open");
});

it("checks the Cloud binding before marking Claude connected, even after changing versions", async () => {
  const overview = fixture();
  overview.versions = { claude_subscription: "first", github: "git", chatgpt: "codex" };
  const render = () => root.render(<HostedLogins overview={overview} workspace="one" done={() => {}} />);
  const row = () => [...document.querySelectorAll("button[aria-expanded]")].find(b => b.textContent?.startsWith("Claude"))!;
  await act(async () => render());
  expect(row().textContent).toContain("Saved in Cloud");
  expect(row().textContent).not.toContain("on this Mac");
  expect(document.body.textContent?.match(/Saved in Cloud/g)).toHaveLength(3);

  let finish!: (value: null) => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise<null>(resolve => { finish = resolve; }));
  overview.versions = { ...overview.versions, claude_subscription: "second" };
  await act(async () => render());
  expect(row().textContent).toContain("Checking…");
  await act(async () => finish(null));
  expect(row().textContent).toContain("Reconnect");
  expect(row().querySelector(".lucide-check")).toBeNull();

  overview.versions = { github: "git" };
  await act(async () => render());
  expect(row().textContent).toBe("ClaudeConnect");
});
