import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import { Copy, FileDown, ImagePlus } from "lucide-react";
import { ToolbarButton } from "@ui-sdk/react/toolbar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { mediaAccept } from "../mediaImport";
import { LAYERS_TYPE, pasteLayers, readLayers } from "../layerClipboard";
import type { CanvasSession } from "../useCanvasDocument";
import { useCanvasTransfer } from "../useCanvasTransfer";
import { IconAction, Shortcut, useEditorState } from "./parts";
import { soleLayer } from "./doc";
import { typing, typingAt } from "./primitive";

type Transfer = ReturnType<typeof useCanvasTransfer>;
const TransferState = createContext<(Transfer & { layer: boolean; locked: boolean }) | null>(null);
const useTransfer = () => {
  const state = useContext(TransferState);
  if (!state) throw Error("Transfer parts render inside EditorTransfer.");
  return state;
};

/**
 * Files in and layers out, through `useCanvasTransfer`: copy, cut and paste layers (⌘C, ⌘X, ⌘V),
 * paste SVG markup or media, drop or pick files (⌘⇧K), copy a layer as SVG (⌘⇧C), export PNG, SVG
 * or PDF. Renders inside EditorRoot, since it reads the selection, and listens on the editor's root
 * for what reaches it there, and on the document for layers.
 */
export function EditorTransfer({ root, session, children }: { root: RefObject<HTMLElement | null>; session: CanvasSession; children: ReactNode }) {
  const { doc, page, selected, tool, locked, api } = useEditorState();
  const layer = soleLayer(doc, selected);
  const camera = useMemo(() => ({ latest: () => api.viewport.get() }), [api]);
  const transfer = useCanvasTransfer({
    root,
    session,
    doc,
    page,
    selected: layer,
    camera,
    tool,
    select: (id) => {
      api.select([id]);
      api.setTool("select");
    },
    surface: { board: ".cs-board", layers: ".cs-tree", locked },
  });
  // What each pasted layer was copied from, so pasting twice puts the second beside the first, not inside it.
  const pastedFrom = useRef(new Map<string, string>());
  const placeLayers = async (raw: string) => {
    const clip = readLayers(raw);
    const sources = clip.elements.filter((l) => l.parent === null).map((l) => l.id);
    const copied = new Set(clip.elements.map((l) => l.id));
    const target = api.pasteTarget((id) => copied.has(id) || copied.has(pastedFrom.current.get(id) ?? ""));
    const { layers, ids } = pasteLayers(clip, api.view().doc.tokens, target);
    await session.importLayers(target.page, target.parent, layers);
    ids.forEach((id, i) => pastedFrom.current.set(id, sources[i]));
    transfer.say("");
    if (api.view().page === target.page) api.select(ids);
  };
  const latest = useRef({ transfer, layer, locked, placeLayers });
  latest.current = { transfer, layer, locked, placeLayers };
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    // The hook's handlers read only what a native event also carries.
    const paste = (e: ClipboardEvent) => latest.current.transfer.events.onPaste(e as unknown as React.ClipboardEvent);
    const over = (e: DragEvent) => latest.current.transfer.events.onDragOver(e as unknown as React.DragEvent);
    const drop = (e: DragEvent) => latest.current.transfer.events.onDrop(e as unknown as React.DragEvent);
    const board = () => el.querySelector<HTMLElement>(".cs-board");
    // Clipboard events name `body` when no text is selected, so focus says whose they are.
    const taken = (t: Element | null) => typingAt(t) || !!t?.closest(".ce-composer, .ce-markup, [role=dialog]");
    const onLayers = (t: EventTarget | null) => t instanceof Element && el.contains(t) && !!t.closest(".cs-board, .cs-tree") && !taken(t);
    const clip = (e: ClipboardEvent) => {
      if (!e.clipboardData || !onLayers(document.activeElement)) return;
      const text = api.copy();
      if (!text) return;
      e.clipboardData.setData(LAYERS_TYPE, text);
      e.preventDefault();
      if (e.type !== "cut") return;
      api.remove();
      // The row or layer that had focus is gone, and undo and paste want it on the editor.
      board()?.focus({ preventScroll: true });
    };
    // Only a canvas reads this type, so the one on screen takes it wherever focus is but a field:
    // switching page or canvas leaves focus on the page's button or the tab.
    const pasteLayer = (e: ClipboardEvent) => {
      const raw = e.clipboardData?.getData(LAYERS_TYPE);
      const focus = document.activeElement;
      const editor = focus?.closest(".cs-app");
      if (!raw || e.defaultPrevented || taken(focus) || (editor && editor !== el) || !el.checkVisibility()) return;
      e.preventDefault();
      void latest.current.placeLayers(raw).then(() => board()?.focus({ preventScroll: true }), (error) =>
        latest.current.transfer.say(error instanceof Error ? error.message : String(error)));
    };
    const keys = (e: KeyboardEvent) => {
      const { transfer, layer, locked } = latest.current;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.code === "KeyC" || e.code === "KeyX") && onLayers(e.target)) {
        if (!api.view().selected.length) return;
        // The command fires the copy event with no text selected, and on Ctrl where ⌘ is the
        // platform's chord. Taking the key keeps the native copy from writing a second time.
        document.execCommand(e.code === "KeyC" ? "copy" : "cut");
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey || typing(e)) return;
      if (e.code === "KeyC" && layer) transfer.copy();
      else if (e.code === "KeyK" && !locked) transfer.pick();
      else return;
      e.preventDefault();
      // ⌘⇧C also toggles the crew on the document.
      e.stopPropagation();
    };
    el.addEventListener("paste", paste);
    el.addEventListener("dragover", over);
    el.addEventListener("drop", drop);
    el.addEventListener("keydown", keys);
    document.addEventListener("copy", clip);
    document.addEventListener("cut", clip);
    document.addEventListener("paste", pasteLayer);
    return () => {
      document.removeEventListener("copy", clip);
      document.removeEventListener("cut", clip);
      document.removeEventListener("paste", pasteLayer);
      el.removeEventListener("paste", paste);
      el.removeEventListener("dragover", over);
      el.removeEventListener("drop", drop);
      el.removeEventListener("keydown", keys);
    };
  }, [root, api]);
  return (
    <TransferState.Provider value={{ ...transfer, layer: !!layer, locked }}>
      {children}
      <input
        hidden
        type="file"
        accept={mediaAccept}
        multiple
        ref={transfer.input}
        data-testid="canvas-import-input"
        onChange={(e) => {
          transfer.files(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
    </TransferState.Provider>
  );
}

/** Copy as SVG and Export, beside one selected layer's kind in the inspector. */
export function TransferActions() {
  const { copy, save, exporting } = useTransfer();
  return (
    <>
      <IconAction label="Copy as SVG" shortcut="⌘⇧C" onClick={copy}>
        <Copy size={14} />
      </IconAction>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button type="button" className="cs-icon-action" disabled={exporting} aria-label="Export selection">
                <FileDown size={14} />
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>{exporting ? "Exporting…" : "Export"}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" aria-label="Export format">
          {(["png", "svg", "pdf"] as const).map((format) => (
            <DropdownMenuItem key={format} onSelect={() => save(format)}>
              {format.toUpperCase()}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/** The tool bar's import button: images, videos and SVGs, placed in the selected frame or the view. */
export function ImportTool() {
  const { pick, locked } = useTransfer();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <ToolbarButton className="cs-tool" aria-label="Import file" disabled={locked} onClick={pick}>
          <ImagePlus size={16} />
        </ToolbarButton>
      </TooltipTrigger>
      <TooltipContent>
        Import file <Shortcut keys="⌘⇧K" />
      </TooltipContent>
    </Tooltip>
  );
}

/** What the last import or export said, such as shapes an SVG import skipped. */
export function TransferNotice() {
  const { notice } = useTransfer();
  return notice ? <p className="cs-notice" role="status">{notice}</p> : null;
}
