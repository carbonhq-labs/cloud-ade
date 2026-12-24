/**
 * Picks the size a hugging frame asks for along one axis, from its content's size and the frame's
 * own. A component sized in viewport units grows each time its last request lands, for ever. One
 * such growth can also be real, as when Tailwind's styles arrive with the resize, so the first is
 * taken; a second in a row goes back to the size before them and stays there.
 */
export function createHug() {
  let sizeWas: number | undefined,
    viewportWas: number | undefined,
    asked = 0,
    before = 0,
    repeats = 0;
  return (size: number, viewport: number) => {
    // The same reading again, as when the observer reports what the resize already did, says nothing new.
    if (size === sizeWas && viewport === viewportWas) return asked;
    const landed = viewportWas !== undefined && viewport !== viewportWas && viewport === asked;
    sizeWas = size;
    viewportWas = viewport;
    if (!landed || size === asked) {
      repeats = 0;
      return (asked = size);
    }
    repeats++;
    if (repeats === 1) {
      before = asked;
      return (asked = size);
    }
    return repeats === 2 ? (asked = before) : asked;
  };
}

/** Reports the size a frame should take each time its content or the frame itself changes size. */
export function watchHug(root: HTMLElement, report: (size: { width: number; height: number }) => void) {
  const width = createHug(),
    height = createHug();
  const measure = () => {
    const box = root.getBoundingClientRect();
    report({ width: width(Math.ceil(box.width), innerWidth), height: height(Math.ceil(box.height), innerHeight) });
  };
  new ResizeObserver(measure).observe(root);
  // Read as each request lands, or the content's next growth would look like the frame's doing.
  addEventListener("resize", measure);
  // For a hidden window, where no frame comes to run the observer.
  setTimeout(measure, 250);
}
