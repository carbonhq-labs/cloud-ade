import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isWindowFocused } from "@/lib/focus";
import { translate } from "@/lib/i18n";
import { actorName, rowAction, rowExcerpt, type TeammateRow } from "@/lib/inbox";
import { notifyOS } from "@/lib/notify";
import { taskPreferences } from "@/lib/taskPreferences";
import { request, useCloudAccount } from "@/lib/workspaceCloud";

const prefix = "inbox:";
const pollMs = 30_000;
const none: TeammateRow[] = [];
type Answer = { version: string; rows: TeammateRow[] } | { unchanged: true; version: string };

/// One banner for everything that arrived since the last read, naming the newest.
function announce(fresh: TeammateRow[]) {
  const prefs = taskPreferences();
  if (!fresh.length || isWindowFocused() || !prefs.desktop || !prefs.teammates) return;
  const [row] = fresh;
  const id = prefix + crypto.randomUUID();
  const name = actorName(row);
  const title = fresh.length > 1 ? translate("{{0}} and {{1}} more", name, fresh.length - 1) : name;
  // What a teammate wrote, and the name of what they wrote it on, stay off a screen others may see.
  notifyOS(id, "completed", prefs.preview ? title : translate("New in your Inbox"),
    prefs.preview ? [rowAction(row), rowExcerpt(row)].filter(Boolean).join("\n") : "");
  return { id, rows: fresh.map(item => item.id) };
}

/// What teammates in the selected workspace sent the reader. `onBanner` gets the rows a clicked banner was about.
export function useInbox(boardOn: boolean, onBanner: (rows: TeammateRow[]) => void) {
  const { overview, w } = useCloudAccount(true);
  const member = overview?.user.id;
  const workspace = overview?.inbox && w?.plan ? w.id : undefined;
  const scope = workspace && member ? workspace + ":" + member : "";
  const [held, setHeld] = useState<{ scope: string; rows: TeammateRow[]; failed: boolean }>({ scope: "", rows: none, failed: false });
  const sync = useRef<() => Promise<void>>(async () => {});
  // A read out while the reader marks rows would answer the state from before, so each mark drops it.
  const turn = useRef(0);
  const known = useRef<string | undefined>(undefined);
  const banners = useRef(new Map<string, string[]>());
  const board = useRef(boardOn);
  board.current = boardOn;

  useEffect(() => {
    known.current = undefined;
    banners.current.clear();
    if (!scope) return;
    // Every row met in this workspace, so one that leaves and comes back is never announced twice.
    let met: Set<string> | undefined;
    let over = false;
    sync.current = async () => {
      const mine = ++turn.current;
      const stale = () => over || mine !== turn.current;
      try {
        const answer = await request<Answer>("inbox", { workspace, expectedMember: member, command: "list", known: known.current });
        if (stale()) return;
        known.current = answer.version;
        if (!("rows" in answer)) {
          setHeld(held => held.failed ? { ...held, failed: false } : held);
          return;
        }
        const { rows } = answer;
        // The first read only learns what is there: the mark says it, and it may be days old.
        const before = met;
        const shown = before && announce(rows.filter(row => row.unread && !before.has(row.id) && (board.current || !row.channel)));
        if (shown) banners.current.set(shown.id, shown.rows);
        met = new Set([...met ?? [], ...rows.map(row => row.id)]);
        setHeld({ scope, rows, failed: false });
      } catch {
        if (!stale()) setHeld(held => ({ scope, rows: held.scope === scope ? held.rows : none, failed: true }));
      }
    };
    const refresh = () => void sync.current();
    refresh();
    const timer = setInterval(refresh, pollMs);
    window.addEventListener("focus", refresh);
    return () => {
      over = true;
      sync.current = async () => {};
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [scope, workspace, member]);

  const current = held.scope === scope ? held : undefined;
  const all = current?.rows ?? none;
  const rows = useMemo(() => boardOn ? all : all.filter(row => !row.channel), [all, boardOn]);

  const read = useCallback(async (ids: string[]) => {
    if (!ids.length) return;
    turn.current++;
    const marked = new Set(ids);
    setHeld(held => held.scope === scope
      ? { ...held, rows: held.rows.map(row => marked.has(row.id) ? { ...row, unread: false } : row) } : held);
    // Asked whole again either way, so a mark that failed comes back.
    try { await request("inbox", { workspace, expectedMember: member, command: "read", ids }); }
    catch { known.current = undefined; }
    await sync.current();
  }, [scope, workspace, member]);

  /// Claims a clicked banner of the Inbox's. One from another workspace or login opens nothing.
  const take = (id: string) => {
    if (!id.startsWith(prefix)) return false;
    const clicked = banners.current.get(id);
    if (clicked) {
      banners.current.delete(id);
      onBanner(rows.filter(row => clicked.includes(row.id)));
    }
    return true;
  };

  return { rows, failed: !!current?.failed, workspace: scope ? w?.name : undefined, read, take, refresh: useCallback(() => void sync.current(), []) };
}
