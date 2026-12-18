import { useMemo, type ReactNode } from "react";
import { getFiletypeFromFileName, parsePatchFiles } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { useCodeThemeWithMode } from "@/hooks/useCodeTheme";
import { useHighlighter } from "@/hooks/useHighlighter";
import { useDiffColors, useDiffView } from "@/lib/viewPreferences";
import { MarkdownDiff } from "./DiffView";

export default function ThreadPatch({ path, raw, children }: { path: string; raw: string; children: ReactNode }) {
  const [diffStyle] = useDiffView();
  const [colors] = useDiffColors();
  const { pair, resolvedMode } = useCodeThemeWithMode();
  const ready = useHighlighter(getFiletypeFromFileName(path), pair);
  const diff = useMemo(() => {
    try {
      const patch = raw.startsWith("@@") ? `--- a/${path}\n+++ b/${path}\n${raw}` : raw;
      return parsePatchFiles(patch, undefined, true)[0]?.files[0];
    } catch {
      return undefined;
    }
  }, [path, raw]);
  const options = useMemo(() => ({
    theme: pair, themeType: resolvedMode, disableFileHeader: true, diffStyle,
    overflow: diffStyle === "split" ? "scroll" as const : "wrap" as const,
  }), [pair, resolvedMode, diffStyle]);
  const source = <div className={colors === "accessible" ? "accessible-diff" : undefined}>
    {ready && diff?.hunks.length ? <FileDiff fileDiff={diff} options={options} className="overflow-hidden rounded-md border text-code"/> : children}
  </div>;
  return /\.(?:mdx?|markdown)$/i.test(path) && diff?.additionLines.length
    ? <MarkdownDiff text={diff.additionLines.join("")}>{source}</MarkdownDiff>
    : source;
}
