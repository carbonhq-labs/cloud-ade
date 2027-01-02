import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useTranslate } from "@/lib/i18n";
import type { LivePage } from "@/lib/livePage";
import { colorOf, nameOf, type Present } from "@/lib/liveSpaces";
import { initial } from "@/lib/shorten";
import "./live-people.css";

const SHOWN = 6;
const nothing = () => () => {};

/// Draws the component again with each change of the open page.
export const useLive = (live: LivePage | undefined) => useSyncExternalStore(live?.subscribe ?? nothing, () => live?.version ?? 0);

export type Person = { key: string; name: string; color: string; seats: Present[]; you?: boolean };
/// One entry per person, however many windows they have open. An agent is one of its own. Whoever reads this
/// comes first.
export function peopleOf({ you, people: present }: Pick<LivePage, "you" | "people">): Person[] {
  const found = new Map<string, Person>();
  for (const seat of present) {
    const key = `${seat.user}:${seat.agent ?? ""}`;
    const person = found.get(key);
    if (person) person.seats.push(seat);
    else found.set(key, { key, name: nameOf(seat), color: colorOf(seat.user), seats: [seat] });
  }
  const self = you && `${you.user}:`;
  const others = [...found.values()].filter(({ key }) => key !== self).sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  return you ? [{ key: self!, name: you.name, color: colorOf(you.user), seats: [], you: true }, ...others] : others;
}

/// Who has the item open. A click follows what that person looks at.
export function PeopleHere({ people, following, onFollow }: { people: Person[]; following: string | null; onFollow: (key: string | null) => void }) {
  const tr = useTranslate();
  if (!people.length) return null;
  const shown = people.slice(0, people.length > SHOWN ? SHOWN - 1 : SHOWN);
  const rest = people.slice(shown.length);
  const act = ({ key }: Person) => onFollow(following === key ? null : key);
  const label = ({ key, name }: Person) => (following === key ? tr("Stop following {{0}}", name) : tr("Follow {{0}}", name));
  return <div className="spaces-live-people" role="group" aria-label={tr("People here")}>
    {shown.map((person) => <Tooltip key={person.key}>
      <TooltipTrigger asChild>{person.you ? <span role="img" className="spaces-live-person" style={{ "--person": person.color } as React.CSSProperties} aria-label={tr("You")}>{initial(person.name)}</span> : <button type="button" className="spaces-live-person" style={{ "--person": person.color } as React.CSSProperties} aria-label={label(person)} aria-pressed={following === person.key} onClick={() => act(person)}>{initial(person.name)}</button>}</TooltipTrigger>
      <TooltipContent>{person.you ? tr("You") : label(person)}</TooltipContent>
    </Tooltip>)}
    {rest.length > 0 && <DropdownMenu><DropdownMenuTrigger asChild><button type="button" className="spaces-live-person" data-more="true" aria-label={tr("{{0}} more people here", rest.length)}>+{rest.length}</button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">{rest.map((person) => <DropdownMenuItem key={person.key} onSelect={() => act(person)}><span className="size-2 rounded-full" style={{ background: person.color }} />{label(person)}</DropdownMenuItem>)}</DropdownMenuContent>
    </DropdownMenu>}
  </div>;
}

/// Says who is being followed, over the edge of what follows them.
export function FollowFrame({ person, onStop }: { person: Person; onStop: () => void }) {
  const tr = useTranslate();
  return <div className="spaces-live-follow" style={{ "--person": person.color } as React.CSSProperties}>
    <p role="status">{tr("Following {{0}}", person.name)}<Button type="button" size="icon-xs" variant="ghost" aria-label={tr("Stop following {{0}}", person.name)} onClick={onStop}><X /></Button></p>
  </div>;
}

/// The block at the top of the view and how far into it. Both sides wrap text differently, so a share of the
/// whole height is only what is left where there are no blocks to go by.
type View = { block?: number; part?: number; ratio: number };
const blocksOf = (scroller: HTMLElement) => scroller.querySelector(".spaces-rich-content")?.children;
function viewOf(scroller: HTMLElement): View {
  const ratio = scroller.scrollTop / Math.max(1, scroller.scrollHeight - scroller.clientHeight);
  const top = scroller.getBoundingClientRect().top;
  const blocks = blocksOf(scroller);
  if (!blocks?.length || blocks[0].getBoundingClientRect().top >= top) return { ratio };
  let low = 0;
  let high = blocks.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (blocks[middle].getBoundingClientRect().top <= top) low = middle;
    else high = middle - 1;
  }
  const box = blocks[low].getBoundingClientRect();
  return { ratio, block: low, part: Math.round(((top - box.top) / Math.max(1, box.height)) * 1000) / 1000 };
}
function goTo(scroller: HTMLElement, { block, part = 0, ratio }: View) {
  const box = block === undefined ? undefined : blocksOf(scroller)?.[block]?.getBoundingClientRect();
  const to = box ? scroller.scrollTop + box.top - scroller.getBoundingClientRect().top + part * box.height : ratio * (scroller.scrollHeight - scroller.clientHeight);
  // Two people following each other would otherwise push one another by roundings.
  if (Math.abs(to - scroller.scrollTop) > 2) scroller.scrollTop = to;
}

/// A connection that comes straight back is nothing to act on.
export const PATIENCE_MS = 4000;

/// Who this window follows, until that person has been gone for a while. They come back as somebody new.
export function useFollowed(people: Person[], online: boolean) {
  const [followed, follow] = useState<string | null>(null);
  const leader = people.find(({ key }) => key === followed);
  const gone = online && !!followed && !leader;
  useEffect(() => {
    if (!gone) return;
    const timer = setTimeout(() => follow(null), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [gone]);
  return { followed, leader, follow };
}

/// Whose view to take: the followed window's, or that of whoever it follows in turn. Nobody where that comes back
/// around, since two windows that each go where the other was would swap places for ever.
export function leadOf({ seat: own, people }: { seat: string; people: Present[] }, seat: Present | undefined) {
  const met = new Set<unknown>([own]);
  for (let at = seat; at; ) {
    met.add(at.seat);
    const next: unknown = at.state?.follow;
    if (met.has(next)) return undefined;
    const leader = people.find((one) => one.seat === next);
    if (!leader) return at;
    at = leader;
  }
  return undefined;
}
/// Tells others who this window follows, and answers whose view that leads to.
export function useLead(live: LivePage | undefined, leader: Person | undefined) {
  const seat = leader?.seats.at(-1);
  const follow = seat?.seat ?? null;
  useEffect(() => { live?.show({ follow }); }, [live, follow]);
  return live && leadOf(live, seat);
}

/// Shows others what this window looks at, and keeps it on what the followed person looks at.
export function useFollowing(live: LivePage | undefined, scroll: RefObject<HTMLElement | null>, source: RefObject<HTMLElement | null>, mode: string, { followed: key, leader: person, follow }: ReturnType<typeof useFollowed>) {
  const online = !!live?.online;
  useEffect(() => {
    const scroller = mode === "source" ? source.current : scroll.current;
    if (!live || !online || !scroller) return;
    let frame = 0;
    const tell = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => live.show({ view: viewOf(scroller) })); };
    tell();
    scroller.addEventListener("scroll", tell, { passive: true });
    return () => { cancelAnimationFrame(frame); scroller.removeEventListener("scroll", tell); };
  }, [live, online, scroll, source, mode]);

  const latest = useLead(live, person);
  const state = JSON.stringify(latest?.state ?? null);
  useEffect(() => {
    const scroller = mode === "source" ? source.current : scroll.current;
    if (!latest || !scroller) return;
    const view = latest.state?.view as View | undefined;
    if (view && typeof view.ratio === "number") return goTo(scroller, view);
    // An agent looks at nothing, so it is followed by where it writes.
    const caret = scroller.querySelector(`.spaces-live-caret[data-seat="${CSS.escape(latest.seat)}"]`);
    caret?.scrollIntoView({ block: "center" });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latest?.seat, state, mode, scroll, source]);

  useEffect(() => {
    const scroller = scroll.current;
    if (!key || !scroller) return;
    const end = () => follow(null);
    const kinds = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
    for (const kind of kinds) scroller.addEventListener(kind, end, { passive: true });
    return () => { for (const kind of kinds) scroller.removeEventListener(kind, end); };
  }, [key, scroll, follow]);
}

/// Others' carets over the source field, drawn in a copy of its text that wraps the same way.
export function SourceCarets({ live, field }: { live: LivePage; field: RefObject<HTMLTextAreaElement | null> }) {
  useLive(live);
  const copy = useRef<HTMLDivElement>(null);
  const carets = live.carets();
  const drawn = carets.length > 0;
  useEffect(() => {
    const from = field.current;
    const to = copy.current;
    if (!from || !to) return;
    const fit = () => {
      to.style.width = `${from.clientWidth}px`;
      to.style.height = `${from.clientHeight}px`;
      to.scrollTop = from.scrollTop;
    };
    fit();
    const sized = new ResizeObserver(fit);
    sized.observe(from);
    from.addEventListener("scroll", fit, { passive: true });
    return () => { sized.disconnect(); from.removeEventListener("scroll", fit); };
  }, [drawn, field]);
  if (!drawn) return null;
  const text = live.source;
  const cuts = [...new Set([0, text.length, ...carets.flatMap(({ from, to }) => [Math.min(from, text.length), Math.min(to, text.length)])])].sort((a, b) => a - b);
  const heads = (at: number) => carets.filter(({ head }) => Math.min(head, text.length) === at).map(({ person }) =>
    <span key={person.seat} className="spaces-live-caret" data-seat={person.seat} style={{ "--person": colorOf(person.user) } as React.CSSProperties}><span>{nameOf(person)}</span></span>);
  return <div ref={copy} className="spaces-source spaces-live-source" aria-hidden="true">
    {cuts.map((at, index) => {
      const end = cuts[index + 1];
      const over = end !== undefined && carets.find(({ from, to }) => from <= at && to >= end && to > from);
      return <span key={at}>{heads(at)}{end !== undefined && (over ? <span className="spaces-live-selection" style={{ "--person": colorOf(over.person.user) } as React.CSSProperties}>{text.slice(at, end)}</span> : text.slice(at, end))}</span>;
    })}
    {"\n"}
  </div>;
}
