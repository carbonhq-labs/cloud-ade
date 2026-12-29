// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { selectWorkspace, useCloudAccount } from "@/lib/workspaceCloud";
import { setMode } from "@/hooks/useTheme";
import ProfileMenu from "./ProfileMenu";

vi.mock("@/lib/workspaceCloud", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/workspaceCloud")>(),
  get managedCloud() { return managedCloud; },
  useCloudAccount: vi.fn(),
  selectWorkspace: vi.fn(),
}));
vi.mock("@/hooks/useTheme", () => ({
  setMode: vi.fn(),
  useTheme: () => ({ theme: "default", mode: "light", setMode }),
}));

const onSettings = vi.fn();
let managedCloud: boolean;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const items = () => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
const item = (text: string) => items().find(row => row.textContent.trim() === text)!;
const press = (node: HTMLElement, key: string) => act(async () => {
  node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
});

async function open(account: "hosted" | "shared" | "free" | "signedOut" | "local", setup = true) {
  managedCloud = account !== "local";
  const plan = { id: "plus", name: "Carbon Plus", minutes: 100 };
  const w = { id: "one", plan: plan.id, name: "First Workspace", logo: "data:image/png;base64,AA==", owner: true, projects: setup ? [{}] : [], used: 120, reserved: 300 };
  const overview = {
    plans: [plan, { id: "pro", name: "Carbon Pro", minutes: 200 }],
    workspaces: account === "free" ? [] : [w, { id: "two", name: "Other workspace", owner: false, plan: "pro" }],
    hosted: account === "hosted" ? { setup: true, enrollment: true } : undefined,
  };
  vi.mocked(useCloudAccount).mockReturnValue((account === "local" || account === "signedOut" ? { hasSession: false } : {
    overview, hasSession: true, ...(account === "free" ? {} : { w, plan }),
  }) as ReturnType<typeof useCloudAccount>);
  await act(async () => root.render(<TooltipProvider>
    <ProfileMenu profile={{ name: "Sam", avatar: null }} onProfile={vi.fn()} onSettings={onSettings} />
  </TooltipProvider>));
  await press(host.querySelector("button")!, "ArrowDown");
}

it("switches between hosted workspaces, including shared ones, without offering a second owned workspace", async () => {
  await open("hosted");
  expect(useCloudAccount).toHaveBeenCalledWith(true);
  expect(item("Finish setting up")).toBeUndefined();
  await press(item("Switch organization"), "ArrowRight");
  const rows = items().filter(row => row.role === "menuitemradio" || row.getAttribute("role") === "menuitemradio");
  expect(rows.map(row => row.getAttribute("aria-checked"))).toEqual(["true", "false"]);
  expect(rows[0].textContent).toBe("First WorkspacePlus");
  expect(rows[0].querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,AA==");
  expect(rows[1].textContent).toBe("OWOther workspacePro");
  expect(item("My account")).toBeUndefined();
  expect(item("Workspace settings")).toBeUndefined();
  expect(item("Create or join workspace").getAttribute("aria-disabled")).toBe("true");
  await act(async () => rows[1].click());
  expect(selectWorkspace).toHaveBeenCalledWith("two");
});

it("enables Create or join workspace on shared Cloud", async () => {
  await open("shared");
  await press(item("Switch organization"), "ArrowRight");
  expect(item("Workspace settings")).toBeDefined();
  expect(item("Create or join workspace").getAttribute("aria-disabled")).not.toBe("true");
});

it("opens the existing Profile settings for signed-out users", async () => {
  await open("signedOut");
  expect(item("Create an account")).toBeUndefined();
  expect(item("Upgrade plan")).toBeUndefined();
  await act(async () => item("Log in").click());
  expect(onSettings).toHaveBeenCalledWith("personalProfile");
});

it("offers Cloud plans in Billing instead of a generic setup link for Free users", async () => {
  await open("free");
  expect(item("Log in")).toBeUndefined();
  expect(item("Finish setting up")).toBeUndefined();
  await act(async () => item("Upgrade plan").click());
  expect(onSettings).toHaveBeenCalledWith("workspaceBilling");
});

it("resumes paid project setup in Projects & setup", async () => {
  await open("hosted", false);
  expect(item("Upgrade plan")).toBeUndefined();
  await act(async () => item("Finish setting up").click());
  expect(onSettings).toHaveBeenCalledWith("workspaceProjects");
});

it.each(["hosted", "shared", "local"] as const)("opens the usage dashboard from %s", async mode => {
  await open(mode);
  await act(async () => item("Usage").click());
  expect(onSettings).toHaveBeenCalledWith("workspaceUsage");
});

it("changes appearance from a standalone menu without account controls", async () => {
  await open("local");
  expect(item("Log in")).toBeUndefined();
  expect(item("Upgrade plan")).toBeUndefined();
  expect(item("Log out")).toBeUndefined();
  expect(item("Switch organization")).toBeUndefined();
  await press(item("Appearance"), "ArrowRight");
  await act(async () => item("Dark").click());
  expect(setMode).toHaveBeenCalledWith("dark");
});

it("opens shortcuts from Support", async () => {
  await open("local");
  await press(item("Support"), "ArrowRight");
  await act(async () => item("Keyboard shortcuts").click());
  expect(onSettings).toHaveBeenCalledWith("shortcuts");
});
