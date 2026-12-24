// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { newLayer, type Document, type Layer } from "../document";
import { LayerNode } from "./parts";

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function draw(layers: Layer[], editing: string | null) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const doc: Document = { version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [], elements: layers };
  const childMap = new Map<string | null, Layer[]>();
  for (const l of layers) childMap.set(l.parent, [...(childMap.get(l.parent) ?? []), l]);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<LayerNode layer={layers[0]} doc={doc} childMap={childMap} editing={editing} />));
  const el = (id: string) => host.querySelector<HTMLElement>(`[data-layer="${id}"]`)!;
  return { el, unmount: () => act(async () => root.unmount()) };
}

it("paints a solid text as its colour, and the old clipped way while it is edited", async () => {
  const text = { ...newLayer("Text", "p", null, 0, 0), text: "Hello" };
  text.effects[0].fields.color = "#123456";
  const shown = await draw([text], null);
  expect(shown.el(text.id).style.color).toBe("#123456");
  expect(shown.el(text.id).style.backgroundClip).toBe("");
  await shown.unmount();
  const edited = await draw([text], text.id);
  expect(edited.el(text.id).style.color).toBe("transparent");
  expect(edited.el(text.id).style.backgroundClip).toBe("text");
  await edited.unmount();
});

it("draws a frame whose clip cuts nothing unclipped, and marks it for gestures", async () => {
  const frame = newLayer("Frame", "p", null, 0, 0);
  Object.assign(frame.style, { width: "200px", height: "100px", borderRadius: "16px" });
  const inside = newLayer("Rectangle", "p", frame.id, 20, 20);
  Object.assign(inside.style, { width: "100px", height: "50px" });
  const fits = await draw([frame, inside], null);
  expect(fits.el(frame.id).style.overflow).toBe("visible");
  expect(fits.el(frame.id).hasAttribute("data-idle-clip")).toBe(true);
  await fits.unmount();
  inside.x = 150;
  const spills = await draw([frame, inside], null);
  expect(spills.el(frame.id).style.overflow).toBe("hidden");
  expect(spills.el(frame.id).hasAttribute("data-idle-clip")).toBe(false);
  await spills.unmount();
});

it("draws a React layer in a still as its name, and starts no frame", async () => {
  const react = { ...newLayer("React", "p", null, 0, 0), name: "Counter" };
  const still = await draw([react], null);
  expect(still.el(react.id).textContent).toBe("React · Counter");
  expect(still.el(react.id).querySelector("iframe")).toBeNull();
  await still.unmount();
});
