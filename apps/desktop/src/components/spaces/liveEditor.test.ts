// @vitest-environment happy-dom
import { Editor } from "@tiptap/core";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { expect, it, onTestFinished, vi } from "vitest";
import { pageExtensions, writePage } from "../../../../cloud/pageFormat.mjs";

vi.mock("@/lib/transport", () => ({ listen: vi.fn(async () => () => {}), invoke: vi.fn(), LOCAL: "local", qualify: (path: string) => path }));
import { LivePage, type PageBase } from "@/lib/livePage";
import { liveEditing } from "./liveEditor";

const line = { up: () => false, join() {}, part() {}, say() {} };
const host = { changed() {}, catchUp: async () => { throw new Error("Out of reach"); }, failed() {}, closed() {} };
const base = (markdown: string, revision = 1): PageBase => ({ title: "Plan", markdown, revision });

async function open(live: LivePage, extensions = [...pageExtensions({ undoRedo: false }), liveEditing(live)]) {
  const editor = new Editor({ element: document.createElement("div"), extensions });
  onTestFinished(() => editor.destroy());
  await vi.waitFor(() => expect(editor.isInitialized).toBe(true));
  return { editor, extensions };
}
const page = (markdown: string) => {
  const live = new LivePage("page", line, host, base(markdown), null);
  onTestFinished(() => live.close());
  return live;
};

it("goes on in the page's next document, in every editor of one extension", async () => {
  const live = page("One\n\nTwo");
  const first = await open(live);
  const second = await open(live, first.extensions);
  first.editor.destroy();
  second.editor.commands.setTextSelection(9);
  live.refreshed(base("One more\n\nTwo", 2));
  expect(second.editor.getText()).toBe("One more\n\nTwo");
  expect(ySyncPluginKey.getState(second.editor.state)?.doc).toBe(live.doc);
  second.editor.commands.insertContent("!");
  expect(live.text()).toBe("One more\n\nTwo!");
});

it("undoes what was typed here, and nothing of anybody else's", async () => {
  const live = page("One\n\nTwo");
  const { editor } = await open(live);
  live.refreshed(base("One\n\nTwo", 2));
  expect(editor.can().undo()).toBe(false);
  editor.chain().setTextSelection(4).insertContent(" mine").run();
  live.doc.transact(() => live.doc.getXmlFragment("page").delete(1, 1), "room");
  expect(editor.getText()).toBe("One mine");
  expect(editor.commands.undo()).toBe(true);
  expect(editor.getText()).toBe("One");
  editor.commands.redo();
  expect(editor.getText()).toBe("One mine");
});

it("goes on when another window's caret is no place at all", async () => {
  const live = page("One\n\nTwo");
  const { editor } = await open(live);
  (live as unknown as { heard(message: object): void }).heard({ t: "here", seat: "s", user: "u", name: "Mia", state: { cursor: {} } });
  writePage(live.doc, "rich", "One\n\nTwo from Mia", "room");
  expect(editor.getText()).toBe("One\n\nTwo from Mia");
  editor.commands.insertContentAt(1, "Z");
  expect(live.text()).toBe("ZOne\n\nTwo from Mia");
});
