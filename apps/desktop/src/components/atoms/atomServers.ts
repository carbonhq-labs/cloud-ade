import { LOCAL, qualify, serverOfPath, type ServerId } from "@/lib/transport";
import { applyMove, type AtomMove } from "./atomOrder";
import type { Atom, AtomInventory } from "./types";

/// Every machine's Atoms, each list in its own server's order.
export type Inventories = Readonly<Record<ServerId, AtomInventory>>;

/// The machine an Atom lives on.
export const atomServer = (atom: Pick<Atom, "folder">): ServerId => serverOfPath(atom.folder);

/// A server's answer with its folders spelled the way the app keys them. Board
/// is This Mac's alone, so another machine's Atoms carry none.
export function fromServer(inventory: AtomInventory, server: ServerId): AtomInventory {
  if (server === LOCAL) return inventory;
  return {
    ...inventory, root: qualify(inventory.root, server), sharedFolder: undefined, board: false,
    atoms: inventory.atoms.map(atom => ({ ...atom, folder: qualify(atom.folder, server), board: undefined })),
  };
}

/// Every machine's Atoms as one list. Each server keeps the order of its own;
/// `order`, the ids as last arranged here, says only whose turn it is.
export function mergeInventories(by: Inventories, order: readonly string[]): AtomInventory | null {
  const servers = [LOCAL, ...Object.keys(by).filter(id => id !== LOCAL).sort()].filter(id => by[id]);
  if (!servers.length) return null;
  const base = by[LOCAL] ?? { root: "", atoms: [] };
  const held = new Map<string, Atom>();
  for (const id of servers) for (const atom of by[id].atoms) {
    const other = held.get(atom.id);
    // Mid-move both machines hold it, and the one that still answers wins.
    if (!other || (other.moving && !atom.moving)) held.set(atom.id, atom);
  }
  if (servers.length === 1) return base;
  const atoms = [true, false].flatMap(favorite => {
    const waiting = new Map(servers.map(id => [id, by[id].atoms.filter(a => held.get(a.id) === a && a.favorite === favorite)]));
    const out: Atom[] = [];
    for (const id of order) {
      const atom = held.get(id);
      const next = atom?.favorite === favorite && waiting.get(atomServer(atom))?.shift();
      if (next) out.push(next);
    }
    return [...out, ...servers.flatMap(id => waiting.get(id)!)];
  });
  return { ...base, atoms };
}

/// A move as the Atom's own server takes it: that server knows only its own
/// Atoms, so `before` names the next of those on the same side.
export function serverMove(atoms: readonly Atom[], move: AtomMove): AtomMove {
  const next = applyMove(atoms, move);
  const at = next.findIndex(a => a.id === move.id);
  if (at < 0) return move;
  const server = atomServer(next[at]);
  const before = next.slice(at + 1).find(a => a.favorite === move.favorite && atomServer(a) === server);
  return { ...move, before: before?.id ?? null };
}
