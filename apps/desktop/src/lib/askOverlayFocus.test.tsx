// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import mountAsk from "./askOverlay.js";

test("Browser Ask takes focus from a modal and returns it on Escape", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  onTestFinished(async () => {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  await act(async () => root.render(
    <Dialog open>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Continue with another agent</DialogTitle>
        <button>Destination agent</button>
      </DialogContent>
    </Dialog>,
  ));
  const button = document.querySelector<HTMLButtonElement>('[role="dialog"] button')!;
  button.focus();
  vi.spyOn(document, "elementFromPoint").mockReturnValue(button);
  const ask = mountAsk();
  onTestFinished(() => ask.stop());

  for (const type of ["mousedown", "mouseup"]) {
    button.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
  }
  const host = document.querySelector("carbon-annotate")!;
  expect(document.activeElement).toBe(host);

  // Chromium retargets focusout across the closed shadow root. Happy DOM exposes the textarea.
  button.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: host }));
  expect(document.activeElement).toBe(host);

  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
  expect(document.activeElement).toBe(button);
});
