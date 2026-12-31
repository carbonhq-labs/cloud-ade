import { LayoutGrid } from "lucide-react";
import { PenNibGlyph } from "@/components/app/glyphs";
import { AddTab, ItemTab } from "@/components/app/Tabs";
import { PageWindow } from "./AppWindow";
import { Frame } from "./Windows";

const PAGE = "M5.2 0.95h4.79c0.2 0 0.39 0.08 0.53 0.22l3.26 3.26c0.14 0.14 0.22 0.33 0.22 0.53v6.89c-0.03 0.83-0.4 1.72-0.94 2.26-0.54 0.54-1.43 0.91-2.26 0.94h-5.6c-0.83-0.03-1.72-0.4-2.26-0.94-0.54-0.54-0.91-1.43-0.94-2.26v-7.7c0.03-0.83 0.4-1.72 0.94-2.26 0.54-0.54 1.43-0.91 2.26-0.94z";

/// Design with a board open. The editor draws itself on the graphics card, so
/// `canvas.webp` is a capture of the shipped one at 1500 × 609, drawn here at its
/// own size; the window round it is the app's, as on the other slides.
export function CanvasWindow() {
  return (
    <Frame label={["Carbon's canvas editor: layers on the left, three phone screens on the board, and the selected layer's properties on the right", "L’éditeur de canevas de Carbon : les calques à gauche, trois écrans de téléphone sur le canevas et les propriétés du calque choisi à droite"]} width={1562} height={659}>
      <PageWindow
        place="design"
        sidebar={261}
        tabs={
          <>
            <ItemTab icon={<LayoutGrid className="size-3.5" />} label="Dashboard" fixed />
            <ItemTab icon={<PenNibGlyph className="size-3.5" />} label="Tideline" active />
            <AddTab />
          </>
        }
        tools={
          <div className="flex shrink-0 items-center gap-1 pr-1">
            <span className="flex h-7 items-center gap-1.5 px-2 text-xs text-muted-foreground"><i className="size-[7px] rounded-full bg-[#4ade80]" />Saved</span>
            <span className="flex h-7 items-center rounded-[10px] bg-white/15 px-[11px] text-xs">File</span>
            <span className="grid size-7 place-items-center text-muted-foreground">
              <svg viewBox="0 0 16 16" fill="currentColor" className="size-4" aria-hidden><path d={PAGE} /></svg>
            </span>
          </div>
        }
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/deck/canvas.webp" alt="" width={1500} height={609} className="block size-full object-cover object-left-top" />
      </PageWindow>
    </Frame>
  );
}
