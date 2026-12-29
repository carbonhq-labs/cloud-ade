import type { Atom, AtomInventory } from "@/components/atoms/types";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { setCloudHandoff } from "./cloudHandoff";
import {
  ATOM_MOVES, cloudAtomMade, cloudServer, deleteCloudThread, hideCloudAtom, isCloudAtom, releaseCloudThread, reserveCloudThread, startCloudThread, wakeCloudThread,
  type AtomSketch, type CloudTerms,
} from "./cloudThreads";
import { serverConnected, serverName } from "./servers";
import { shorten } from "./shorten";
import { invoke, LOCAL, serverOfPath, type ServerId } from "./transport";

/// Where an Atom goes: a connected machine, or a Cloud machine made for it.
export type AtomPlace = { server: ServerId } | { terms: CloudTerms };

/// An Atom being made or moved, kept until it is settled so an app that quits
/// halfway finishes the job the next time it runs.
type Pending =
  | { kind: "create"; to: ServerId; atom: AtomSketch; model?: string }
  | { kind: "move"; to: ServerId; from: ServerId; id: string; session: string; name: string; operation: string; model?: string;
    /// The target was asked to take it, so only the target can say it did not.
    sent?: boolean };

const all = () => readLocalStorage<Record<string, Pending>>(ATOM_MOVES, {});
const keep = (pending: Pending) => writeLocalStorage(ATOM_MOVES, { ...all(), [pending.to + pending.kind]: pending });
function forget({ to, kind }: Pending) {
  const { [to + kind]: _, ...rest } = all();
  writeLocalStorage(ATOM_MOVES, rest);
}
/// Those this run of the app is on, which the sweep leaves alone.
const active = new Set<string>();
const message = (e: unknown) => e instanceof Error ? e.message : String(e);

/// Has a machine answer before it is asked for anything.
export const awake = async (server: ServerId) => {
  if (isCloudAtom(server)) await wakeCloudThread(server);
  else if (server !== LOCAL && !serverConnected(server)) await invoke("wake_server", { server }, LOCAL);
};

/// Makes the Cloud machine a new Atom lives on, then the Atom there. Draws it
/// at once: `session` names the machine, the Atom and its chat alike, so a
/// second try at a machine that never came has another, which `renamed` hears.
export async function createCloudAtom(session: string, atom: AtomSketch, terms: CloudTerms, renamed: (session: string) => void) {
  const pending: Pending = { kind: "create", to: cloudServer(session), atom, model: terms.model };
  active.add(pending.to);
  setCloudHandoff(session, { ...NEW, stage: "starting" });
  try {
    await reserveCloudThread(session, { terms, atom });
    keep(pending);
    await startCloudThread(session, { terms, atom, prompt: machineName(atom.name) });
    await put(pending);
  } catch (e) {
    if (!cloudAtomMade(pending.to)) forget(pending);
    const again = () => {
      const next = crypto.randomUUID();
      setCloudHandoff(session, null);
      void createCloudAtom(next, atom, terms, renamed);
      renamed(next);
      releaseCloudThread(session);
    };
    setCloudHandoff(session, { ...NEW, stage: "failed", text: message(e), act: cloudAtomMade(pending.to) ? () => void settle(pending).catch(console.error) : again });
  } finally {
    active.delete(pending.to);
  }
}

/// Nothing is handed over when an Atom is made there.
const NEW = { heading: "New on Cloud" };
const machineName = (name: string) => shorten(name.replace(/\s+/g, " ").trim(), 80);

async function put({ to, atom: { name, look, harness }, model }: Extract<Pending, { kind: "create" }>) {
  await invoke("atom_create", { id: to.slice(6), name, look, harness, model: model ?? null, follows: [] }, to);
  forget({ kind: "create", to } as Pending);
  setCloudHandoff(to.slice(6), null);
}

const holds = async (server: ServerId, id: string) => {
  const { atoms } = await invoke<AtomInventory>("atom_list", undefined, server);
  return atoms.some(a => a.id === id && !a.moving);
};

/// Moves an Atom with its memory, rules, routines and conversation. The old
/// machine holds it still until the new one has it, so it is never awake twice.
export async function moveAtom(atom: Pick<Atom, "id" | "name" | "sessionId" | "folder">, place: AtomPlace, landed: Landed = async () => {}, again?: () => void) {
  const from = serverOfPath(atom.folder);
  const operation = crypto.randomUUID();
  const terms = "terms" in place ? place.terms : null;
  const to = "terms" in place ? cloudServer(operation) : place.server;
  if (from === to || Object.values(all()).some(p => p.kind === "move" && p.id === atom.id)) return;
  const pending: Pending = { kind: "move", to, from, id: atom.id, session: atom.sessionId, name: atom.name, operation, model: terms?.model };
  const machine = terms ? undefined : serverName(to);
  const stage = (stage: "saving" | "starting") => setCloudHandoff(atom.sessionId, { stage, to: machine, text: stage === "saving" ? "Moving the Atom…" : undefined });
  active.add(to);
  keep(pending);
  if (terms) hideCloudAtom(to, true);
  stage("starting");
  try {
    // Made before the Atom is held still, which would otherwise wait on it.
    if (terms) {
      await reserveCloudThread(operation, { terms });
      await startCloudThread(operation, { terms, prompt: machineName(atom.name) });
    } else await awake(to);
    await awake(from);
    stage("saving");
    const arrived = await carry(pending, landed);
    setCloudHandoff(atom.sessionId, null);
    return { server: to, ...arrived };
  } catch (e) {
    if (await undo(pending, e, again ?? (() => void moveAtom(atom, place, landed).catch(console.error)))) return;
    throw e;
  } finally {
    active.delete(to);
  }
}

/// Waits until the app lists the Atom on its new machine, so removing the old
/// one never takes it off screen in between.
export type Landed = (id: string, server: ServerId) => Promise<void>;
type Carried = Extract<Pending, { kind: "move" }>;

async function carry(pending: Carried, landed: Landed) {
  const { id, operation, from, to, model } = pending;
  const bundle = await invoke<{ left: string[]; model: string }>("atom_export", { id, operation }, from);
  // Its machine goes with it, and these would go with the machine.
  if (isCloudAtom(from) && bundle.left.length) {
    const named = bundle.left.slice(0, 3).join(", ") + (bundle.left.length > 3 ? ` and ${bundle.left.length - 3} more` : "");
    throw new Error(`Some of its files can’t move: ${named}. Push or delete them, then try again.`);
  }
  pending.sent = true;
  keep(pending);
  const arrived = await invoke<{ id: string; sessionId: string }>("atom_import",
    { bundle: model ? { ...bundle, model } : bundle, operation, session: to === cloudServer(operation) ? operation : null }, to);
  await landed(id, to);
  await finish(pending);
  return arrived;
}

async function finish(pending: Carried) {
  const { id, operation, from, to } = pending;
  await invoke("atom_finish", { id, operation }, from);
  forget(pending);
  hideCloudAtom(to, false);
  if (isCloudAtom(from)) await deleteCloudThread(from).catch(console.error);
}

/// Puts the Atom back to work where it was, unless the new machine has it,
/// which it answers true to.
async function undo(pending: Carried, reason: unknown, again: () => void) {
  const { id, operation, from, to, session } = pending;
  const machine = to.startsWith("cloud-") ? undefined : serverName(to);
  const fail = (text: string, act: () => void) => setCloudHandoff(session, { stage: "failed", to: machine, text, act });
  try {
    if (pending.sent && await holds(to, id)) {
      await finish(pending);
      setCloudHandoff(session, null);
      return true;
    }
    await invoke("atom_release", { id, operation }, from);
    forget(pending);
    if (to === cloudServer(operation)) {
      if (cloudAtomMade(to)) await deleteCloudThread(to).catch(console.error);
      releaseCloudThread(operation);
      hideCloudAtom(to, false);
    }
    fail(String(reason).includes("unknown command") ? "Update Carbon on both machines to move this Atom." : message(reason), again);
  } catch (e) {
    console.error(e);
    // One of the two can't be asked. Neither runs the Atom until it can be.
    fail("The move stopped halfway. The Atom waits until both machines are connected.", () => void settle(pending));
  }
}

async function settle(pending: Pending) {
  if (active.has(pending.to)) return;
  active.add(pending.to);
  try {
    if (pending.kind === "create") {
      const session = pending.to.slice(6);
      setCloudHandoff(session, { ...NEW, stage: "starting" });
      try {
        await awake(pending.to);
        return await put(pending);
      } catch (e) {
        setCloudHandoff(session, { ...NEW, stage: "failed", text: message(e), act: () => void settle(pending).catch(console.error) });
        throw e;
      }
    }
    await awake(pending.from);
    if (pending.sent) await awake(pending.to);
    await undo(pending, "The move stopped before it finished.", () => setCloudHandoff(pending.session, null));
  } finally {
    active.delete(pending.to);
  }
}

/// Finishes what an earlier run of the app left halfway, once both machines
/// can be reached.
export function settleAtomMoves() {
  const reach = (server: ServerId) => server === LOCAL || serverConnected(server) || cloudAtomMade(server);
  for (const pending of Object.values(all())) {
    if (active.has(pending.to)) continue;
    if (pending.kind === "move" && !reach(pending.from)) continue;
    // Nothing was sent to a machine that was never made, so there is nothing to ask it.
    if (!reach(pending.to) && !(pending.kind === "move" && !pending.sent)) continue;
    void settle(pending).catch(console.error);
  }
}

/// Lets an Atom work here again after a move this Mac knows nothing of.
export const releaseAtom = (atom: Atom) => invoke("atom_release", { id: atom.id, operation: atom.moving?.operation }, serverOfPath(atom.folder));
export const atomMoveKnown = (id: string) => Object.values(all()).some(p => p.kind === "move" && p.id === id);

/// One whose machine never came is only taken off the list.
export async function deleteCloudAtom(server: ServerId) {
  const session = server.slice(6);
  forget({ kind: "create", to: server } as Pending);
  setCloudHandoff(session, null);
  if (cloudAtomMade(server)) await deleteCloudThread(server);
  else releaseCloudThread(session);
}
