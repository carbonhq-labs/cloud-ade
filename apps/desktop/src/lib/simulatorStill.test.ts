import { describe, expect, it } from "vitest";

import { elementUnder, hitFor, onScreen } from "./simulatorStill";
import type { SimulatorStill } from "@/types/simulator";

const element = (role: string, label: string, frame: [number, number, number, number]) => ({ role, label, value: "", frame });
const still: SimulatorStill = {
  app: "com.example.tally", width: 400, height: 800, picture: "",
  elements: [
    element("group", "", [0, 0, 400, 800]),
    element("group", "", [20, 100, 200, 40]),
    element("button", "Plus", [20, 100, 200, 40]),
    element("static text", "Hidden", [20, 100, 0, 0]),
  ],
};

describe("what a click on the still means", () => {
  it("is the smallest thing there, and the one with words", () => {
    expect(elementUnder(still, 30, 110)?.label).toBe("Plus");
    expect(elementUnder(still, 300, 700)?.role).toBe("group");
    expect(elementUnder(still, 500, 10)).toBeNull();
  });

  it("is drawn where the still is, and named as a snapshot names it", () => {
    expect(hitFor(still.elements[2], { x: 10, y: 5, scale: 0.5 })).toEqual({
      rect: { x: 20, y: 55, width: 100, height: 20 },
      target: { kind: "element", tag: "button", text: "Plus", selector: 'button "Plus"' },
    });
  });

  it("never quotes half an emoji of a long label", () => {
    const label = "a".repeat(199) + "😀";
    expect(hitFor({ ...still.elements[2], label }, { x: 0, y: 0, scale: 1 }).target).toMatchObject({ text: "a".repeat(199) });
  });

  it("is cut to the screen", () => {
    expect(onScreen({ x: -10, y: 790, width: 50, height: 50 }, still)).toEqual({ x: 0, y: 790, width: 40, height: 10 });
    expect(onScreen({ x: 410, y: 0, width: 5, height: 5 }, still)).toBeNull();
  });
});
