import { useTranslate } from "@/lib/i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { getCurrentWindow, type Window } from "@tauri-apps/api/window";

import { useFullscreen } from "@/hooks/useFullscreen";
import { IS_MAC, IS_WINDOWS } from "@/lib/platform";
import { invoke } from "@/lib/transport";
import { cn } from "@/lib/utils";

/// The window throws outside Tauri rather than rejecting, so a browser gets none.
function appWindow(): Window | null {
  if (IS_MAC || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return null;
  try {
    return getCurrentWindow();
  } catch {
    return null;
  }
}

// F11, the Windows and Linux way into fullscreen; the Mac's lives in its View
// menu. Bound once here, since several shells can be mounted at a time.
const fullscreenWindow = appWindow();
if (fullscreenWindow) {
  window.addEventListener("keydown", (e) => {
    if (e.key !== "F11" || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    void fullscreenWindow.isFullscreen().then((on) => fullscreenWindow.setFullscreen(!on));
  });
}

/// Windows 11 opens snap layouts after this long on a native maximize button.
const SNAP_HOVER_MS = 500;

/// The Mac keeps its native traffic lights.
export function WindowControls({ className }: { className?: string }) {
  const tr = useTranslate();
  const [win] = useState(appWindow);
  const [maximized, setMaximized] = useState(false);
  const snapTimer = useRef<number | undefined>(undefined);
  const fullscreen = useFullscreen();

  useEffect(() => {
    if (!win) return;
    let live = true;
    const read = () => void win.isMaximized().then((value) => live && setMaximized(value), () => {});
    read();
    const unlisten = win.onResized(read);
    return () => {
      live = false;
      window.clearTimeout(snapTimer.current);
      void unlisten.then((stop) => stop());
    };
  }, [win]);

  // Fullscreen takes the window's buttons away, as it does the traffic lights.
  if (!win || fullscreen) return null;

  const hoverMaximize = (over: boolean) => {
    window.clearTimeout(snapTimer.current);
    if (over && IS_WINDOWS) {
      snapTimer.current = window.setTimeout(() => void invoke("show_snap_layouts").catch(() => {}), SNAP_HOVER_MS);
    }
  };

  const buttons = [
    { id: "minimize", label: tr("Minimize"), onClick: () => void win.minimize(), icon: <MinimizeGlyph /> },
    {
      id: "maximize",
      label: maximized ? tr("Restore") : tr("Maximize"),
      onClick: () => {
        hoverMaximize(false);
        void win.toggleMaximize();
      },
      onPointerEnter: () => hoverMaximize(true),
      onPointerLeave: () => hoverMaximize(false),
      icon: maximized ? <RestoreGlyph /> : <MaximizeGlyph />,
    },
    { id: "close", label: tr("Close"), onClick: () => void win.close(), icon: <CloseGlyph />, close: true },
  ];
  if (IS_WINDOWS) buttons.reverse();

  return (
    <div role="group" aria-label={tr("Window")} className={cn(
      "window-controls flex h-(--titlebar-h) shrink-0",
      IS_WINDOWS ? "absolute top-0 left-0 z-10 items-stretch" : "items-center gap-2.5 pr-3 pl-1",
      className,
    )}>
      {buttons.map(({ id, label, icon, close, ...handlers }) => (
        <button
          key={id}
          type="button"
          aria-label={label}
          {...handlers}
          className={cn(
            "flex cursor-default items-center justify-center text-foreground/80 transition-colors outline-none focus-visible:ring-1 focus-visible:ring-ring",
            IS_WINDOWS
              ? cn("w-(--windows-button-w) hover:bg-foreground/10 active:bg-foreground/15", close && "hover:bg-[#c42b1c] hover:text-white active:bg-[#c42b1c]/90 active:text-white")
              : "size-6 rounded-full bg-foreground/10 hover:bg-foreground/15 active:bg-foreground/20",
          )}
        >
          {icon}
        </button>
      ))}
    </div>
  );
}

function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg aria-hidden viewBox="0 0 10 10" className={IS_WINDOWS ? "size-2.5" : "size-2"} fill="none" stroke="currentColor" strokeWidth={IS_WINDOWS ? 1 : 1.4}>
      {children}
    </svg>
  );
}

const MinimizeGlyph = () => <Glyph><path d="M0 5.5h10" /></Glyph>;
const MaximizeGlyph = () => <Glyph><rect x="0.5" y="0.5" width="9" height="9" /></Glyph>;
const RestoreGlyph = () => <Glyph><path d="M2.5 2.5V0.5h7v7h-2M0.5 2.5h7v7h-7z" /></Glyph>;
const CloseGlyph = () => <Glyph><path d="M0.5 0.5l9 9M9.5 0.5l-9 9" /></Glyph>;
