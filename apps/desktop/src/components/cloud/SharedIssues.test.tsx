// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import * as cloud from "@/lib/workspaceCloud";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SharedIssues } from "./SharedIssues";

let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shows the hosted workspace's issues, and nothing where the service keeps none", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const user = { id: "mia", name: "Mia", email: "mia@example.test" };
  const w = { id: "org", name: "Studio", plan: "plus", owner: false, members: [user], sources: [],
    workflow: { prefix: "ST", states: ["Open", "Done"], labels: ["Bug"] } } as unknown as cloud.Workspace;
  const overview = { user, workspaces: [w], hosted: { enrollment: true, checkout: true, setup: true } } as unknown as cloud.Overview;
  // A hosted workspace answers only to whoever asks for the one that is billed.
  vi.spyOn(cloud, "useCloudAccount").mockImplementation(scope =>
    ({ overview, w: scope === true ? w : undefined, hasSession: true, ready: true, signup: null, plan: undefined }));
  const request = vi.spyOn(cloud, "request").mockResolvedValue([
    { id: "a", kind: "issue", title: "Fix the count", revision: 1, creator: "olive", state: "Open", assignee: "mia", number: 3, labels: ["Bug"] }]);
  const render = () => act(async () => root.render(<TooltipProvider><SharedIssues inline /></TooltipProvider>));
  await render();
  expect(document.body.textContent).toBe("");
  expect(request).not.toHaveBeenCalled();
  overview.issues = true;
  await render();
  expect(request).toHaveBeenCalledWith("sharedList", { workspace: "org" });
  expect(document.body.textContent).toContain("Fix the count");
  expect(document.body.textContent).toContain("ST-3 · Bug · Open · Mia");
  expect(document.querySelector('[aria-label="Delete Fix the count"]')).toBeNull();
});
