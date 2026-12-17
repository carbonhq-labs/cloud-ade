// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { openUrl } from "@tauri-apps/plugin-opener";
import { loadOverview, type Overview } from "@/lib/workspaceCloud";
import { invoke } from "@/lib/transport";
import { HostedLogins } from "./HostedLogins";

vi.hoisted(() => vi.stubEnv("VITE_CARBON_CLOUD_URL", "https://cloud.example.test"));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));
vi.mock("@/lib/transport", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/transport")>(), invoke: vi.fn(),
}));
vi.mock("@/lib/workspaceCloud", () => ({ nativeMac: true, loadOverview: vi.fn() }));

const login = { id: "fixture-id", userCode: "ABCD-EFGH", verificationUri: "https://auth.openai.com/codex/device" };
const account = { pin: "fixture-private", label: "Sam" };
let root: ReturnType<typeof createRoot>;

afterEach(async () => {
  await act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function click(label: string) {
  const button = [...document.querySelectorAll("button")].find(b => b.textContent.trim() === label || b.getAttribute("aria-label") === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}

async function tick(ms = 2000) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

async function fixture() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const overview = { user: { id: "sam" }, versions: { github: "git-version" } } as unknown as Overview;
  const start = vi.fn(async () => login);
  const poll = vi.fn(async (): Promise<typeof account | null> => null);
  const save = vi.fn(async () => { overview.versions.chatgpt = "version"; });
  vi.mocked(invoke).mockImplementation(async cmd => {
    if (cmd === "agent_accounts") return [];
    if (cmd === "start_hosted_codex_login") return start();
    if (cmd === "poll_hosted_codex_login") return poll();
    if (cmd === "save_hosted_login") return save();
  });
  vi.mocked(loadOverview).mockResolvedValue(overview);
  await act(() => root.render(<StrictMode><HostedLogins workspace="one" overview={overview} done={() => {}} manage /></StrictMode>));
  await click("CodexConnect");
  expect(start).not.toHaveBeenCalled();
  return { start, poll, save };
}

it("offers device sign-in without a saved Mac login, then requires explicit consent for the verified account", async () => {
  const { start, poll, save } = await fixture();
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await click("Connect Codex");
  expect(start).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("start_hosted_codex_login", { owner: "sam", workspace: "one" }, "local");
  expect(document.body.textContent).toContain(login.userCode);
  await click("Copy code");
  expect(copy).toHaveBeenCalledWith(login.userCode);
  await click("Verification page");
  expect(openUrl).toHaveBeenCalledWith(login.verificationUri);
  await click("Copy link");
  expect(copy).toHaveBeenCalledWith(login.verificationUri);
  await tick();
  expect(invoke).toHaveBeenCalledWith("poll_hosted_codex_login", { id: login.id }, "local");
  expect(document.body.textContent).toContain("Waiting for Codex");
  poll.mockResolvedValue(account);
  await tick();
  expect(document.body.textContent).toContain("Sam");
  expect(document.body.textContent).not.toContain(login.userCode);
  expect(document.body.textContent).not.toContain(account.pin);
  expect(save).not.toHaveBeenCalled();
  await click("Use in Cloud");
  expect(invoke).toHaveBeenCalledWith("save_hosted_login", {
    endpoint: "https://cloud.example.test", owner: "sam", workspace: "one", provider: "chatgpt", previous: null, checked: account.pin,
  }, "local");
  expect(invoke).toHaveBeenCalledWith("cancel_hosted_codex_login", { id: login.id }, "local");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it.each(["Cancel", "Back to connections", "Close"])("stops a pending login via %s", async button => {
  const { poll } = await fixture();
  await click("Connect Codex");
  await click(button);
  await tick();
  expect(poll).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenCalledWith("cancel_hosted_codex_login", { id: login.id }, "local");
});

it("cancels a late device code after unmount", async () => {
  const { start, poll } = await fixture();
  let resolve!: (value: typeof login) => void;
  start.mockReturnValue(new Promise(done => { resolve = done; }));
  await click("Connect Codex");
  await act(() => root.render(null));
  await act(async () => resolve(login));
  await tick();
  expect(invoke).toHaveBeenCalledWith("cancel_hosted_codex_login", { id: login.id }, "local");
  expect(poll).not.toHaveBeenCalled();
});

it("expires an unanswered code even if a poll is blocked, then starts fresh", async () => {
  const { start, poll } = await fixture();
  poll.mockReturnValueOnce(new Promise(() => {}));
  await click("Connect Codex");
  await tick(15 * 60_000);
  expect(document.body.textContent).toContain("code expired");
  expect(document.body.textContent).not.toContain(login.userCode);
  expect(invoke).toHaveBeenCalledWith("cancel_hosted_codex_login", { id: login.id }, "local");
  await click("Try again");
  expect(start).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).toContain("Waiting for Codex");
});

it("retires the verified account when its confirmation expires", async () => {
  const { poll, save } = await fixture();
  poll.mockResolvedValue(account);
  await click("Connect Codex");
  await tick();
  expect(document.body.textContent).toContain("Use in Cloud");
  await tick(15 * 60_000);
  expect(document.body.textContent).not.toContain("Use in Cloud");
  expect(document.body.textContent).toContain("code expired");
  expect(save).not.toHaveBeenCalled();
});

it("keeps native errors private through retries and cancels a verified login", async () => {
  const { start, poll, save } = await fixture();
  start.mockRejectedValueOnce(account.pin).mockResolvedValueOnce({ ...login, verificationUri: "https://other.invalid" });
  await click("Connect Codex");
  expect(document.querySelector('[role="alert"]')?.textContent).not.toContain(account.pin);
  await click("Try again");
  expect(document.body.textContent).not.toContain(login.userCode);
  poll.mockRejectedValueOnce(account.pin).mockResolvedValue(account);
  await click("Try again");
  await tick();
  expect(document.querySelector('[role="alert"]')?.textContent).not.toContain(account.pin);
  await click("Try again");
  await tick();
  save.mockRejectedValueOnce(account.pin);
  await click("Use in Cloud");
  expect(document.querySelector('[role="alert"]')?.textContent).not.toContain(account.pin);
  vi.mocked(invoke).mockClear();
  await click("Cancel");
  expect(invoke).toHaveBeenCalledWith("cancel_hosted_codex_login", { id: login.id }, "local");
});
