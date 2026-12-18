import { useLayoutEffect } from "react";
import type { Document, Layer } from "@/components/canvases/document";

/**
 * Has the board's overlays measure again once React has drawn layers that may sit somewhere new:
 * a different set, a new document, the edited text or the playing video. Every frame name measures
 * on a relayout, so a render for a pick or a tool asks for none.
 */
export function useRelayout(api: { relayout: () => void }, drawn: Layer[], doc: Document, editing: string | null, video: string | null) {
  // The ids, not the array: the board builds a new one on every pick. `doc` covers their content.
  const ids = drawn.map((l) => l.id).join(" ");
  useLayoutEffect(() => api.relayout(), [api, ids, doc, editing, video]);
}
