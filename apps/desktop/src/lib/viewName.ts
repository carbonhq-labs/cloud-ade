import type { Place } from "@/lib/navHistory";

/// What `view_opened` reports for where the reader is: a fixed name, never a
/// session id, a file or a folder. Read off the same `Place` back and forward
/// record, so a new page shows up here without a line of its own.
export function viewName(place: Place, viewTab: string, sessionSelected: boolean): string {
  switch (place.page) {
    case "settings":
      return `settings:${place.tab}`;
    case "tasks":
      return sessionSelected ? `session:${tabKind(viewTab)}` : "new_task";
    default:
      return place.page;
  }
}

/// A tab's kind. Terminal, New tab and doc tabs carry an id after the colon,
/// which is the reader's and stays here.
export function tabKind(tab: string): string {
  const colon = tab.indexOf(":");
  if (colon < 0) return tab;
  const kind = tab.slice(0, colon);
  return kind === "newtab" ? "new_tab" : kind;
}
