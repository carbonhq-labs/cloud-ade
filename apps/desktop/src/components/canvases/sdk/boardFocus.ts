/** Where the canvas hears its keys from: the board, the layers list and the tool bars. */
const surface = ".cs-board, .cs-tree, .cs-toolbar";
/** What the reader types into there: a text, a component's own fields and an Ask note. */
const typedInto = "[contenteditable], input, textarea, iframe, carbon-annotate";

/** Focuses the board for the reader, unmarked: a ring round the whole canvas is for one who tabs to it. */
export function focusBoard(board: HTMLElement) {
  board.focus({ preventScroll: true });
  // An attribute, since WebKit ignores `focusVisible: false`.
  board.toggleAttribute("data-focus-given", board.ownerDocument.activeElement === board);
}

/**
 * Keeps the keyboard on the canvas. When what had focus there goes away or stops taking it, focus
 * falls to the page, where the canvas hears no key until the next click; the board takes it instead.
 * It takes it back from a pressed tool too. Focus that sat anywhere else, or that a press moved off
 * the canvas, is left alone, and so are keys still being typed when an agent's edit ends the typing:
 * the next Backspace would delete a layer.
 */
export function keepBoardFocus(board: HTMLElement) {
  const root = board.closest(".ce-editor") ?? board;
  const page = board.ownerDocument;
  // A comment is typed into on the board, but never hands its keys to it.
  const onCanvas = (t: EventTarget | null) => t instanceof Element && root.contains(t) && !!t.closest(surface) && !t.closest(".ce-markup");
  const nowhere = () => !page.activeElement || page.activeElement === page.body;
  let held = false,
    typing = false,
    pressedAway = false;
  const read = () => {
    const at = page.activeElement;
    if (!at || nowhere()) return;
    // A button in the list that turns off or goes leaves Tab where it was, on the way to the rows.
    held = onCanvas(at) && !at.closest(".cs-tree button");
    typing = !!at.closest(typedInto);
  };
  read();
  const settle = () => {
    if (!held || pressedAway || !nowhere()) return;
    if (typing) held = false;
    else focusBoard(board);
  };
  // Once the browser is done moving focus: it names no target for a frame it is moving into.
  const lost = (e: FocusEvent) => {
    // Another window taking focus leaves the board the active element, and it is given focus back.
    if (e.target === board && page.activeElement !== board) board.removeAttribute("data-focus-given");
    if (!e.relatedTarget) setTimeout(settle);
  };
  // Focus going into a frame is heard only as the window losing it.
  const left = () => void setTimeout(read);
  // The reader ends the typing: the keys are the board's, unless they turn out to type on.
  const done = () => {
    typing = false;
    setTimeout(read);
  };
  const escape = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !e.isComposing) done();
  };
  // The browser moves focus in the press's own task, and a text losing it is redrawn in there too.
  const press = (e: Event) => {
    if (onCanvas(e.target)) return done();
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
    if (at === root || at?.closest(".cs-toolbar")) focusBoard(board);
  };
  // WebKit sends no event when the element with focus is removed.
  const removals = new MutationObserver(settle);
  removals.observe(root, { childList: true, subtree: true });
  page.addEventListener("focusin", read);
  window.addEventListener("blur", left);
  page.addEventListener("keydown", escape, true);
  page.addEventListener("focusout", lost);
  page.addEventListener("pointerdown", press, true);
  page.addEventListener("mousedown", press, true);
  page.addEventListener("click", clicked);
  return () => {
    removals.disconnect();
    page.removeEventListener("focusin", read);
    window.removeEventListener("blur", left);
    page.removeEventListener("keydown", escape, true);
    page.removeEventListener("focusout", lost);
    page.removeEventListener("pointerdown", press, true);
    page.removeEventListener("mousedown", press, true);
    page.removeEventListener("click", clicked);
  };
}
