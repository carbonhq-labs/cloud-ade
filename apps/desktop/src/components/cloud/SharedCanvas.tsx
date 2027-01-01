import { useEffect, useMemo, useRef, useState } from "react";

import { CanvasFrame } from "@/components/canvases/CanvasEditor";
import { FollowFrame, peopleOf, PeopleHere } from "@/components/spaces/LivePeople";
import { useWorkspaceState } from "@/hooks/useWorkspaceItems";
import { colorOf, nameOf } from "@/lib/liveSpaces";
import { away, sharedCanvas } from "@/lib/sharedCanvas";
import { LOCAL, type ServerId } from "@/lib/transport";

/// A connection that comes straight back is nothing to read about.
const PATIENCE_MS = 4000;

/** A workspace's canvas, in the editor, with whoever else has it open. The caller keys it on the canvas. */
export function SharedCanvas({ server, id }: { server: ServerId; id: string }) {
  const [room, setRoom] = useState(away);
  const canvas = useRef<ReturnType<typeof sharedCanvas> | null>(null);
  // Made by whoever asks first, since the frame opens before this component's own effects run.
  const board = () => (canvas.current ??= sharedCanvas(server, id, setRoom));
  useEffect(() => () => { canvas.current?.close(); canvas.current = null; }, []);

  const [followed, setFollowed] = useState<string | null>(null);
  const people = peopleOf(room);
  const leader = people.find(({ key }) => key === followed);
  const here = useMemo(() => room.people.map((person) => ({
    seat: person.seat, name: nameOf(person), color: colorOf(person.user), agent: !!person.agent, own: !!person.agent && person.user === room.you?.user, state: person.state,
  })), [room]);

  const [late, setLate] = useState(false);
  useEffect(() => {
    if (room.online) return setLate(false);
    const timer = setTimeout(() => setLate(true), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [room.online]);
  const error = room.online || late ? room.error ?? "" : "";

  if (useWorkspaceState(server, true)?.refused) return <p role="alert" className="grid flex-1 place-items-center text-sm text-muted-foreground">{room.error}</p>;
  return <CanvasFrame name={`shared:${id}`} server={LOCAL} open={() => board().open()} notice={error} offline={late && !error}
    people={{ here, follow: leader?.seats.at(-1)?.seat ?? null, onLeave: () => setFollowed(null), onShow: (state) => board().show(state) }}
    controls={<PeopleHere people={people} following={leader?.key ?? null} onFollow={setFollowed} />}
    over={leader && <FollowFrame person={leader} onStop={() => setFollowed(null)} />} />;
}
