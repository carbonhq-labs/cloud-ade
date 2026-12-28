import { chordFor } from "@/hooks/useShortcuts";
import { DIGIT_CHORDS, modsFor } from "@/lib/digitChords";
import { IS_MAC } from "@/lib/platform";
import type { ShortcutId } from "@/lib/shortcuts";

/// Carbon's shortcuts that work while the canvas has the keyboard. The rest mean something in the
/// editor too, like ⌘D, and there the editor wins.
const KEPT: ShortcutId[] = [
  "session.new", "session.prev", "session.next", "group.prev", "group.next", "nav.back", "nav.forward",
  "tab.close", "tab.prev", "tab.next", "tab.reopen", "terminal.toggle", "panel.toggle", "crew.toggle",
  "panel.tab.prev", "panel.tab.next", "browser.newTab", "design.open", "spaces.open", "page.new",
  "atoms.open", "automations.open", "attach", "settings",
];

/// Digits with ⌥ alone type characters, so only a row on ⌘ or ⌃ is taken from the editor.
export function canvasChords() {
  // ⌘B is the editor's Bold, which toggles the layers itself where no text is selected.
  const sidebar = chordFor("sidebar.toggle");
  const bold = sidebar?.key.toLowerCase() === "b" && sidebar.meta && !sidebar.alt && !sidebar.shift;
  const kept = (bold ? KEPT : [...KEPT, "sidebar.toggle" as const]).flatMap((id) => {
    const chord = chordFor(id);
    if (!chord) return [];
    const { key, code, meta, alt, shift } = chord;
    return [{ key: key.toLowerCase(), code, meta: meta && IS_MAC, ctrl: meta && !IS_MAC, alt, shift }];
  });
  const digits = DIGIT_CHORDS.flatMap(({ id, slots }) => {
    const mods = modsFor(id);
    if (!mods.meta && !mods.ctrl) return [];
    return Array.from({ length: slots }, (_, slot) => ({ ...mods, code: `Digit${(slot + 1) % 10}` }));
  });
  return [...kept, ...digits];
}
