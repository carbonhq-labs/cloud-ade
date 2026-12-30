// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SessionExpirySettings from "./SessionExpirySettings";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/lib/transport", () => ({ invoke }));
vi.mock("@/lib/analytics", () => ({ trackSetting: vi.fn() }));

let root: ReturnType<typeof createRoot>;
const button = (text: string) => [...document.querySelectorAll("button")].find(b => b.textContent === text)!;
const click = (text: string) => act(async () => button(text).click());
const waitPreview = () => act(async () => { await vi.advanceTimersByTimeAsync(260); });

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  invoke.mockReset().mockImplementation(async (cmd: string) => {
    if (cmd === "session_expiry") return 0;
    if (cmd === "preview_session_expiry") return { settled: 12, eligible: 2, logs: 12000, titles: ["Fix layout", "Check tests"] };
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<SessionExpirySettings />));
});
afterEach(async () => {
  await act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("previews, cancels and only writes on confirmation or disabling", async () => {
  expect(document.body.textContent).toContain("Never");
  await click("Set up…");
  expect(button("Enable automatic deletion").disabled).toBe(true);
  await waitPreview();
  expect(document.body.textContent).toContain("2 of 12");
  expect(document.body.textContent).toContain("Fix layout");
  await click("Cancel");
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(["session_expiry", "preview_session_expiry"]);
  await click("Set up…");
  await waitPreview();
  await click("Enable automatic deletion");
  expect(invoke).toHaveBeenLastCalledWith("set_session_expiry", { days: 30 });
  expect(document.body.textContent).toContain("After 30 days");
  await click("Turn off");
  expect(invoke).toHaveBeenLastCalledWith("set_session_expiry", { days: 0 });
  expect(document.body.textContent).toContain("Never");
});

it("invalidates old counts and keeps the saved choice if a write fails", async () => {
  await click("Set up…");
  await waitPreview();
  const field = document.querySelector("input")!;
  const enter = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await enter("0");
  expect(button("Enable automatic deletion").disabled).toBe(true);
  await enter("17");
  expect(button("Enable automatic deletion").disabled).toBe(true);
  await waitPreview();
  expect(invoke).toHaveBeenLastCalledWith("preview_session_expiry", { days: 17 });
  invoke.mockRejectedValueOnce("disk full");
  await click("Enable automatic deletion");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t save");
  await click("Cancel");
  expect(document.body.textContent).toContain("Never");
});
