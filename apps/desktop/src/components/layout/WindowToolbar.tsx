import { IS_MAC, IS_WINDOWS_DESKTOP } from "@/lib/platform";
import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

/// Keeps every page's controls clear of the window buttons on the same frame.
export default function WindowToolbar({
  fullscreen,
  className,
  ...props
}: ComponentProps<"header"> & { fullscreen: boolean }) {
  return (
    <header
      // Tauri stops at buttons itself; deep keeps labels from becoming dead drag strips.
      data-tauri-drag-region="deep"
      className={cn(
        "relative flex h-(--titlebar-h) shrink-0 items-center gap-2 overflow-hidden pr-3 pl-(--toolbar-inset)",
        "[--toolbar-inset:0.75rem]",
        IS_MAC && !fullscreen && "[--toolbar-inset:var(--traffic-lights-w)]",
        IS_WINDOWS_DESKTOP && !fullscreen && "[--toolbar-inset:calc(3*var(--windows-button-w)+0.75rem)]",
        // Three adjacent 28px controls, then the header's 8px gap before the tabs.
        "[--tabs-lead:calc(var(--toolbar-inset)+5.75rem)]",
        className,
      )}
      {...props}
    />
  );
}
