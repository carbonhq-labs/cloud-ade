import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

import { canvasKey } from "@/lib/canvasFile";
import { useCanvasWindow, waitForCanvasEditor } from "@/lib/canvasWindow";
import { invoke } from "@/lib/transport";
import { useCanvasDesktop } from "./useCanvasDesktop";

vi.mock("@/lib/canvasWindow", () => ({ useCanvasWindow: vi.fn(), waitForCanvasEditor: vi.fn() }));
vi.mock("@/lib/transport", () => ({ invoke: vi.fn() }));

const file = { project: "/repo", folder: "mobile", name: "checkout" };
const ui = { library: { open: vi.fn(), setLocation: vi.fn() }, visibleSession: "task", design: vi.fn(), openBeside: vi.fn(() => true) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(invoke).mockResolvedValue({ canvases: [{ ...file, archived: false }] });
});

function Desktop() {
  useCanvasDesktop(ui);
  return null;
}

function open(canvas: string | null = file.name, session_id?: string) {
  renderToStaticMarkup(createElement(Desktop));
  const [[handle]] = vi.mocked(useCanvasWindow).mock.calls;
  return handle({ project: file.project, folder: file.folder, canvas, session_id });
}

it("opens beside the conversation that asked and waits for the board only where it is on screen", async () => {
  await expect(open(file.name, "task")).resolves.toMatchObject({ usedCanvas: file });
  expect(ui.openBeside).toHaveBeenCalledExactlyOnceWith("task", file);
  expect(waitForCanvasEditor).toHaveBeenCalledExactlyOnceWith(canvasKey(file), true);
  expect(ui.library.open).not.toHaveBeenCalled();
});

it("does not wait for a board in a conversation that is off screen", async () => {
  await expect(open(file.name, "other")).resolves.toMatchObject({ usedCanvas: file });
  expect(waitForCanvasEditor).not.toHaveBeenCalled();
});

it("opens in Design from a terminal, and for a conversation this window does not hold", async () => {
  await expect(open()).resolves.toBeUndefined();
  ui.openBeside.mockReturnValueOnce(false);
  await open(file.name, "elsewhere");
  expect(ui.library.open.mock.calls).toEqual([[file], [file]]);
  expect(ui.design).toHaveBeenCalledWith(file.project);
});

it("refuses a canvas the library does not list", async () => {
  await expect(open("missing", "task")).rejects.toThrow("Canvas unavailable");
  await expect(open(null)).rejects.toThrow("--canvas");
  expect(ui.openBeside).not.toHaveBeenCalled();
});
