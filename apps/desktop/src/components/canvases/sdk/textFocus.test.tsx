// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { newLayer, type Document } from "../document";
import { LayerNode, type CanvasSdkApi } from "./parts";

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

it("goes on editing a text when a component nobody entered grabs focus", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const layer = { ...newLayer("Text", "p", null, 0, 0), text: "Hello" };
  const doc: Document = { version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [], elements: [layer] };
  document.body.innerHTML = '<div class="cs-board"><div></div><iframe inert srcdoc="<p>"></iframe></div>';
  const frame = document.querySelector("iframe")!;
  const leave = vi.fn(), write = vi.fn();
  const api = { attach: () => () => {}, holdStart: () => {}, leave, write } as unknown as CanvasSdkApi;
  const root = createRoot(document.querySelector(".cs-board > div")!);
  await act(async () => root.render(<LayerNode layer={layer} doc={doc} childMap={new Map([[null, [layer]]])} editing={layer.id} api={api} />));
  const text = document.querySelector<HTMLElement>(".cs-text")!;
  const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 5))));
  // The browser names no related target when focus crosses into a frame.
  const active = vi.spyOn(document, "activeElement", "get").mockReturnValue(frame);
  text.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  await settle();
  expect(leave).not.toHaveBeenCalled();
  active.mockReturnValue(document.body);
  text.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  await settle();
  expect(leave).toHaveBeenCalledTimes(1);
  active.mockRestore();
  // Code that blurs it reads the document next, so that one ends the edit at once.
  text.focus();
  text.blur();
  expect(leave).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
});
