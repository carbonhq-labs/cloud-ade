import { translate } from "@/lib/i18n";
import { sourceOnly } from "../../../cloud/pageForm.mjs";

const closingFence = /^ {0,3}(~{3,})[ \t]*$/gm;

export function artifactPageMarkdown(html: string): string {
  // A chart may contain Markdown examples or JavaScript template strings.
  let length = 3;
  for (const match of html.matchAll(closingFence)) length = Math.max(length, match[1].length + 1);
  const fence = "~".repeat(length);
  return `${fence}carbon-html\n${html}\n${fence}`;
}

/// Only a complete, standalone artifact Page opens as a live document.
export function artifactPageSource(markdown: string): string | null {
  const opening = /^(~{3,})carbon-html(\r?\n)/.exec(markdown);
  if (!opening) return null;
  const body = markdown.slice(opening[0].length).trimEnd();
  for (const match of body.matchAll(closingFence)) {
    if (match[1].length < opening[1].length) continue;
    if (match.index + match[0].length !== body.length) return null;
    const source = body.slice(0, match.index);
    return source.endsWith(opening[2]) ? source.slice(0, -opening[2].length) : source;
  }
  return null;
}

/// The rich editor must not rewrite constructs its Markdown schema cannot preserve.
export function richMarkdownReason(markdown: string): string | null {
  switch (sourceOnly(markdown)) {
    case "frontmatter": return translate("This Page contains frontmatter. Edit its source to preserve it.");
    case "artifact": return translate("Edit the HTML between the fence lines, then choose Preview to see your changes.");
    case "html": return translate("This Page contains HTML. Edit its source to preserve it.");
    case "footnotes": return translate("This Page contains footnotes. Edit its source to preserve them.");
    case "references": return translate("This Page contains reference links. Edit its source to preserve them.");
    case "callouts": return translate("This Page contains callouts. Edit its source to preserve them.");
    case "directives": return translate("This Page contains Markdown directives. Edit its source to preserve them.");
    case "lists": return translate("This Page has list items that start with code, a quote or a table. Edit its source to preserve them.");
    default: return null;
  }
}

/// GFM cells contain one inline passage; block pastes cannot be flattened without loss.
export function pageTablePasteReason(text: string, html = ""): string | null {
  if (/\r?\n/.test(text) || /^\s*(?:#{1,6}\s|[-*+]\s|\d+\.\s|>|`{3,}|~{3,}|\$\$)/.test(text) || /<(?:h[1-6]|ul|ol|li|table|blockquote|pre|hr|img)\b/i.test(html) || (html.match(/<(?:p|div)\b/gi)?.length ?? 0) > 1) return translate("Table cells contain one paragraph. Paste this content outside the table or into separate cells.");
  return null;
}
