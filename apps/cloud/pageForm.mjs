/** Raise this with any change to what `pageExtensions` lists: a room drops what one side's schema lacks. */
export const pageVersion = 1;
/** Converting a longer page at every save would hold up the whole service. */
export const richLimit = 60_000;
const richLines = 2000;
/** A list item that opens with something else than words, and one whose first line is empty. The rich form loses what is in them. */
const opensBlock = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(?:`{3}|~{3}|>|\||\$\$|(?:[-*+]|\d+[.)])\s+\S)/;
const opensEmpty = /^[ \t]*(?:[-*+]|\d+[.)])(?:[ \t]+\[[ xX]\])?[ \t]*(?:&nbsp;)?[ \t]*\n(?:[ \t]*\n)*[ \t]+\S/m;
/** Whether the rich editor would be slow with this much. */
export const tooLong = markdown => markdown.length > richLimit || markdown.split("\n").filter(line => line.trim()).length > richLines;

/** Why the rich editor cannot keep this Markdown whole, or null where it can. */
export function sourceOnly(markdown) {
  if (/^\uFEFF?(?:---|\+\+\+)\s*\r?\n/.test(markdown)) return "frontmatter";
  let fence = null;
  const prose = [];
  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && !line.slice(line.indexOf(marker) + marker.length).trim()) fence = null;
      continue;
    }
    if (marker) {
      if (/^ {0,3}~{3,}carbon-html\s*$/.test(line)) return "artifact";
      fence = marker;
      continue;
    }
    if (opensBlock.test(line)) return "lists";
    prose.push(line.replace(/(`+)[\s\S]*?\1/g, ""));
  }
  const text = prose.join("\n");
  if (opensEmpty.test(markdown.replace(/\r\n/g, "\n"))) return "lists";
  if (/<\/?[A-Za-z][\w:-]*(?:\s[^>]*|\/?)>/.test(text) || /<!--/.test(text)) return "html";
  if (/\[\^[^\]]+\]/.test(text)) return "footnotes";
  if (/\[[^\]\n]+\]:\s*\S/.test(text) || /!?\[[^\]\n]+\]\[[^\]\n]*\]/.test(text)) return "references";
  if (/\[![A-Za-z]+\]/.test(text)) return "callouts";
  if (/^\s*:{3,}[A-Za-z]/m.test(text)) return "directives";
  return null;
}

export const formOf = markdown => tooLong(markdown) || sourceOnly(markdown) ? "source" : "rich";
