import { expect, it } from "vitest";
import { layerAppearance, vectorShadowFilter } from "./document";
import { exportCode, fillImage } from "./codeExport";
import { newLayer } from "./model.js";

it("exports a React layer as a wrapper with the verbatim module and CSS in separate files", () => {
  const layer = newLayer("React", "page", null, 0, 0);
  layer.code = "export default function App() { return <b>Hello</b>; }";
  layer.css = "b { color: red }";
  layer.style.height = "fit-content";
  const { jsx, files } = exportCode({ elements: [layer], tokens: [] }, layer, {});
  expect(jsx).toContain(`<div id={"${layer.id}"}`);
  expect(jsx).toContain('<CanvasLayer0 /></div>');
  expect(jsx).toContain('"height":"fit-content"');
  expect(files).toEqual({ "CanvasLayer0.tsx": layer.code, "CanvasLayer0.css": layer.css });
});

it("extracts the selected image even when that fill is disabled", () => {
  const fill = (id, enabled, bytes) => ({ id, enabled, kind: "Fill", fields: {
    type: "Image", image: "data:image/png;base64," + bytes,
  } });
  const layer = { effects: [fill("a", false, "AQ=="), fill("b", true, "Ag==")] };
  expect(fillImage(layer).base64).toBe("Ag==");
  expect(fillImage(layer, "a").base64).toBe("AQ==");
  expect(() => fillImage(layer, "missing")).toThrow();
});

it("converts enabled vector shadow radii to deviations while keeping length tokens live", () => {
  const shadow = (blur, enabled = true) => ({ kind: "Shadow", enabled, fields: { x: "@gap", y: "4px", blur, color: "black" } });
  const layer = { effects: [shadow("6px"), shadow("4px", false), shadow("@gap"), shadow("0")] };
  const tokens = [{ id: "gap", value: "var(--gap)" }];
  expect(vectorShadowFilter(layer, tokens)).toBe(
    "drop-shadow(var(--gap) 4px 3px black) drop-shadow(var(--gap) 4px calc(var(--gap) / 2) black) drop-shadow(var(--gap) 4px 0px black)",
  );
});

it("leaves a drop-shadow typed as CSS at its original deviation", () => {
  const layer = newLayer("Vector", "page", null, 0, 0);
  layer.effects.push({ kind: "Filter", enabled: true, fields: { type: "drop-shadow", amount: "0 0 6px black" } });
  expect(layerAppearance(layer, []).filter).toBe("drop-shadow(0 0 6px black)");
  expect(vectorShadowFilter(layer, [])).toBe("");
});

it("writes half an emoji as a replacement character, and text that spells an escape as it is", () => {
  const layer = { ...newLayer("Text", "page", null, 0, 0), name: "Hi \ud83d", text: "Bye \ude00 \\ud83d" };
  const { jsx } = exportCode({ elements: [layer], tokens: [] }, layer, {});
  expect(jsx).toContain('data-name={"Hi \ufffd"}');
  expect(jsx).toContain('{"Bye \ufffd \\\\ud83d"}');
});
