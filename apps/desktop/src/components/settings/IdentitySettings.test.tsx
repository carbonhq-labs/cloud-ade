// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import * as workflows from "@/components/cloud/PrivateWorkflow";
import { TooltipProvider } from "@/components/ui/tooltip";
import * as cloud from "@/lib/workspaceCloud";
import IdentitySettings, { domainName } from "./IdentitySettings";

const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")]
  .find(b => (b.getAttribute("aria-label") || b.textContent) === label);
const click = (label: string) => act(async () => button(label)!.click());
async function type(value: string) {
  const input = document.querySelector<HTMLInputElement>("[role=dialog] input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const submit = () => act(async () => document.querySelector<HTMLFormElement>("[role=dialog] form")!.requestSubmit());

let root: ReturnType<typeof createRoot> | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const record = (domain: string, verified: number | null = null, missing: number | null = null,
  created = Math.floor(Date.now() / 1000)): cloud.Domain => ({
  domain, host: "_carbon-verification." + domain, type: "TXT", value: "carbon-domain-verification=abc", created,
  verified, checked: verified, missing,
});

/// `domains: null` is a reader the server sends none to.
function fixture({ hosted = false, owner = true, domains = [] as cloud.Domain[] | null } = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const w = { id: "studio", name: "Studio", plan: "plus", owner, admin: owner, domains: domains ?? undefined } as cloud.Workspace;
  const overview = { user: { id: "me", name: "Me" }, workspaces: [w], ...hosted && { hosted: {}, privateTasks: true, workflows: true } } as
    unknown as cloud.Overview;
  vi.spyOn(cloud, "loadOverview").mockResolvedValue(overview);
  const render = () => act(async () => root!.render(<TooltipProvider><IdentitySettings w={w} overview={overview} /></TooltipProvider>));
  return { w, overview, render };
}

it("tidies typed domains the way the server stores them", () => {
  expect(domainName("  @Acme.Example. ")).toBe("acme.example");
});

it("adds a domain, shows its TXT record, verifies it and says so", async () => {
  const { w, render } = fixture();
  const request = vi.spyOn(cloud, "request").mockImplementation(async (path, data) => {
    const { domain } = data as { domain: string };
    if (path === "domainAdd") w.domains = [record(domain)];
    if (path === "domainVerify") w.domains = [record(domain, 100)];
    return w.domains![0] as never;
  });
  await render();
  expect(text()).toContain("No domains yet");
  await click("Add domain");
  await type("Carbonhq.sh");
  expect(text()).toContain("prove you own carbonhq.sh");
  await submit();
  expect(request).toHaveBeenCalledWith("domainAdd", { workspace: "studio", domain: "carbonhq.sh" });
  await render();
  expect(text()).toContain("_carbon-verification.carbonhq.sh");
  expect(text()).toContain("Waiting for DNS");
  await click("Verify");
  expect(request).toHaveBeenCalledWith("domainVerify", { workspace: "studio", domain: "carbonhq.sh" });
  await render();
  expect(document.querySelector("[role=status]")?.textContent).toContain("carbonhq.sh verified");
  expect(text()).toContain("Verified");
  expect(text()).toContain("Google Workspace, Okta");
});

it("names a hosted refusal by its status, since the worker's receipt carries no sentence", async () => {
  const { render } = fixture({ hosted: true, domains: [record("acme.test")] });
  const read = vi.spyOn(workflows, "readWorkflow").mockRejectedValue(
    Object.assign(new Error("Check the current project, connections and machine rate before trying again."), { status: 409, receipt: true }));
  await render();
  await act(async () => document.querySelector<HTMLButtonElement>(".identity-domain")!.click());
  await click("Verify");
  expect(read).toHaveBeenCalledWith("studio", "domainVerify", { domain: "acme.test" }, expect.any(Function));
  expect(document.querySelector("[role=dialog] [role=alert]")?.textContent).toMatch(/^No matching TXT record yet/);
});

it("warns before verification lapses, says when Cloud stopped checking, and keeps domains away from members", async () => {
  const lapsing = fixture({ domains: [record("acme.test", 100, 200), record("gone.test", null, 200, 1), record("old.test", null, null, 1)] });
  await lapsing.render();
  const rows = [...document.querySelectorAll(".identity-row")].map(r => r.textContent);
  expect(rows[0]).toContain("Record missing");
  expect(rows[1]).toContain("Lapsed");
  expect(rows[2]).toContain("Not verified");
  // The name stays a button to a screen reader, inside its cell rather than standing in for it.
  expect(document.querySelector(".identity-domain")?.getAttribute("role")).toBeNull();
  expect(document.querySelector(".identity-domain")?.parentElement?.getAttribute("role")).toBe("cell");
  await act(async () => root!.unmount());
  await fixture({ owner: false, domains: null }).render();
  expect(text()).toContain("Only the owner and admins manage domains.");
  expect(button("Add domain")).toBeUndefined();
});
