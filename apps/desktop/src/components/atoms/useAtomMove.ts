import { useEffect, useEffectEvent } from "react";
import { describeMachine } from "@/components/projects/Machine";
import type { MachineChoice, MachineMenu } from "@/components/composer/ConversationMachine";
import { atomMoveKnown, moveAtom, releaseAtom, settleAtomMoves, type AtomPlace } from "@/lib/atomMoves";
import { cloudHandoff, handingOff, handoffRuns, setCloudHandoff, useCloudHandoffs } from "@/lib/cloudHandoff";
import { atomTerms } from "@/lib/cloudThreads";
import { canStartOn } from "@/lib/wake";
import { useServers } from "@/lib/servers";
import { LOCAL, qualify, type ServerId } from "@/lib/transport";
import { hasHostedDelivery, loadOverview, localOnlyBuild, useCloudAccount } from "@/lib/workspaceCloud";
import type { Atom } from "./types";
import { atomServer } from "./atomServers";

/// The machines an Atom may live on: this one, those connected or that can be
/// woken, and Cloud where the plan has it.
export function useAtomMachines() {
  const servers = useServers();
  const { w, overview } = useCloudAccount(true);
  const machines = [LOCAL, ...servers.filter(s => !s.id.startsWith("cloud-") && (s.status === "connected" || canStartOn(s))).map(s => s.id)]
    .map(id => ({ id, ...describeMachine(qualify("/", id), servers) }));
  return { machines, cloud: !localOnlyBuild && !!w?.plan && w.owner && hasHostedDelivery(overview), workspace: w?.id };
}

/// Read when the reader picks Cloud, so a machine never starts on a login or a
/// rate that has changed since the menu was drawn.
export async function cloudPlace(workspace: string | undefined, harness: string) {
  const overview = await loadOverview();
  const terms = atomTerms(overview, overview.workspaces.find(w => w.id === workspace), harness);
  if (typeof terms === "string") throw new Error(terms);
  return { terms };
}

/// Moving an Atom from its own chat, over the same menu a thread moves with.
export function useAtomMove({ atoms, landed, onMoved, settings }: {
  atoms: readonly Atom[] | undefined;
  /// Waits until the list shows the Atom on its new machine.
  landed: (id: string, server: ServerId) => Promise<void>;
  onMoved: (atom: Atom, sessionId: string) => void;
  settings: () => void;
}) {
  const { machines, cloud, workspace } = useAtomMachines();
  useCloudHandoffs();
  const servers = useServers();
  const reachable = servers.filter(s => s.status === "connected").map(s => s.id).join("\n");
  const ready = !!atoms;
  useEffect(() => { if (ready) settleAtomMoves(); }, [ready, reachable]);
  // Held for a move this Mac knows nothing of, begun on another or lost with its storage.
  const stuck = atoms?.filter(a => a.moving && !atomMoveKnown(a.id)).map(a => a.id).join("\n");
  const offer = useEffectEvent((ids: string) => {
    for (const atom of atoms?.filter(a => ids.split("\n").includes(a.id)) ?? []) {
      if (handingOff(atom.sessionId)) continue;
      setCloudHandoff(atom.sessionId, {
        stage: "failed", text: "This Atom is moving to another machine. If that stopped, keep it here.", action: "Keep it here",
        act: () => void releaseAtom(atom).then(() => setCloudHandoff(atom.sessionId, null), e =>
          setCloudHandoff(atom.sessionId, { stage: "failed", text: String(e), act: () => setCloudHandoff(atom.sessionId, null) })),
      });
    }
  });
  useEffect(() => { if (stuck) offer(stuck); }, [stuck]);

  const go = async (atom: Atom, to: () => Promise<AtomPlace>) => {
    try {
      const place = await to();
      const moved = await moveAtom(atom, place, landed, () => { setCloudHandoff(atom.sessionId, null); void go(atom, to); });
      if (moved) onMoved(atom, moved.sessionId);
    } catch (e) {
      // A move that began already says why it stopped.
      if (!cloudHandoff(atom.sessionId)) setCloudHandoff(atom.sessionId,
        { stage: "failed", text: e instanceof Error ? e.message : String(e), act: () => { setCloudHandoff(atom.sessionId, null); void go(atom, to); } });
    }
  };

  return (atom: Atom, busy: boolean): MachineMenu => {
    const at = atomServer(atom);
    const handoff = cloudHandoff(atom.sessionId);
    const runs = handoffRuns(handoff);
    const choices: MachineChoice[] = machines.filter(m => m.id !== at).map(m => ({
      name: m.name, local: m.id === LOCAL, detail: m.wake ? "Wake and move" : m.note ?? undefined, disabled: !!m.disabled && !m.wake,
      select: () => void go(atom, async () => ({ server: m.id })),
    }));
    if (cloud && !at.startsWith("cloud-")) choices.push({ name: "Cloud", detail: "Sleeps when idle, wakes for messages and routines",
      select: () => void go(atom, () => cloudPlace(workspace, atom.harness)) });
    return { choices, settings, empty: "Connect another machine to move this Atom.",
      progress: runs ? `Moving to ${handoff?.to ?? "Cloud"}` : undefined, toCloud: runs && !handoff?.to,
      blocked: atom.moving ? "This Atom is moving to another machine." : busy ? "Wait for this turn to finish before moving." : undefined };
  };
}
