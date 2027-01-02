import { useState } from "react";
import { initialFlow, type Flow } from "./Flow";
import { activate, closeOutput, emptyTabs, handoffPage, isPage, pageFromRequest, requestedOutputs, type Output, type Page, type PageId, type Pages, type Tabs } from "./outputs";

type Collection = { tabs: Tabs; pages: Pages; nodes: Flow; revision: number };
const empty: Collection = { tabs: emptyTabs, pages: {}, nodes: initialFlow, revision: 1 };

export function useOutputs(owner: string, startOnPage: boolean) {
  const [collections, set] = useState<Record<string, Collection>>(() => ({
    HandoffSDK: { ...empty, pages: { "page-0": handoffPage }, tabs: startOnPage ? activate(emptyTabs, "page-0") : emptyTabs },
  }));
  const current = collections[owner] ?? empty;
  const update = (fn: (value: Collection) => Collection, target = owner) =>
    set(old => ({ ...old, [target]: fn(old[target] ?? empty) }));
  const preview = (id?: Output, target?: string) =>
    update(c => ({ ...c, tabs: activate(c.tabs, id) }), target);
  const close = (id: Output) => update(c => ({ ...c, tabs: closeOutput(c.tabs, id) }));
  const change = (nodes: Flow) => update(c => ({ ...c, nodes, revision: Date.now() }));
  const edit = (id: PageId, patch: Partial<Page>) =>
    update(c => {
      const currentPage = c.pages[id];
      if (currentPage?.previous !== current.pages[id]?.previous) return c;
      return { ...c, pages: { ...c.pages, [id]: { ...currentPage, ...patch } } };
    });
  const generate = (text: string, summary?: string) => {
    const ids = requestedOutputs(text).filter(id => !summary || isPage(id) || id === "access");
    const latest = current.tabs.active;
    const entries = Object.keys(current.pages) as PageId[];
    const key = typeof latest === "string" && isPage(latest) ? latest : entries.at(-1);
    return ids.map(id => {
      if (!isPage(id)) return id;
      const page = pageFromRequest(text, key && current.pages[key], summary);
      const next: PageId = key && page.previous !== undefined ? key : `page-${entries.length}`;
      update(c => ({ ...c, pages: { ...c.pages, [next]: page } }));
      return next;
    });
  };
  return { ...current, preview, close, change, edit, generate };
}
