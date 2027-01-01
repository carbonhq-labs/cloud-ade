import { expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/lib/transport", () => ({ invoke, LOCAL: "local" }));
import { sendKeptCanvases, sharedCanvas } from "./sharedCanvas";

/// A service holding one canvas, and the copy of it here.
function world(copy: string, body = "old") {
  const service = { body, revision: 5 };
  const sent: string[] = [];
  invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    if (command === "shared_canvas_unsent") return ["c"];
    if (command === "read_item") return { ...service, trashed: false };
    if (command === "shared_canvas_sync") return copy;
    if (command === "update_item") {
      if (args.revision !== service.revision) throw new Error("Revision conflict.");
      Object.assign(service, { body: args.body, revision: service.revision + 1 });
      sent.push(args.body as string);
      return { ...service };
    }
  });
  return { service, sent, draw: (next: string) => { copy = next; } };
}

it("sends edits left from a board that is closed", async () => {
  const { service, sent } = world("drawn offline");
  await sendKeptCanvases("workspace-w");
  expect([service.body, sent.length]).toEqual(["drawn offline", 1]);
});

it("sends an open board and its kept edits one after the other", async () => {
  const { service, sent, draw } = world("one");
  const board = sharedCanvas("workspace-w", "c");
  await Promise.all([board.open(), board.look(), sendKeptCanvases("workspace-w")]);
  expect(sent).toEqual(["one"]);
  draw("two");
  await board.look();
  expect(service.body).toBe("one");
  board.touch();
  await board.look();
  expect(service.body).toBe("two");
});
