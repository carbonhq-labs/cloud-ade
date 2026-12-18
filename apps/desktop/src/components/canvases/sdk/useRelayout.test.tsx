// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newLayer, type Document, type Layer } from "../document";
import { useRelayout } from "./useRelayout";

const a = newLayer("Frame", "p", null, 0, 0),
  b = newLayer("Frame", "p", null, 400, 0),
  c = newLayer("Frame", "p", null, 800, 0);
const doc: Document = { version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [], elements: [a, b, c] };
const api = { relayout: vi.fn() };

function Probe({ drawn, editing = null }: { drawn: Layer[]; editing?: string | null }) {
  useRelayout(api, drawn, doc, editing, null);
  return null;
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const draw = (drawn: Layer[], editing: string | null = null) => act(async () => root.render(<Probe drawn={drawn} editing={editing} />));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.relayout.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("asks for no relayout when a pick redraws the board with the same layers", async () => {
  await draw([a, b]);
  expect(api.relayout).toHaveBeenCalledTimes(1);
  // The board builds a fresh array on every pick, holding the same layers.
  await draw([a, b]);
  await draw([a, b]);
  expect(api.relayout).toHaveBeenCalledTimes(1);
});

it("asks for a relayout when the drawn layers or the edited text change", async () => {
  await draw([a, b]);
  await draw([a, b, c]);
  expect(api.relayout).toHaveBeenCalledTimes(2);
  await draw([a, c]);
  expect(api.relayout).toHaveBeenCalledTimes(3);
  await draw([a, c], a.id);
  expect(api.relayout).toHaveBeenCalledTimes(4);
});
