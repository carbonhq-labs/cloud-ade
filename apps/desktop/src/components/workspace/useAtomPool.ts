import { useEffect, useState } from "react";
import { invoke } from "@/lib/transport";
import { atomServer } from "../atoms/atomServers";
import type { Atom, AtomRules } from "../atoms/types";
import type { Harness } from "@/types/events";

type Route = { machine: string; harness: Harness; paid: boolean; account: string; plan: string };
export type Pending = { id: string; title: string; project: string; machine: string | null; reason: string; submitted: boolean; failed: boolean; approval: boolean; route?: Route };
type Requester = { name: string; handle: string | null; scope: string | null };
type Queue = { requesters?: Record<string, Requester>; pending: Pending[]; routes: Record<string, Route>; machines: { id: string; name: string }[] };
const empty: Queue = { pending: [], routes: {}, machines: [] };

export function useAtomPool(atom?: Atom) {
  const owner = atom?.sessionId;
  const server = atom && atomServer(atom);
  const [snapshot, setSnapshot] = useState<{ owner: string; queue: Queue }>();
  const [drafts, setDrafts] = useState<Record<string, { saved: AtomRules; value: AtomRules }>>({});
  const editRules = (saved: AtomRules, value?: AtomRules) => {
    if (!owner) return;
    setDrafts(previous => {
      const next = { ...previous };
      if (value) next[owner] = { saved, value };
      else delete next[owner];
      return next;
    });
  };
  const [version, refresh] = useState(0);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState({ owner, group: "All", machine: "", harness: "", tab: "Threads" });
  useEffect(() => {
    if (!owner || !server) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read(id: string) {
      try {
        const queue = await invoke<Queue>("atom_queue", { owner: id }, server);
        if (!live) return;
        setSnapshot(previous => previous?.owner === id && JSON.stringify(previous.queue) === JSON.stringify(queue)
          ? previous : { owner: id, queue });
        setError("");
      } catch (e) {
        if (live) setError(String(e));
      }
      if (live) timer = setTimeout(() => void read(id), 5000);
    }
    void read(owner);
    return () => { live = false; clearTimeout(timer); };
  }, [owner, server, version]);
  const decide = async (job: Pending, action: "approve" | "wait" | "cancel" | "reroute", machine?: string) => {
    try {
      await invoke("atom_decide", { owner, id: job.id, action, route: job.route, machine }, server);
      refresh(n => n + 1);
    } catch (e) { setError(String(e)); }
  };
  const selection = filter.owner === owner ? filter : { owner, group: "All", machine: "", harness: "", tab: "Threads" };
  return {
    ...((owner && snapshot?.owner === owner && snapshot.queue) || empty),
    error, decide, server, editRules, draft: owner ? drafts[owner] : undefined, ...selection,
    show: (group = "All", machine = "", harness = "", tab = "Threads") => setFilter({ owner, group, machine, harness, tab }),
  };
}
