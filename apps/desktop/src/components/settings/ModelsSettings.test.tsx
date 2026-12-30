// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import ModelsSettings from "./ModelsSettings";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/lib/transport", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/transport")>(), invoke: vi.fn(async () => null), listen: async () => () => {},
}));
vi.mock("@/lib/workspaceCloud", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/workspaceCloud")>(), request, loadOverview: async () => ({}), useCloudPlan: () => false,
  useCloudAccount: () => ({ overview: { user: { id: "sam" }, versions: {} }, w: { id: "one", modelSettings: true } }),
}));
vi.mock("@/components/composer/ModelSelector", () => ({ default: () => null }));

let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("holds the organization's settings while a personal change saves, since both share a revision", async () => {
  const state = { admin: true, personal: [], organization: [], spread: false, allowPersonal: true, allowOverride: false,
    fallback: "next", override: null, disabled: [], revision: "1" };
  let finish!: (value: unknown) => void;
  request.mockImplementation(async (path: string, body: { models: { op?: string } }) => path === "onboarding/setup" ? { ticket: "t" }
    : body.models.op === "read" ? state : new Promise(done => { finish = done; }));
  await act(async () => root.render(<TooltipProvider><ModelsSettings /></TooltipProvider>));
  const organization = document.querySelector<HTMLButtonElement>("#members-personal")!;
  expect(organization.matches(":disabled")).toBe(false);
  await act(async () => document.querySelector<HTMLButtonElement>("#spread-usage")!.click());
  expect(organization.closest("fieldset:disabled")).not.toBeNull();
  expect(organization.closest("fieldset.contents")).toHaveProperty("disabled", true);
  await act(async () => finish({ ...state, spread: true, revision: "2" }));
  expect(organization.closest("fieldset:disabled")).toBeNull();
});
