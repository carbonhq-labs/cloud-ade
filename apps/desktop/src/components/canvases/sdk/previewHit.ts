const hits = new WeakMap<Event, Element>();

/** Restoring the children does not retarget an event already travelling to the frame. */
export function restoreHit(event: MouseEvent, frame: Element, restore: () => void) {
  restore();
  const hit = frame.ownerDocument.elementFromPoint(event.clientX, event.clientY);
  if (hit && frame.contains(hit)) hits.set(event, hit);
}

export function previewTarget(event: Event) {
  return hits.get(event) ?? event.target as Element;
}

const revealers = new WeakMap<Element, (id: string) => void>();

export function bindPreviewReveal(board: Element, reveal: (id: string) => void) {
  revealers.set(board, reveal);
  return () => revealers.delete(board);
}

/** Native drops and Ask can hit a preview without a pointer event on the board. */
export function layersAt(board: Element, x: number, y: number, accepts?: (id: string) => boolean) {
  const read = () => board.ownerDocument.elementsFromPoint(x, y)
    .filter(node => node.hasAttribute("data-layer") && board.contains(node));
  const layers = read();
  const first = accepts ? layers.find(node => accepts(node.getAttribute("data-layer")!)) : layers[0];
  if (!first?.hasAttribute("data-preview")) return layers;
  revealers.get(board)?.(first.getAttribute("data-layer")!);
  return read();
}
