// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// Vitest hands CSS imports back empty, `?raw` included.
const css = readFileSync("src/components/canvases/sdk/editor.css", "utf8");

afterEach(() => document.body.replaceChildren());

/** A frame drawn unclipped with `room`, under layers painted at `need`, and what its overflow computes to. */
function overflowOf(room: string, { need, self, child }: { need?: string; self?: string; child?: string } = {}) {
  document.head.innerHTML = `<style>${css}</style>`;
  const layers = document.createElement("div");
  layers.className = "cs-layers";
  if (need) layers.dataset.clipNeed = need;
  const frame = document.createElement("div");
  frame.className = "cs-layer";
  frame.dataset.idleClip = room;
  frame.style.overflow = "visible";
  if (self) frame.setAttribute(self, "");
  const kid = document.createElement("div");
  kid.className = "cs-layer";
  if (child) kid.setAttribute(child, "");
  frame.append(kid);
  layers.append(frame);
  document.body.append(layers);
  return getComputedStyle(frame).overflow;
}

describe("an unclipped frame's clip coming back", () => {
  it("stays off while a device pixel fits in the frame's room", () => {
    expect(overflowOf("1")).toBe("visible");
    expect(overflowOf("1 2 4 8", { need: "8" })).toBe("visible");
    expect(overflowOf("1 2 4", { need: "8" })).toBe("hidden");
    expect(overflowOf("1 2 4 8 16 32 64", { need: "all" })).toBe("hidden");
  });

  it("comes back for the frame dragged or built, or one holding such a layer", () => {
    expect(overflowOf("1 2", { self: "data-drafted" })).toBe("hidden");
    expect(overflowOf("1 2", { child: "data-drafted" })).toBe("hidden");
    expect(overflowOf("1 2", { self: "data-building" })).toBe("hidden");
    expect(overflowOf("1 2", { child: "data-building" })).toBe("hidden");
    expect(overflowOf("1 2", { child: "data-lassoed" })).toBe("hidden");
    // A drag elsewhere on the board leaves it alone.
    expect(overflowOf("1 2", { child: "data-selected" })).toBe("visible");
  });
});
