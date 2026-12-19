// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { newLayer } from "./document";

afterEach(() => vi.restoreAllMocks());

it("lists a plain text's authored styles for agents as before it was painted as a colour", async () => {
  Object.defineProperty(document, "fonts", { configurable: true, value: { load: async () => [] } });
  // Lists nothing itself and answers any name it is asked for, so what comes back is exactly the
  // authored property list the command reads on top of the computed ones.
  vi.spyOn(window, "getComputedStyle").mockReturnValue({ length: 0, getPropertyValue: (name: string) => "<" + name + ">" } as unknown as CSSStyleDeclaration);
  const agent = (0, eval)(readFileSync("src-tauri/src/canvas_agent.generated.js", "utf8") + "\nCanvasAgent");
  const text = { ...newLayer("Text", "page-1", null, 0, 0), text: "Hello" };
  text.effects[0].fields.color = "#123456";
  const raw = JSON.stringify({ version: 1, pages: [{ id: "page-1", name: "Page", background: "#fff" }], tokens: [], elements: [text] });
  const out = JSON.parse(await agent.render(raw, JSON.stringify({ group: "styles", args: { ids: [text.id] } }), "", [800, 600]));
  const listed = Object.keys(out.data[text.id]);
  expect(listed).toEqual(expect.arrayContaining(["background", "background-clip", "-webkit-background-clip", "color", "overflow"]));
});
