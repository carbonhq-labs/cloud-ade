import { useTranslate } from "@/lib/i18n";
import { createContext, useContext, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, Users } from "lucide-react";

import PanelLeftIcon from "@/components/icons/PanelLeftIcon";
import { HeaderIconButton } from "@/components/layout/IssueTabs";
import { SidebarToggle } from "@/components/Sidebar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useHotkey } from "@/hooks/useHotkey";
import * as icons from "./editorIcons";

/// The File menu's glyphs, by the ids the editor sends.
const MENU_ICONS: Record<string, string> = {
  "file/import-html": icons.CODE,
  "view/rulers": icons.RULER,
  "view/layout-grids": icons.GRID,
  "view/pixel-grid": icons.GRID,
  "view/toggle-ui": icons.PANELS,
  "object/frame": icons.FRAME,
  "object/wrap-layout": icons.FRAME,
};

/// What the editor says its bar holds. `page` is null while a selection has the inspector.
export type CanvasBarState = {
  layers: boolean;
  page: boolean | null;
  status: { tone: "good" | "busy" | "bad"; text: string; help: string; people: number; press: boolean } | null;
  menu: ({ id: string; label: string; keys: string | null; checked?: boolean | null } | null)[];
};

/// How wide the editor's layers open, their hairline included.
export const CANVAS_LAYERS_W = 261;

/// Where the app's top rail takes the editor's controls: the layers toggle after the back and forward
/// buttons, the rest at its far end. Without a provider the editor draws a row of its own; with one, and no places in it,
/// the rail is showing something else and nothing is drawn. `onSidebar` hears how wide the layers
/// are, so the rail's divider stands over their edge.
export const CanvasRailSlot = createContext<{
  start: HTMLElement | null;
  end: HTMLElement | null;
  sidebar: number;
  onSidebar: (width: number) => void;
} | null>(null);

/** The editor's File menu, layers toggle, page settings and saving status. `run` sends a press to it. */
export function CanvasBar({ bar, run, focus, offline, children }: { bar: CanvasBarState | null; run: (command: string) => void; focus: () => void; offline?: boolean; children?: ReactNode }) {
  const tr = useTranslate();
  const rail = useContext(CanvasRailSlot);
  const toggleLayers = () => run("layers");
  useHotkey("sidebar.toggle", toggleLayers, { enabled: !!rail?.start && !!bar, page: true });

  // Trouble in the editor itself comes before the workspace being out of reach.
  const status = offline && bar?.status?.tone === "good"
    ? { ...bar.status, tone: "busy" as const, text: tr("Offline"), help: tr("Your changes are kept on this computer and sent when you’re back online.") }
    : bar?.status;
  const end = bar && (
    <div role="group" aria-label={tr("Canvas tools")} className="flex shrink-0 items-center gap-1">
      {children}
      {status && <Status status={status} onPress={() => run("status")} />}
      <FileMenu entries={bar.menu} run={run} focus={focus} />
      <HeaderIconButton label={tr("Page color and theme variables")} expanded={!!bar.page} disabled={bar.page === null} onClick={() => run("page")}>
        <Glyph d={icons.PAGE} />
      </HeaderIconButton>
    </div>
  );

  if (rail) {
    return (
      <>
        {rail.start && createPortal(<SidebarToggle onToggle={toggleLayers} expanded={bar ? bar.layers : rail.sidebar > 0} />, rail.start)}
        {rail.end && createPortal(end, rail.end)}
      </>
    );
  }
  return (
    <div className="flex h-9 shrink-0 items-center gap-0.5 px-2">
      <HeaderIconButton label={tr("Toggle layers")} expanded={bar?.layers ?? false} disabled={!bar} onClick={toggleLayers}>
        <PanelLeftIcon className="size-4" />
      </HeaderIconButton>
      <span className="flex-1" />
      {end}
    </div>
  );
}

function Glyph({ d }: { d: string }) {
  return <svg viewBox="0 0 16 16" fill="currentColor" className="size-4" aria-hidden><path d={d} /></svg>;
}

function FileMenu({ entries, run, focus }: { entries: CanvasBarState["menu"]; run: (command: string) => void; focus: () => void }) {
  const tr = useTranslate();
  // Some of these open a dialog in the editor, which then needs the keyboard.
  const picked = useRef(false);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="ce-chip shrink-0 px-[11px] text-xs font-normal">
          {tr("File")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label={tr("File")}
        align="end"
        sideOffset={6}
        className="ce-menu w-auto min-w-[178px]"
        onCloseAutoFocus={(event) => {
          if (!picked.current) return;
          picked.current = false;
          event.preventDefault();
          focus();
        }}
      >
        {entries.map((entry, index) => entry ? (
          <DropdownMenuItem
            key={entry.id}
            {...(entry.checked != null && { role: "menuitemcheckbox", "aria-checked": entry.checked })}
            onSelect={() => { picked.current = true; run(entry.id); }}
          >
            {entry.checked ? <Check aria-hidden /> : MENU_ICONS[entry.id] && <Glyph d={MENU_ICONS[entry.id]} />}
            {entry.label}
            {entry.keys && <span className="ce-menu-keys">{entry.keys}</span>}
          </DropdownMenuItem>
        ) : <DropdownMenuSeparator key={index} />)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Status({ status, onPress }: { status: NonNullable<CanvasBarState["status"]>; onPress: () => void }) {
  const tr = useTranslate();
  const content = (
    <>
      <span aria-hidden className="ce-status-dot size-[7px] shrink-0 rounded-full" data-tone={status.tone} />
      {status.text}
      {status.people > 0 && <span className="flex items-center gap-1" aria-label={tr("Open in {{0}} places", status.people)}><Users className="size-3.5" />{status.people}</span>}
    </>
  );
  const shown = status.press
    ? <Button variant="ghost" size="sm" onClick={onPress} className="shrink-0 gap-1.5 px-2 text-xs font-normal text-muted-foreground">{content}</Button>
    : <span role="status" className="flex h-7 shrink-0 items-center gap-1.5 px-2 text-xs text-muted-foreground">{content}</span>;
  if (!status.help) return shown;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{shown}</TooltipTrigger>
      <TooltipContent side="bottom">{status.help}</TooltipContent>
    </Tooltip>
  );
}
