import { FILE_PATH_CLASS, REHYPE_PLUGINS_WITH_FILE_PATHS, type HastNode } from "@/lib/markdownPlugins";

export const shorthand = "#thread-ref=";
export const githubReferenceUrl = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:pull|issues)\/(\d+)\/?$/i;
const candidates = /(?<![\w/#-])(?:(?:[\w.-]+\/)?[\w.-]+#\d+|#\d+|[a-f\d]{7,40})(?![\w/#-])/gi;
const githubCue = /\b(?:prs?|pull requests?|issues?|fix(?:es|ed)?|close[sd]?|resolve[sd]?)(?:\s*[:(])?$/i;
const listSeparator = /^(?:,|(?:,\s*)?(?:and|or|&))$/i;

export function linkReferences(node: HastNode) {
  linkChildren(node, { before: "", inList: false });
}

function linkChildren(node: HastNode, context: { before: string; inList: boolean }) {
  if (!node.children || /^(a|pre|code|script|style|kbd|samp)$/.test(node.tagName ?? "")) return;
  if (String(node.properties?.className).includes(FILE_PATH_CLASS)) return;
  node.children = node.children.flatMap((child): HastNode[] => {
    if (child.type !== "text" || !child.value) {
      // Markdown can split a single reference list across emphasis nodes.
      if (/^(strong|em|del)$/.test(child.tagName ?? "")) linkChildren(child, context);
      else {
        linkReferences(child);
        context.before = "";
        const href = child.properties?.href;
        context.inList = child.tagName === "a" && typeof href === "string" && githubReferenceUrl.test(href);
      }
      return [child];
    }
    const parts: HastNode[] = [];
    let at = 0;
    let cursor = 0;
    for (const { 0: label, index } of child.value.matchAll(candidates)) {
      const before = (context.before + child.value.slice(cursor, index)).trim();
      cursor = index + label.length;
      context.before = "";
      if (label.startsWith("#")) {
        context.inList = githubCue.test(before) || (context.inList && listSeparator.test(before));
        if (!context.inList) continue;
      } else {
        context.inList = label.includes("#");
      }
      if (index > at) parts.push({ type: "text", value: child.value.slice(at, index) });
      parts.push({ type: "element", tagName: "a", properties: { href: shorthand + label },
        children: [{ type: "text", value: label }] });
      at = cursor;
    }
    context.before += child.value.slice(cursor);
    if (!at) return [child];
    if (at < child.value.length) parts.push({ type: "text", value: child.value.slice(at) });
    return parts;
  });
}

export const threadPlugins = [...REHYPE_PLUGINS_WITH_FILE_PATHS!, () => linkReferences];
