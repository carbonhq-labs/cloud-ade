/**
 * Picks the size a hugging frame asks for along one axis, from its content's size and the frame's
 * own. A component sized in viewport units grows each time its last request lands, for ever. One
 * such growth can also be real, as when Tailwind's styles arrive with the resize, so the first is
 * taken; a second in a row goes back to the size before them and stays there.
 */
export function createHug() {
  let viewportWas: number | undefined,
    asked = 0,
    before = 0,
    repeats = 0;
  return (size: number, viewport: number) => {
    const landed = viewportWas !== undefined && viewport !== viewportWas && viewport === asked;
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
