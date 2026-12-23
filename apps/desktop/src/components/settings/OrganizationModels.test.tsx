// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import OrganizationModels from "./OrganizationModels";
import type ModelConnectionDrawer from "./ModelConnectionDrawer";
import type { Action, Connection, ModelState } from "./modelConnections";

const draft = { name: "Team", provider: "openai", baseUrl: "https://api.openai.com/v1", models: ["gpt-5.5"], headers: [], apiKey: "" };
vi.mock("./ModelConnectionDrawer", () => ({
  ProviderIcon: () => null,
  default: ({ save, check, close }: ComponentProps<typeof ModelConnectionDrawer>) =>
    <button onClick={async () => { await check(draft); await save(draft); close(); }}>Accept</button>,
}));

let root: ReturnType<typeof createRoot>;
let state: ModelState;
const change = vi.fn<(action: Action) => Promise<void>>();
const check = vi.fn(async () => ["gpt-5.5"]);
const button = (label: string) => [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") || b.textContent) === label)!;
const click = (el: HTMLElement) => act(async () => el.click());
const input = (label: string) => document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
const render = () => act(async () => root.render(<OrganizationModels state={state} check={check} change={change} catalog={["opus"]} />));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const team: Connection = {
    id: "org", name: "Team", provider: "openai", baseUrl: "https://api.openai.com/v1",
    models: ["gpt-5.5"], headerNames: [], enabled: true,
  };
  state = {
    admin: true, personal: [{ ...team, id: "mine", name: "My key" }], organization: [team],
    spread: false, allowPersonal: true, allowOverride: false, fallback: "next", override: null, disabled: [],
  };
  change.mockResolvedValue(undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("checks and saves a connection in the chosen scope and keeps billing disabled", async () => {
  await render();
  for (const scope of ["personal", "organization"]) {
    await click(button(`Add ${scope} connection`));
    await click(button("Accept"));
    expect(check).toHaveBeenLastCalledWith(draft, undefined);
    expect(change).toHaveBeenLastCalledWith({ op: "save", scope, draft });
  }
  expect(button("Included usage fallback").disabled).toBe(true);
});

it("applies member rules without hiding existing connections", async () => {
  state = { ...state, admin: false, allowPersonal: false, allowOverride: true };
  await render();
  expect(button("Add organization connection").disabled).toBe(true);
  expect(button("Add personal connection").disabled).toBe(true);
  expect(button("Organization fallback").disabled).toBe(true);
  expect(button("My fallback").disabled).toBe(false);
  expect(document.querySelector<HTMLButtonElement>("#members-override")?.disabled).toBe(true);
  expect(input("Enable opus").disabled).toBe(true);
  expect(document.querySelector("tbody")?.textContent).not.toContain("My key");
  expect(document.querySelector("tbody")?.textContent).toContain("Team");
  await click(button("Remove My key"));
  expect(change).not.toHaveBeenCalled();
  await click(button("Remove"));
  expect(change).toHaveBeenLastCalledWith({ op: "remove", id: "mine" });
});

it("uses the chosen order and disables models for every connection serving them", async () => {
  await render();
  expect(document.querySelector("tbody")?.textContent).toContain("My key, Team");
  await click(input("Enable gpt-5.5"));
  expect(change).toHaveBeenLastCalledWith({ op: "policy", patch: { disabled: ["gpt-5.5"] } });
  state = { ...state, disabled: ["gpt-5.5"] };
  await render();
  expect(input("Enable all models").getAttribute("aria-checked")).toBe("mixed");
  await click(input("Enable all models"));
  expect(change).toHaveBeenLastCalledWith({ op: "policy", patch: { disabled: [] } });
  await click(document.getElementById("spread-usage")!);
  expect(change).toHaveBeenLastCalledWith({ op: "policy", patch: { spread: true } });
  await click(document.getElementById("members-personal")!);
  expect(change).toHaveBeenLastCalledWith({ op: "policy", patch: { allowPersonal: false } });
});

it("surfaces failed changes and requires confirmation before removing the selected key", async () => {
  await render();
  change.mockRejectedValueOnce(new Error("Permission denied"));
  await click(button("Use Team"));
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("Permission denied");
  expect(change).toHaveBeenCalledWith({ op: "toggle", id: "org" });
  await act(async () => { button("Manage Team").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
  await click([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === "Remove connection")!);
  expect(change).toHaveBeenCalledTimes(1);
  await click(button("Remove"));
  expect(change).toHaveBeenLastCalledWith({ op: "remove", id: "org" });
});

it("limits bulk changes to search results and preserves other disabled models", async () => {
  state = { ...state, disabled: ["opus"] };
  await render();
  const search = input("Search models");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "team");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(document.querySelector("tbody")?.textContent).not.toContain("opus");
  await click(input("Enable matching models"));
  expect(change).toHaveBeenLastCalledWith({ op: "policy", patch: { disabled: ["opus", "gpt-5.5"] } });
});
