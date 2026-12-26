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
