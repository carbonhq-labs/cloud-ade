import { createContext, useCallback, useContext, useLayoutEffect, useRef, type RefObject } from "react";

/// Hears how wide the chat over the board stands, open or folded, so the editor's tools make room.
export const CanvasChatWidth = createContext<((width: number) => void) | null>(null);

const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
/// The same curve for a run in reverse, which would otherwise start slow.
const EASE_REVERSED = "cubic-bezier(0.8, 0, 0.8, 0.2)";
/// The folded button, 48px round, as `editor.css` draws it.
const BUTTON = 48;

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/// The card shrunk to the button it folds into, then whole. It reaches its edges first, corners
/// round all the way, and only then runs past them to let the shadow in.
function fold(card: HTMLElement): Keyframe[] {
  const drop = getComputedStyle(card).getPropertyValue("--ce-drop").trim() || "0px";
  const [top, left] = [card.offsetHeight - BUTTON, card.offsetWidth - BUTTON];
  return [
    { clipPath: `inset(${top}px 0px 0px ${left}px round 24px)`, transform: `translateY(${drop})` },
    { clipPath: "inset(0px 0px 0px 0px round 24px)", offset: 0.85 },
    { clipPath: "inset(-48px -48px -48px -48px round 24px)", transform: "translateY(0px)" },
  ];
}

/// Opens the chat over the board from where it stood: the card grows out of its button, and the
/// conversation unfolds upward from the closed card. Answers how to fold it back into the button.
export function useComposerMotion(
  surface: RefObject<HTMLElement | null>,
  { on, hidden, expanded, dragging }: { on: boolean; hidden: boolean; expanded: boolean; dragging: boolean },
): (then: () => void) => void {
  const was = useRef({ hidden, expanded });
  const height = useRef(0);

  useLayoutEffect(() => {
    const card = surface.current;
    const before = was.current;
    was.current = { hidden, expanded };
    if (!on || !card || hidden || dragging || still()) return;
    if (before.hidden) {
      card.animate(fold(card), { duration: 280, easing: EASE });
      for (const part of card.children) part.animate([{ opacity: 0 }, {}], { duration: 200, easing: "ease-out" });
    } else if (before.expanded !== expanded && height.current) {
      card.animate([{ height: `${height.current}px` }, { height: `${card.offsetHeight}px` }], { duration: 260, easing: EASE });
    }
  }, [surface, on, hidden, expanded, dragging]);

  // After the effect above, which needs the height from before the change. Typing grows the card
  // with no render here, so it is watched.
  useLayoutEffect(() => {
    const card = surface.current;
    if (!on || !card || hidden) return;
    const observer = new ResizeObserver(() => { height.current = card.offsetHeight; });
    observer.observe(card);
    return () => observer.disconnect();
  }, [surface, on, hidden]);

  const onWidth = useContext(CanvasChatWidth);
  useLayoutEffect(() => {
    const card = surface.current;
    if (!on || !card || !onWidth) return;
    // Nothing is where the whole page is hidden, and the card is as wide as before on the way back.
    const read = () => { if (card.offsetWidth) onWidth(card.offsetWidth); };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(card);
    return () => observer.disconnect();
  }, [surface, on, hidden, onWidth]);

  return useCallback((then) => {
    const card = surface.current;
    if (!on || !card || still()) return then();
    for (const part of card.children) part.animate([{}, { opacity: 0 }], { duration: 120, fill: "forwards" });
    const closing = card.animate(fold(card), { duration: 200, easing: EASE_REVERSED, fill: "forwards", direction: "reverse" });
    closing.finished.then(then, then);
  }, [surface, on]);
}
