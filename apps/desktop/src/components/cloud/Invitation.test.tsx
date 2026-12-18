// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import * as cloud from "@/lib/workspaceCloud";
import { ReviewInvitation } from "./Invitation";

it("requires explicit acceptance and never redeems a link twice after a failed refresh", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  onTestFinished(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const request = vi.spyOn(cloud, "request").mockResolvedValueOnce({ name: "Studio" }).mockResolvedValueOnce({ id: "team" });
  vi.spyOn(cloud, "loadOverview").mockRejectedValueOnce(new Error("Offline")).mockResolvedValue({} as cloud.Overview);
  const select = vi.spyOn(cloud, "selectWorkspace").mockImplementation(() => {});
  const close = vi.fn();
  await act(async () => root.render(<ReviewInvitation code="test" email="lin@example.test" close={close} />));
  expect(document.body.textContent).toContain("Join Studio?");
  expect(request.mock.calls).toEqual([["members/inspect", { code: "test" }]]);
  const click = (name: string) => act(async () => [...document.querySelectorAll("button")].find(b => b.textContent === name)!.click());
  await click("Join organization");
  expect(close).not.toHaveBeenCalled();
  await click("Refresh");
  expect(request.mock.calls.slice(1)).toEqual([["members/join", { code: "test" }]]);
  expect(select).toHaveBeenCalledWith("team");
  expect(close).toHaveBeenCalledOnce();
});
