// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { newLayer, type Document } from "../document";
import { LayerNode } from "./parts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("focuses a text for editing without scrolling it into view", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // A scroll there would move every child of a clipped frame with no relayout to follow it.
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  const layer = { ...newLayer("Text", "p", null, 0, 0), text: "Hello" };
  const doc: Document = { version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [], elements: [layer] };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<LayerNode layer={layer} doc={doc} childMap={new Map([[null, [layer]]])} editing={layer.id} />));
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(focus.mock.calls.every(([options]) => options?.preventScroll === true)).toBe(true);
  await act(async () => root.unmount());
});
