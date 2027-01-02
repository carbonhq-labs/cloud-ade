import { getSchema } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import { Mathematics } from "@tiptap/extension-mathematics";
import Paragraph from "@tiptap/extension-paragraph";
import { TableCell, TableHeader, TableKit } from "@tiptap/extension-table";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { Markdown, MarkdownManager } from "@tiptap/markdown";
import { Node } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import { updateYFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";

export { formOf, pageVersion, richLimit, sourceOnly, tooLong } from "./pageForm.mjs";

const cell = "paragraph";
const markedOptions = { gfm: true };

/** Inline images must stay inside a paragraph, including when they are its only child. */
export function parsePageParagraph(token, helpers) {
  const tokens = token.tokens ?? [];
  const empty = tokens.length === 1 && tokens[0].type === "text" && ["&nbsp;", "\u00a0"].includes(tokens[0].raw ?? tokens[0].text ?? "");
  return helpers.createNode("paragraph", undefined, empty ? [] : helpers.parseInline(tokens));
}

/** Tiptap's own parser drops a code block whose fence is set in, with everything in it. */
const Kit = StarterKit.extend({
  addExtensions() {
    return this.parent().map(extension => extension.name !== "codeBlock" ? extension : extension.extend({
      parseMarkdown: (token, helpers) => helpers.createNode("codeBlock", { language: token.lang || null }, token.text ? [helpers.createTextNode(token.text)] : []),
    }));
  },
});

/** What a page is made of. A change here raises `pageVersion`. The editor adds how things look and behave, never another kind of node. */
export const pageExtensions = ({ image = Image, math = {}, undoRedo = {} } = {}) => [
  Kit.configure({ paragraph: false, underline: false, undoRedo, link: { openOnClick: false, protocols: ["carbon-page", "carbon-asset"] } }),
  Paragraph.extend({ parseMarkdown: parsePageParagraph }),
  Markdown.configure({ markedOptions }),
  TableKit.configure({ table: { resizable: false }, tableCell: false, tableHeader: false }),
  TableCell.extend({ content: cell }),
  TableHeader.extend({ content: cell }),
  TaskList,
  TaskItem.configure({ nested: true }),
  image.configure({ allowBase64: false, inline: true }),
  Mathematics.configure(math),
];

let made;
const parts = () => {
  if (!made) {
    const extensions = pageExtensions({ undoRedo: false });
    made = { schema: getSchema(extensions), manager: new MarkdownManager({ extensions, markedOptions }) };
  }
  return made;
};

/** The parser leaves words that follow a block in a list item without a paragraph, and a shared document drops a whole list for that. */
function settled(node, schema) {
  if (!node.content) return node;
  const content = node.content.map(child => settled(child, schema));
  const type = schema.nodes[node.type];
  if (type.inlineContent || !content.some(child => schema.nodes[child.type].isInline)) return { ...node, content };
  const blocks = [];
  let words = null;
  for (const child of content) {
    if (!schema.nodes[child.type].isInline) { words = null; blocks.push(child); continue; }
    if (!words) blocks.push(words = { type: "paragraph", content: [] });
    words.content.push(child);
  }
  return { ...node, content: blocks };
}

function pageOf(markdown) {
  const { schema, manager } = parts();
  return Node.fromJSON(schema, settled(manager.parse(markdown), schema));
}

/** The page's Markdown, out of the room's shared document. */
export function readPage(doc, form) {
  if (form === "source") return doc.getText("source").toString();
  const { schema, manager } = parts();
  return manager.serialize(yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment("page"), schema).toJSON());
}

/** Makes the shared document say this Markdown, touching only what differs so carets elsewhere stay put. */
export function writePage(doc, form, markdown, origin) {
  doc.transact(() => {
    if (form === "source") return writeText(doc.getText("source"), markdown);
    updateYFragment(doc, doc.getXmlFragment("page"), pageOf(markdown), { mapping: new Map(), isOMark: new Map() });
  }, origin);
}

/** Replaces the stretch that differs. Never splits a surrogate pair, which Yjs would store broken. */
export function writeText(text, next) {
  const before = text.toString();
  if (before === next) return;
  let head = 0;
  while (head < before.length && head < next.length && before[head] === next[head]) head++;
  let tail = 0;
  while (tail < before.length - head && tail < next.length - head && before.at(-1 - tail) === next.at(-1 - tail)) tail++;
  const high = unit => unit >= 0xd800 && unit < 0xdc00;
  if (head && high(before.charCodeAt(head - 1))) head--;
  if (tail && high(before.charCodeAt(before.length - tail - 1))) tail--;
  if (before.length - tail > head) text.delete(head, before.length - tail - head);
  if (next.length - tail > head) text.insert(head, next.slice(head, next.length - tail));
}
