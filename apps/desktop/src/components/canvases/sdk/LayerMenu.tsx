import { previewTarget } from "./previewHit";
import { useRef, useState, type MouseEvent, type ReactElement, type ReactNode } from "react";
import { ArrowDown, ArrowUp, BringToFront, Copy, CopyPlus, Eye, EyeOff, Group, Lock, LockOpen, PencilLine, SendToBack, Trash2 } from "lucide-react";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import { KbdGroup } from "@/components/ui/kbd";
import { byId, isLocked } from "./doc";
import { Shortcut, useEditorState } from "./parts";
import { typingAt } from "./primitive";
import { useTransfer } from "./Transfer";

/** The layer under a right-click: one on the board, a frame's name, a resize handle or a row in the layers list. */
function layerAt(target: Element, selected: string[]) {
  if (target.closest(".cs-handle")) return selected[0];
  const el = target.closest<HTMLElement>("[data-layer], [data-name-of], [data-row]");
  return el?.dataset.layer ?? el?.dataset.nameOf ?? el?.dataset.row;
}

/** What a right-click on the board is on, locked layers too: any other press goes through them to what lies under. */
function reached(event: MouseEvent) {
  const target = previewTarget(event.nativeEvent),
    board = target.closest(".cs-board");
  // The menu key names the layer with focus itself.
  if (!board || !(event.button === 2 || event.ctrlKey)) return target;
  board.setAttribute("data-reach", "");
  const top = document.elementFromPoint(event.clientX, event.clientY);
  board.removeAttribute("data-reach");
  return top?.closest("[data-locked]") && board.contains(top) ? top : target;
}

/**
 * The right-click menu for every layer inside `children`, which takes the trigger's props. A
 * right-click anywhere else in there, such as in the composer over the stage, stays the webview's.
 */
export function LayerMenu({ children }: { children: ReactElement }) {
  const { api, selected } = useEditorState();
  const [open, setOpen] = useState(false);
  // The trigger also opens on a long press of a pen, which picked no layer.
  const picked = useRef(false);
  const from = useRef<{ row: HTMLElement | null; board: HTMLElement | null }>(null);
  // A right-click elsewhere moves an open menu. A new one each time takes focus; the old one, moved, does not.
  const [opening, setOpening] = useState(0);
  const up = useRef(false);
  // The layer to rename once the menu has let go of focus, which it would take back from the field.
  const rename = useRef<string | null>(null);
  const pick = (event: MouseEvent) => {
    // With the left button still down a drag would go on under the menu, the webview's own included.
    if (api.dragging() || (event.button === 2 && event.buttons & 1)) {
      event.preventDefault();
      return event.stopPropagation();
    }
    const target = reached(event);
    // A name being typed keeps the webview's own menu.
    if (typingAt(target)) return event.stopPropagation();
    const key = layerAt(target, selected);
    picked.current = !!key && api.pickForMenu(key, !target.closest("[data-row]"));
    if (!picked.current) return event.stopPropagation();
    from.current = {
      row: target.closest<HTMLElement>("[data-row]"),
      board: target.closest(".cs-app")?.querySelector<HTMLElement>(".cs-board") ?? null,
    };
  };
  return (
    <ContextMenu
      open={open}
      onOpenChange={(next) => {
        up.current = next && picked.current;
        picked.current = false;
        setOpen(up.current);
        if (up.current) setOpening((n) => n + 1);
      }}
    >
      <ContextMenuTrigger asChild onContextMenuCapture={pick}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent
        key={opening}
        className="w-52"
        aria-label="Layer"
        // React bubbles these to the editor's root, where Escape clears the selection and letters pick tools.
        onKeyDown={(e) => e.stopPropagation()}
        // Undo and the layer keys answer from the board or a row, and a row may have gone with its layer.
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (up.current) return;
          const { row, board } = from.current ?? {};
          const named = rename.current;
          rename.current = null;
          (row?.isConnected ? row : board)?.focus({ preventScroll: true });
          if (named) api.rename(named);
        }}
      >
        <LayerMenuItems rename={(id) => (rename.current = id)} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

function LayerMenuItems({ rename }: { rename: (id: string) => void }) {
  const { api, doc, selected, locked } = useEditorState();
  const { copyLayers } = useTransfer();
  // What an agent drafts takes no change at all, and what the reader locked only hiding and unlocking.
  const open = selected.filter((id) => !api.holds([id])),
    free = open.filter((id) => !isLocked(doc, id));
  const some = free.length < selected.length,
    all = !free.length;
  const hidden = open.some((id) => byId(doc).get(id)?.style.visibility === "hidden");
  const unlock = open.length > 0 && open.every((id) => byId(doc).get(id)?.locked);
  return (
    <>
      <Item label="Bring to front" keys="⌘]" icon={<BringToFront />} disabled={locked || some} onSelect={() => api.reorder("front")} />
      <Item label="Bring forward" keys="]" icon={<ArrowUp />} disabled={locked || some} onSelect={() => api.reorder("forward")} />
      <Item label="Send backward" keys="[" icon={<ArrowDown />} disabled={locked || some} onSelect={() => api.reorder("backward")} />
      <Item label="Send to back" keys="⌘[" icon={<SendToBack />} disabled={locked || some} onSelect={() => api.reorder("back")} />
      <Separator />
      <Item label="Copy" keys="⌘C" icon={<Copy />} onSelect={copyLayers} />
      <Item label="Duplicate" keys="⌘D" icon={<CopyPlus />} disabled={locked || all} onSelect={api.duplicate} />
      <Item label="Group" keys="⌘G" icon={<Group />} disabled={locked || some || selected.length < 2} onSelect={() => api.wrap("Group")} />
      <Item label={hidden ? "Show" : "Hide"} keys="⇧⌘H" icon={hidden ? <Eye /> : <EyeOff />} disabled={locked || !open.length} onSelect={api.toggleHidden} />
      {api.listed() && <Item label="Rename" keys="⌘R" icon={<PencilLine />} disabled={locked || selected.length !== 1 || !open.length} onSelect={() => rename(selected[0])} />}
      <Item label={unlock ? "Unlock" : "Lock"} keys="⇧⌘L" icon={unlock ? <LockOpen /> : <Lock />} disabled={locked || !open.length} onSelect={() => api.toggleLocked()} />
      <Separator />
      <Item label="Delete" keys="⌫" icon={<Trash2 />} disabled={locked || all} destructive onSelect={api.remove} />
    </>
  );
}

const Separator = () => <div className="-mx-1 my-1 h-px bg-border" role="separator" />;

function Item({ label, keys, icon, disabled, destructive, onSelect }: { label: string; keys: string; icon: ReactNode; disabled?: boolean; destructive?: boolean; onSelect: () => void }) {
  return (
    <ContextMenuItem className="text-ui" variant={destructive ? "destructive" : "default"} disabled={disabled} onSelect={() => onSelect()}>
      {icon}
      {label}
      <KbdGroup className="ml-auto"><Shortcut keys={keys} /></KbdGroup>
    </ContextMenuItem>
  );
}
