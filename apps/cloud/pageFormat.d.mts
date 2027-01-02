import type { AnyExtension, MarkdownParseHelpers, MarkdownToken, Node } from "@tiptap/core";
import type { MathematicsOptions } from "@tiptap/extension-mathematics";
import type * as Y from "yjs";
// Each declares the commands it adds to an editor.
import type {} from "@tiptap/extension-image";
import type {} from "@tiptap/extension-table";
import type {} from "@tiptap/extension-task-list";
import type {} from "@tiptap/markdown";
import type {} from "@tiptap/starter-kit";
import type { ItemForm } from "./pageForm.mjs";

export * from "./pageForm.mjs";

export function parsePageParagraph(token: MarkdownToken, helpers: MarkdownParseHelpers): ReturnType<MarkdownParseHelpers["createNode"]>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function pageExtensions(options?: { image?: Node<any>; math?: Partial<MathematicsOptions>; undoRedo?: false | object }): AnyExtension[];
export function readPage(doc: Y.Doc, form: ItemForm): string;
export function writePage(doc: Y.Doc, form: ItemForm, markdown: string, origin?: unknown): void;
export function writeText(text: Y.Text, next: string): void;
