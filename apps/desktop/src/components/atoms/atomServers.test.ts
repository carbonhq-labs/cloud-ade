import { expect, it } from "vitest";
import type { MachineProject } from "@/lib/projectMachines";
import { fromServer, mergeInventories, serverMove } from "./atomServers";
import type { Atom, AtomInventory } from "./types";
import { githubProjects } from "./useAtomProjects";

const atom = (id: string, more: Partial<Atom> = {}) => ({ id, name: id, folder: `/atoms/${id}`, favorite: false, ...more }) as Atom;
const list = (...atoms: Atom[]): AtomInventory => ({ root: "/atoms", atoms, board: true });
const ids = (inventory: AtomInventory | null) => inventory?.atoms.map(a => a.id);

it("puts every machine's Atoms in one list, favorites first, in the order arranged here", () => {
  const by = { local: list(atom("a"), atom("b")), vps: fromServer(list(atom("fav", { favorite: true }), atom("c")), "vps") };
  expect(ids(mergeInventories(by, []))).toEqual(["fav", "a", "b", "c"]);
  expect(ids(mergeInventories(by, ["c", "a", "b"]))).toEqual(["fav", "c", "a", "b"]);
});

it("draws an Atom once while both machines hold it, on the one that still answers", () => {
  const by = { local: list(atom("a", { moving: { operation: "op" } as Atom["moving"] })), vps: fromServer(list(atom("a")), "vps") };
  const merged = mergeInventories(by, [])!;
  expect(merged.atoms).toHaveLength(1);
  expect(merged.atoms[0].folder).toBe("carbon://vps/atoms/a");
});

it("asks a server to place an Atom among its own alone", () => {
  const atoms = mergeInventories({ local: list(atom("a"), atom("b")), vps: fromServer(list(atom("c")), "vps") }, [])!.atoms;
  expect(serverMove(atoms, { id: "b", favorite: false, before: "a" }).before).toBe("a");
  expect(serverMove(atoms, { id: "a", favorite: false, before: "c" }).before).toBeNull();
});

it("tells a Cloud Atom of every GitHub project once, and of no other", () => {
  const project = (name: string, remote: string | null) => ({ path: "/" + name, name, remote, folders: [] }) as unknown as MachineProject;
  expect(githubProjects([project("Shop", "github.com/Acme/Shop"), project("Notes", null), project("Lab", "gitlab.com/acme/lab")],
    [{ repo: "acme/shop" }, { repo: "acme/api" }, { repo: "acme/old", archived: true }])).toEqual([
    { name: "api", repo: "acme/api" }, { name: "Shop", repo: "Acme/Shop" }]);
});
