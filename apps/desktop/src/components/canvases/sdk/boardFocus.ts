/** Where the canvas hears its keys from: the board, the layers list and the tool bars. */
const surface = ".cs-board, .cs-tree, .cs-toolbar";

/**
 * Keeps the keyboard on the canvas. When what had focus there goes away or stops taking it, focus
 * falls to the page, where the canvas hears no key until the next click; the board takes it instead.
 * It takes it back from a pressed tool too. Focus that sat anywhere else, or that a press moved off
 * the canvas, is left alone.
 */
export function keepBoardFocus(board: HTMLElement) {
  const root = board.closest(".ce-editor") ?? board;
  const page = board.ownerDocument;
  // A comment is typed into on the board, but never hands its keys to it.
  const onCanvas = (t: EventTarget | null) => t instanceof Element && root.contains(t) && !!t.closest(surface) && !t.closest(".ce-markup");
  const nowhere = () => !page.activeElement || page.activeElement === page.body;
  let held = onCanvas(page.activeElement),
    pressedAway = false;
  const settle = () => {
    if (held && !pressedAway && nowhere()) board.focus({ preventScroll: true });
  };
  const moved = (e: FocusEvent) => {
    held = onCanvas(e.target);
  };
  // Once the browser is done moving focus: it names no target for a frame it is moving into.
  const lost = (e: FocusEvent) => {
    if (!e.relatedTarget) setTimeout(settle);
  };
  // The browser moves focus in the press's own task, and a text losing it is redrawn in there too.
  const press = (e: Event) => {
    if (onCanvas(e.target)) return;
    pressedAway = true;
    setTimeout(() => {
      pressedAway = false;
      if (nowhere()) held = false;
    });
  };
  // A pressed tool works on the board, so the keys stay there. A Mac's WebKit focuses no button: the
  // press lands on the root. Enter on a button, which clicks it with no `detail`, keeps its focus.
  const clicked = (e: MouseEvent) => {
    if (!e.detail || !onCanvas(e.target) || (e.target as Element).closest("[aria-haspopup]")) return;
    const at = page.activeElement;
    if (at === root || at?.closest(".cs-toolbar")) board.focus({ preventScroll: true });
  };
  // WebKit sends no event when the element with focus is removed.
  const removals = new MutationObserver(settle);
  removals.observe(root, { childList: true, subtree: true });
  page.addEventListener("focusin", moved);
  page.addEventListener("focusout", lost);
  page.addEventListener("pointerdown", press, true);
  page.addEventListener("mousedown", press, true);
  page.addEventListener("click", clicked);
  return () => {
    removals.disconnect();
    page.removeEventListener("focusin", moved);
    page.removeEventListener("focusout", lost);
    page.removeEventListener("pointerdown", press, true);
    page.removeEventListener("mousedown", press, true);
    page.removeEventListener("click", clicked);
  };
}
