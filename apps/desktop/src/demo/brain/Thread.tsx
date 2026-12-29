import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Plus, ShieldAlert, UserRound } from "./icons";

import AssistantMessage from "@/components/chat/AssistantMessage";
import UserMessage from "@/components/chat/UserMessage";
import { BrainGlyph18 } from "@/components/icons/nucleo";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { answerTo } from "./answers";
import { ChatComposer } from "./Composer";
import { PROJECTS } from "./data";
import { Card, Cite, TextArea } from "./parts";
import { useBrain, useLater } from "./store";

type Lookup = { itemId: string; quote: string };

/// The row a Brain search leaves in a chat, opening onto what it read.
function Searched({ facts, running }: { facts: Lookup[]; running: boolean }) {
  const [open, setOpen] = useState(false);
  if (running) return <p className="shimmer-text text-chat text-foreground/80">Searching the Brain</p>;
  return <div className="grid gap-2"><button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex cursor-pointer items-center gap-2 justify-self-start rounded-sm text-chat text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"><BrainGlyph18 className="size-3.5" />Searched the Brain<span>{facts.length ? `${facts.length} ${facts.length === 1 ? "fact" : "facts"} used` : "nothing found"}</span><ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} /></button>
    {open && facts.length > 0 && <div className="grid gap-2.5 border-l border-hairline-strong pl-3.5">{facts.map(f => <div key={f.itemId}><p className="text-ui text-pretty">“{f.quote}”</p><Cite {...f} /></div>)}</div>}</div>;
}

function Proposal() {
  const { set, say, go } = useBrain();
  const [text, setText] = useState("Renewal emails go out thirty days before the plan renews.");
  const [editing, setEditing] = useState(false);
  const [state, setState] = useState<"asking" | "saved" | "no">("asking");
  if (state === "no") return <p className="text-ui text-muted-foreground">Not saved to the Brain.</p>;
  if (state === "saved") return <p className="flex items-center gap-1.5 text-ui text-muted-foreground">Sent to the Brain, with a link to this thread.<Button size="xs" variant="ghost" onClick={() => go({ at: "review" })}>Open review</Button></p>;
  return <Card className="grid gap-2.5 p-3.5 text-ui"><p className="flex items-center gap-2 text-muted-foreground"><BrainGlyph18 className="size-3.5" />Save this decision to the Brain?</p>{editing ? <TextArea autoFocus aria-label="Decision" className="min-h-14" value={text} onChange={e => setText(e.target.value)} /> : <p className="font-medium text-pretty">{text}</p>}
    <div className="flex gap-2"><Button size="sm" disabled={!text.trim()} onClick={() => { set(s => ({ reviews: [...s.reviews, { id: crypto.randomUUID(), kind: "held", area: "learnings", section: "What we have decided", text: text.trim(), from: "Thread: Renewal emails", quote: "", why: "An agent proposed it in a thread.", date: "Just now" }] })); setState("saved"); say("It waits for an owner before other agents read it."); }}>Save</Button>{!editing && <Button size="sm" variant="outline" onClick={() => setEditing(true)}>Edit</Button>}<Button size="sm" variant="ghost" onClick={() => setState("no")}>Not now</Button></div></Card>;
}

// Turns already played, so coming back to a chat doesn't replay them.
const played = new Set(["seed-price", "seed-deals"]);

function Turn({ id, question, facts, reply, brain = true, extra }: { id: string; question: string; facts: Lookup[]; reply: string; brain?: boolean; extra?: ReactNode }) {
  const later = useLater();
  const [step, setStep] = useState(played.has(id) ? 2 : 0);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { if (played.has(id)) return; later(() => setStep(1), 1000); later(() => { played.add(id); setStep(2); }, 1700); }, [id, later]);
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [step]);
  return <div className="flex flex-col gap-5"><UserMessage text={question} />{brain && <Searched running={step === 0} facts={facts} />}{!brain && step < 2 && <p className="shimmer-text text-chat text-foreground/80">Thinking</p>}{step === 2 && <><AssistantMessage text={brain ? reply : "The Brain is off for this project, so I only have the code to go on. It doesn’t say."} />{brain && extra}</>}<div ref={end} /></div>;
}

/// What was sent here, each answered from what this agent may read.
function Turns({ id, shared }: { id: string; shared?: boolean }) {
  const { sent, items, open } = useBrain();
  const has = (itemId: string) => items.some(i => i.id === itemId && !(shared && i.visibility === "me"));
  return (sent[id] ?? []).map(turn => {
    const a = answerTo(turn.text, has);
    return <Turn key={turn.id} id={turn.id} question={turn.text} brain={turn.brain} facts={a.cites.filter(c => has(c.itemId))} reply={a.text.replaceAll(/ \[\d\]/g, "")}
      extra={a.missing ? <Button size="sm" variant="outline" className="self-start" onClick={() => open(a.missing!.dialog)}><Plus />{a.missing.label}</Button>
        : a.person ? <Button size="sm" variant="outline" className="self-start" onClick={() => open({ kind: "person", id: a.person! })}><UserRound />Open in People</Button> : undefined} />;
  });
}

function Chat({ children, composer }: { children: ReactNode; composer: ReactNode }) {
  return <div className="flex min-h-0 flex-1 flex-col"><div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6">{children}</div>{composer}</div>;
}

/// An ordinary thread: the agent looks things up by itself, says what it used, and asks before saving what it learned.
export default function Thread({ id }: { id: string }) {
  const { tell, threads, brainOff } = useBrain();
  const project = threads.find(t => t.id === id)?.project ?? PROJECTS[0].path;
  return <Chat composer={<ChatComposer id={id} project={project} onSend={text => tell(id, text, !brainOff.includes(project))} />}><div className="mx-auto flex w-full max-w-3xl flex-col gap-9 py-8">
    {id === "renewal" && <Turn id="renewal" question="Write the renewal email for teams on Pro. Send it thirty days before the plan renews." facts={[{ itemId: "i-pricing", quote: "Pro is $50 a month with 50,000." }, { itemId: "i-voice", quote: "Short sentences. One word for one thing." }]}
      reply={"Here’s a draft. The price comes from the pricing page and the tone from your writing guide.\n\n> Your Carbon plan renews in thirty days. Nothing changes: Pro stays at $50 a month, with 50,000 machine minutes. Your agents keep running as they do now.\n\nI scheduled it for thirty days before each plan renews."}
      extra={<><Proposal /><p className="flex items-center gap-2 text-ui text-muted-foreground"><ShieldAlert aria-hidden className="size-3.5 shrink-0" />The email provider’s key came up too. Secrets are never saved to the Brain.</p></>} />}
    <Turns id={id} /></div></Chat>;
}

const EARLIER: Record<string, { question: string; facts: Lookup[]; reply: string }> = {
  "a-sage": { question: "What did you file today?", facts: [{ itemId: "i-onboard", quote: "Attach a project first, then pick an agent, then send a prompt in its own worktree." }], reply: "Twelve items from Notion. Ten went to an area, mostly Playbooks. Two are in Not organized, because I wasn’t sure where they belong." },
  "a-dana": { question: "Mill Road Labs wants September refunded. What did you tell them?", facts: [{ itemId: "i-refund", quote: "Refund the current month without asking. Anything older needs Elise’s approval." }], reply: "Nothing final yet. September is older than the current month, so it needs Elise’s approval. I asked Elise, and told the team they’ll hear back today." },
  "a-wren": { question: "Keep the December newsletter short, please.", facts: [{ itemId: "i-voice", quote: "Short sentences. One word for one thing." }], reply: "Done. It’s three short stories now, each from one team. I kept to the writing guide, so it only covers what shipped." },
};

/// An Atom's own chat, opened from Home. It reads the Brain the way a thread does, shared items only.
export function AtomChat({ id }: { id: string }) {
  const { atoms, fresh, tell } = useBrain();
  const atom = atoms.find(a => a.id === id);
  if (!atom) return null;
  const before = fresh ? undefined : EARLIER[id];
  return <Chat composer={<ChatComposer id={id} atom={atom.name} onSend={text => tell(id, text, true)} />}>
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-9 py-8">{before && <Turn id={id} {...before} />}<Turns id={id} shared /></div></Chat>;
}
