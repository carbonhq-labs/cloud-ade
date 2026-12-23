import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Tree, TreeItem, TreeItemLabel } from "@ui-sdk/react/tree";
import { invoke } from "@/lib/transport";
import { ChevronDown, ChevronRight } from "lucide-react";

import FileIcon from "@/components/FileIcon";
import { expandTo, flattenTree, ROOT, treeItems } from "@/lib/fileTree";
import { cn } from "@/lib/utils";
import type { DirEntry } from "@/types/events";

/// Every row is indented by its depth, at the width of one chevron.
const INDENT = 12;

/// The session's directory as a tree, one `list_dir` per expanded directory.
///
/// Not virtualised: a repository with thousands of rows expanded at once is the
/// reader's own doing, and the Diff view's list beside it draws the same way.
/// `ponytail:` windowing is the upgrade if a tree that size turns up.
export default function FileTree({
  cwd,
  active,
  revision,
  selected,
  reveal,
  onOpen,
  filtering,
}: {
  cwd: string;
  /// False while another view is showing. The tree stays mounted so its
  /// expanded set survives, but a hidden one must not relist on every turn.
  active: boolean;
  /// Moves at the end of a turn. What relists every expanded directory, so the
  /// tree keeps up with the agent's writes without anything polling.
  revision: string;
  /// The open file, as a path relative to `cwd`, or null where the active tab
  /// is a file from outside the tree.
  selected: string | null;
  /// The open file's `reveal` counter. Bumped every time that path is opened
  /// afresh, which is the only thing that can say "asked again" about a file
  /// that was already open.
  reveal: number;
  onOpen: (path: string) => void;
  /// True while the filter box is drawing its own list instead. The tree stays
  /// mounted underneath, so its reads are held back rather than its state
  /// thrown away.
  filtering: boolean;
}) {
  const [listings, setListings] = useState<Map<string, DirEntry[]>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // The row last focused, which keeps its ring once focus has left the tree.
  const [cursor, setCursor] = useState<string | null>(null);

  const list = useCallback(
    async (dir: string) => {
      const entries = await invoke<DirEntry[]>("list_dir", { cwd, dir }).catch(() => null);
      // A directory that cannot be read keeps whatever it had: a deleted one is
      // about to disappear from its parent's listing anyway, and blanking it
      // would take the rows with it a frame early.
      if (entries) setListings((prev) => new Map(prev).set(dir, entries));
    },
    [cwd],
  );

  // The root on arrival, and every *expanded* directory whenever the turn ends.
  // One `list_dir` each, and only while this view is the one on screen.
  useEffect(() => {
    if (!active) return;
    void list(ROOT);
    for (const dir of expanded) void list(dir);
    // `expanded` is deliberately not a dependency: expanding one directory
    // lists that one directly, and relisting all of them on every expand would
    // be a fan of reads for a row the reader has already been given.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cwd, active, revision, list]);

  const rows = flattenTree(listings, expanded);
  const items = useMemo(() => treeItems(listings), [listings]);
  const open = useMemo(() => [...expanded], [expanded]);

  // Cached until the next relist, so collapsing and reopening is instant and
  // only a first expand costs a read.
  const expand = (next: string[]) => {
    setExpanded(new Set(next));
    for (const dir of next) if (!expanded.has(dir) && !listings.has(dir)) void list(dir);
  };

  // Opening from a link or the filter box lands on a file the tree may have
  // every directory above it closed for, so the path is walked and each prefix
  // opened and listed.
  const revealTo = useCallback(
    (path: string) => {
      const dirs = expandTo(path);
      setExpanded((prev) => new Set([...prev, ...dirs]));
      for (const dir of dirs) if (!listings.has(dir)) void list(dir);
      setCursor(path);
    },
    [listings, list],
  );

  // The selected file is the one thing outside this component that moves the
  // tree, and it moves once per *opening* rather than once per file.
  //
  // Keyed on the path alone it fired once and never again, so a reader who
  // collapsed a directory above the open file and clicked the same link a
  // second time got the tab activated under a tree still folded over it. The
  // store's own counter is what says "asked again" — the path cannot, since it
  // has not changed.
  const revealed = useRef<string | null>(null);
  useEffect(() => {
    if (!selected) return;
    const asked = `${selected}\n${reveal}`;
    if (revealed.current === asked) return;
    revealed.current = asked;
    revealTo(selected);
  }, [selected, reveal, revealTo]);

  if (rows.length === 0) {
    return (
      <p className={cn("px-3 py-6 text-ui text-muted-foreground", filtering && "hidden")}>
        {listings.has(ROOT) ? "This directory is empty." : "Reading the directory…"}
      </p>
    );
  }

  return (
    <Tree
      aria-label="Files"
      items={items}
      // Only the open file is selected: a press on a directory folds it, and
      // `onAction` opens a file, so nothing else may move this.
      value={selected}
      expanded={open}
      onExpandedChange={expand}
      onAction={(path) => {
        if (rows.some(({ entry }) => entry.path === path && !entry.isDir)) onOpen(path);
      }}
      onFocus={(e) => setCursor(e.target.closest<HTMLElement>("[data-path]")?.dataset.path ?? null)}
      // Hidden rather than unmounted while the filter list is up: the expanded
      // set is what the reader built, and clearing the box has to give it back.
      className={cn(
        "min-h-0 flex-1 overflow-auto py-1 outline-none",
        filtering && "hidden",
      )}
    >
      {rows.map((row) => (
        <Row
          key={row.entry.path}
          entry={row.entry}
          depth={row.depth}
          expanded={expanded.has(row.entry.path)}
          selected={row.entry.path === selected}
          cursor={row.entry.path === cursor}
        />
      ))}
    </Tree>
  );
}

/// Memoized for `FileList`'s reason, and harder: this view re-renders on every
/// session event — a streaming turn is one per delta — while a row's props only
/// move when the reader expands something or a relist lands. Without it a tree
/// with a few hundred rows open reconciles all of them at the speed an agent
/// types, which is how a view that only *reads* manages to freeze the window.
const Row = memo(function Row({
  entry,
  depth,
  expanded,
  selected,
  cursor,
}: {
  entry: DirEntry;
  depth: number;
  expanded: boolean;
  selected: boolean;
  cursor: boolean;
}) {
  const Chevron = expanded ? ChevronDown : ChevronRight;

  return (
    <TreeItem
      value={entry.path}
      branch={entry.isDir}
      data-path={entry.path}
      title={entry.path}
      className="outline-none"
    >
      <TreeItemLabel
        style={{ paddingLeft: 8 + depth * INDENT }}
        className={cn(
          "flex w-full cursor-default items-center gap-1.5 py-1 pr-2 text-left text-ui select-none",
          selected ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/50",
          // The keyboard's own row, drawn where it is not also the open file. A
          // ring rather than a second fill, or two rows would read as two
          // selections.
          cursor && !selected && "ring-1 ring-inset ring-border",
          // VS Code's grey for what git ignores. Dimmed, never hidden — the tree
          // has to say what is on disk.
          entry.ignored ? "text-muted-foreground" : "text-sidebar-foreground",
        )}
      >
        {entry.isDir ? (
          <Chevron className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
        ) : (
          <FileIcon path={entry.path} />
        )}
        <span className="min-w-0 truncate">{entry.name}</span>
      </TreeItemLabel>
    </TreeItem>
  );
});
