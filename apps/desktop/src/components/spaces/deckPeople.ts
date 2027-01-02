import type { OpfEditor } from "@openpresentation/opf-editor/workspace";
import { pathOf, placeOf } from "@/lib/liveDeck";
import { nameOf, type Present } from "@/lib/liveSpaces";
import type { Person } from "./LivePeople";

type Slides = { slides: { id?: string }[] };
const deckOf = (editor: OpfEditor) => editor.session.snapshot().presentation as Slides;

/// What this window shows the others: the slide it is on, and what is selected there.
export function shownOf(editor: OpfEditor, path: string | null) {
  const deck = deckOf(editor);
  return { slide: deck.slides[editor.slideIndex]?.id ?? null, place: path?.startsWith(`slides.${editor.slideIndex}.`) ? placeOf(deck, path) : null };
}
/// The slide somebody is on, or -1. They can be a moment ahead of this window.
export const slideOfSeat = (editor: OpfEditor, seat: Present | undefined) => {
  const slide = seat?.state?.slide;
  return typeof slide === "string" ? deckOf(editor).slides.findIndex(({ id }) => id === slide) : -1;
};

const tagged = (className: string, { name, color }: { name: string; color: string }) => {
  const made = document.createElement("span");
  made.className = className;
  made.style.setProperty("--person", color);
  made.title = name;
  return made;
};

/// Puts each person on the thumbnail of the slide they are on, and a named outline around what they selected on this one.
export function drawDeckPeople(editor: OpfEditor, rail: HTMLElement, layer: HTMLElement, people: Person[]) {
  const others = people.filter(({ you }) => !you);
  rail.querySelectorAll<HTMLElement>(".opf-thumbs-slot").forEach((slot, index) => {
    const here = others.filter(({ seats }) => seats.some((seat) => slideOfSeat(editor, seat) === index));
    const key = here.map(({ key: one, name }) => `${one} ${name}`).join("\n");
    if ((slot.dataset.people ?? "") === key) return;
    slot.dataset.people = key;
    slot.querySelector(".spaces-deck-here")?.remove();
    if (!here.length) return;
    const row = document.createElement("span");
    row.className = "spaces-deck-here";
    row.append(...here.slice(0, 4).map((person) => {
      const mark = tagged("spaces-deck-mark", person);
      mark.textContent = [...person.name][0] ?? "";
      return mark;
    }));
    if (here.length > 4) row.append(`+${here.length - 4}`);
    slot.append(row);
  });

  const frame = layer.getBoundingClientRect();
  const targets = [...layer.parentElement!.querySelectorAll<SVGElement>(".opf-canvas-preview [data-opf-path]")];
  layer.replaceChildren(...others.flatMap(({ color, seats }) => seats.flatMap((seat) => {
    if (slideOfSeat(editor, seat) !== editor.slideIndex) return [];
    const path = pathOf(deckOf(editor), seat.state?.place);
    const target = path && targets.find((node) => node.getAttribute("data-opf-path") === path);
    if (!target) return [];
    const box = (target.querySelector(":scope > .opf-selection") ?? target).getBoundingClientRect();
    const mark = tagged("spaces-deck-selected", { name: nameOf(seat), color });
    Object.assign(mark.style, { left: `${box.left - frame.left}px`, top: `${box.top - frame.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    const label = document.createElement("span");
    label.textContent = nameOf(seat);
    mark.append(label);
    return [mark];
  })));
}
