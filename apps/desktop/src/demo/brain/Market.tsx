import { useState, type ReactNode } from "react";
import { ArrowRight, Check, History, Lightbulb, Plus, Search, ShoppingBag, WandSparkles, X } from "./icons";

import AtomAvatar, { StillAtomAvatar } from "@/components/atoms/AtomAvatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import Spinner from "@/components/ui/spinner";
import { count } from "./data";
import { Card, Chip, Empty, Page, Rows, SectionTitle, ServiceIcon, Tabs, TextArea } from "./parts";
import { useBrain, useLater } from "./store";
import { CATEGORIES, CHATS, TEAMS, TEMPLATES, type Category, type Team, type Template } from "./templates";

type Open = { kind: "template"; template: Template; proposal?: boolean } | { kind: "team"; team: Team } | { kind: "describe" } | { kind: "history" };

function Block({ title, children }: { title: string; children: ReactNode }) {
  return <section className="grid gap-1.5"><h3 className="text-ui text-muted-foreground">{title}</h3>{children}</section>;
}

function useAdd() {
  const { atoms, set, say, record, go } = useBrain();
  return (templates: Template[]) => {
    const owner = "p-founder";
    set({ atoms: [...atoms, ...templates.filter(t => !atoms.some(a => a.id === t.id)).map(t => ({ id: t.id, name: t.name, role: t.summary, look: t.look, owner, isNew: true }))] });
    record(`added ${templates.map(t => t.name).join(", ")}`);
    say(templates.length === 1 ? `${templates[0].name} is ready.` : `${count(templates.length, "Atom")} are ready and know each other.`);
    if (templates.length > 1) go({ at: "org" });
  };
}

function TemplateSheet({ template, proposal, onClose }: { template: Template; proposal?: boolean; onClose: () => void }) {
  const { atoms, sources } = useBrain();
  const add = useAdd();
  const later = useLater();
  const [signedIn, setSignedIn] = useState<string[]>([]);
  const [signing, setSigning] = useState<string | null>(null);
  const has = (id: string) => signedIn.includes(id) || sources.some(s => s.service === id);
  const missing = template.apps.filter(a => a.needed && !has(a.id));
  const added = atoms.some(a => a.id === template.id);
  return <SheetContent><div className="flex items-center gap-3 px-5 pt-5 pr-14 pb-4"><AtomAvatar look={template.look} presence="idle" size={48} /><div className="min-w-0"><SheetTitle className="text-base">{template.name}</SheetTitle><SheetDescription>{template.summary}</SheetDescription></div></div>
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 pb-6 text-ui">
      {proposal && <p className="rounded-lg bg-muted/60 px-3 py-2.5">This is a proposal. Nothing runs until you approve it.</p>}
      {template.from && <Block title="Found in these chats"><Rows>{template.from.map(chat => <p key={chat} className="px-3.5 py-2">{chat}</p>)}</Rows></Block>}
      <Block title="Instructions"><p className="leading-relaxed text-pretty">{template.instructions}</p></Block>
      <Block title="Runs by itself">{template.routines.map(r => <p key={r}>{r}</p>)}</Block>
      <Block title="It may"><ul className="grid gap-1">{template.may.map(m => <li key={m} className="flex gap-2"><Check aria-hidden className="mt-0.5 size-3.5 text-muted-foreground" />{m}</li>)}</ul></Block>
      <Block title="It asks you before"><p>{template.asks.join(", ")}</p></Block>
      {template.apps.length > 0 && <Block title="Apps"><Rows>{template.apps.map(app => <div key={app.id} className="flex items-center gap-3 px-3.5 py-2.5"><ServiceIcon id={app.id} /><span className="min-w-0 flex-1">{app.label}<span className="ml-2 text-muted-foreground">{app.needed ? "Needed" : "Optional"}</span></span>{has(app.id) ? <Chip tone="on">Connected</Chip> : <Button size="sm" variant="outline" disabled={!!signing} onClick={() => { setSigning(app.id); later(() => { setSignedIn(list => [...list, app.id]); setSigning(null); }, 1200); }}>{signing === app.id && <Spinner className="size-3.5" />}{signing === app.id ? "In your browser…" : "Sign in"}</Button>}</div>)}</Rows></Block>}
    </div>
    <div className="flex items-center justify-end gap-3 border-t border-border px-5 py-3">{missing.length > 0 && <p className="mr-auto text-ui text-muted-foreground">Sign in to {missing.map(a => a.label).join(" and ")} first.</p>}<Button disabled={added || missing.length > 0} onClick={() => { add([template]); onClose(); }}>{added ? "Added" : proposal ? "Approve and add" : `Add ${template.name}`}</Button></div></SheetContent>;
}

function TeamDialog({ team, onClose }: { team: Team; onClose: () => void }) {
  const { atoms } = useBrain();
  const add = useAdd();
  const [out, setOut] = useState<string[]>([]);
  const members = team.members.map(id => TEMPLATES.find(t => t.id === id)!);
  const here = (id: string) => atoms.some(a => a.id === id);
  const chosen = members.filter(m => !out.includes(m.id) && !here(m.id));
  return <DialogContent className="max-w-md"><DialogHeader><DialogTitle>{team.name}</DialogTitle><DialogDescription>{team.handoff}</DialogDescription></DialogHeader>
    <Rows>{members.map(m => <label key={m.id} className="flex cursor-pointer items-center gap-3 px-3.5 py-2.5 text-ui hover:bg-accent/60"><input type="checkbox" className="size-3.5 accent-foreground" disabled={here(m.id)} checked={here(m.id) || !out.includes(m.id)} onChange={() => setOut(list => list.includes(m.id) ? list.filter(x => x !== m.id) : [...list, m.id])} /><StillAtomAvatar look={m.look} size={28} /><span className="min-w-0 flex-1"><span className="block font-medium">{m.name}</span><span className="block text-pretty text-muted-foreground">{m.summary}</span></span>{here(m.id) && <Chip>Added</Chip>}</label>)}</Rows>
    <p className="text-ui text-muted-foreground">Each asks for its own apps the first time it needs them. They show on the org chart.</p><div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={!chosen.length} onClick={() => { add(chosen); onClose(); }}>Add {count(chosen.length, "Atom")}</Button></div></DialogContent>;
}

function Describe({ onClose, onProposed }: { onClose: () => void; onProposed: (template: Template) => void }) {
  const later = useLater();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const day = text.match(/\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/i)?.[0];
  const propose = () => { setBusy(true); later(() => onProposed({ id: `t-${crypto.randomUUID()}`, name: "Harbor", look: "compass-yellow", category: "Operations", summary: text.trim().split(/[.\n]/)[0].slice(0, 90), instructions: `${text.trim()} Check the Brain first, and say when something is missing.`, routines: [`${day ? `${day[0].toUpperCase()}${day.slice(1).toLowerCase()}s` : "Weekdays"} at 9:00: do a first pass`], may: ["Read the Brain"], asks: ["Sending anything outside", "Changing shared facts"], apps: [{ id: "slack", label: "Slack", needed: false }] }), 1500); };
  return <DialogContent className="max-w-md" dismissible={!busy}><DialogHeader><DialogTitle>Describe the work</DialogTitle><DialogDescription>Carbon proposes a role, apps, a schedule and permissions.</DialogDescription></DialogHeader><TextArea autoFocus aria-label="The work" className="min-h-28" disabled={busy} value={text} onChange={e => setText(e.target.value)} placeholder="Every Friday, tell me which pull requests waited longer than a day." />
    <div className="flex justify-end gap-2"><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button disabled={!text.trim() || busy} onClick={propose}>{busy && <Spinner className="size-4" />}{busy ? "Working it out…" : "Propose an Atom"}</Button></div></DialogContent>;
}

function FromHistory({ onClose, onProposed }: { onClose: () => void; onProposed: (template: Template) => void }) {
  const later = useLater();
  const [step, setStep] = useState<"ask" | "pick" | "reading" | "found">("ask");
  const [chosen, setChosen] = useState<string[]>([]);
  const read = CHATS.filter(c => chosen.includes(c.id));
  const board = read.filter(c => c.id === "c1" || c.id === "c2"), rewrite = read.filter(c => c.id === "c3");
  const base = { may: ["Read the Brain"], asks: ["Sending anything outside"], apps: [], category: "Operations" as const };
  const found: Template[] = [
    ...(board.length ? [{ ...base, id: "t-tally", name: "Tally", look: "delta-green", summary: "Collects the weekly numbers in the table your board likes.", instructions: "Each Monday, collect signups, churn and new teams. Put them in the usual table, with one line on what changed.", routines: ["Mondays at 8:00: build the table"], from: board.map(c => `${c.title}, ${c.times} ${c.times === 1 ? "time" : "times"} in ${c.from}`) }] : []),
    ...(rewrite.length ? [{ ...base, id: "t-plain", name: "Plain", look: "zigzag-blue", summary: "Rewrites text for designers, in your voice.", instructions: "Rewrite what you are given for a designer with no time. Follow our writing guide.", routines: ["Only when you ask"], from: rewrite.map(c => `${c.title}, ${c.times} times in ${c.from}`) }] : []),
  ];
  return <DialogContent className="max-w-md" dismissible={step !== "reading"}><DialogHeader><DialogTitle>{step === "found" ? count(found.length, "suggestion") : step === "pick" ? "Which chats may it read?" : "Atoms from past chats"}</DialogTitle><DialogDescription>{step === "found" ? "Each one shows the chats behind it." : step === "pick" ? "Only titles are listed here. Nothing has been read." : "Carbon looks for work you keep repeating. Nothing is read until you agree and pick the chats."}</DialogDescription></DialogHeader>
    {step === "pick" && <Rows>{CHATS.map(c => <label key={c.id} className="flex cursor-pointer items-center gap-3 px-3.5 py-2.5 text-ui hover:bg-accent/60"><input type="checkbox" className="size-3.5 accent-foreground" checked={chosen.includes(c.id)} onChange={() => setChosen(list => list.includes(c.id) ? list.filter(x => x !== c.id) : [...list, c.id])} /><span className="min-w-0 flex-1 truncate">{c.title}</span><span className="text-muted-foreground">{c.from}</span></label>)}</Rows>}
    {step === "reading" && <p role="status" className="flex items-center gap-2 text-ui"><Spinner className="size-4" />Reading {count(chosen.length, "chat")}</p>}
    {step === "found" && (found.length ? <Rows>{found.map(t => <button key={t.id} type="button" onClick={() => onProposed(t)} className="flex w-full cursor-pointer items-center gap-3 px-3.5 py-3 text-left text-ui hover:bg-accent/60"><StillAtomAvatar look={t.look} size={32} /><span className="min-w-0 flex-1"><span className="block font-medium">{t.name}</span><span className="block text-pretty text-muted-foreground">{t.summary}</span><span className="block text-xs text-muted-foreground">From {count(t.from!.length, "chat")}</span></span><ArrowRight className="size-4 text-muted-foreground" /></button>)}</Rows> : <p className="text-ui">Nothing in those chats comes back often enough. Pick others, or describe the work yourself.</p>)}
    <div className="flex justify-end gap-2">{step === "ask" && <><Button variant="ghost" onClick={onClose}>Not now</Button><Button onClick={() => setStep("pick")}>Choose chats</Button></>}{step === "pick" && <><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={!chosen.length} onClick={() => { setStep("reading"); later(() => setStep("found"), 1500); }}>Read {count(chosen.length, "chat")}</Button></>}{step === "found" && <Button variant="ghost" onClick={() => setStep("pick")}>Pick other chats</Button>}</div></DialogContent>;
}

export default function Market() {
  const { atoms, open: openDialog } = useBrain();
  const [open, setOpen] = useState<Open | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<Category | "All">("All");
  const [dismissed, setDismissed] = useState(false);
  const wanted = query.trim().toLowerCase();
  const shown = TEMPLATES.filter(t => (category === "All" || t.category === category) && `${t.name} ${t.summary} ${t.category}`.toLowerCase().includes(wanted));
  const teams = TEAMS.filter(t => category === "All" && `${t.name} ${t.summary}`.toLowerCase().includes(wanted));
  const close = () => setOpen(null);
  const ledger = TEMPLATES.find(t => t.id === "t-ledger")!;
  return <Page wide icon={<ShoppingBag />} title="Marketplace" description="Atoms that are ready to work. You see what each one does and may do before you add it." actions={<><Button variant="outline" onClick={() => setOpen({ kind: "history" })}><History />From past chats</Button><Button onClick={() => setOpen({ kind: "describe" })}><WandSparkles />Describe one</Button></>}>
    <div className="flex flex-wrap items-center gap-3"><div className="relative w-64"><Search aria-hidden className="absolute top-2 left-2.5 size-4 text-muted-foreground" /><Input aria-label="Search Atoms" placeholder="Search" className="pl-8" value={query} onChange={e => setQuery(e.target.value)} /></div><Tabs label="Category" value={category} onPick={setCategory} options={(["All", ...CATEGORIES] as const).map(value => ({ value, label: value }))} /></div>
    {!dismissed && !wanted && category === "All" && !atoms.some(a => a.id === ledger.id) && <Card className="flex flex-wrap items-center gap-4 p-4 text-ui"><StillAtomAvatar look={ledger.look} size={44} /><div className="min-w-0 flex-1 basis-72"><p className="flex items-center gap-1.5 text-muted-foreground"><Lightbulb aria-hidden className="size-3.5" />Suggested for you</p><p className="mt-0.5 font-medium">{ledger.name} could chase the payment Mill Road Labs missed twice.</p><button type="button" className="cursor-pointer rounded-sm text-muted-foreground underline underline-offset-3 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50" onClick={() => openDialog({ kind: "item", id: "i-refund" })}>Because of your refund rules</button></div><Button variant="outline" onClick={() => setOpen({ kind: "template", template: ledger })}>See {ledger.name}</Button><Button size="icon-sm" variant="ghost" aria-label="Don’t suggest this again" onClick={() => setDismissed(true)}><X /></Button></Card>}
    {teams.length > 0 && <section className="flex flex-col gap-2"><SectionTitle>Teams</SectionTitle><div className="grid gap-3 @3xl:grid-cols-2">{teams.map(team => <button key={team.id} type="button" onClick={() => setOpen({ kind: "team", team })} className="flex cursor-pointer items-center gap-4 rounded-xl bg-card p-4 text-left text-ui shadow-[0_0_0_1px_var(--hairline-strong)] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"><span className="flex shrink-0 -space-x-2">{team.members.map(id => <StillAtomAvatar key={id} look={TEMPLATES.find(t => t.id === id)!.look} size={34} />)}</span><span className="min-w-0 flex-1"><span className="block font-medium">{team.name}</span><span className="block text-pretty text-muted-foreground">{team.summary}</span></span></button>)}</div></section>}
    <section className="flex flex-col gap-2"><SectionTitle>Atoms</SectionTitle>{shown.length === 0 ? <Empty icon={ShoppingBag} title="No Atom matches" action={<Button variant="outline" onClick={() => setOpen({ kind: "describe" })}><Plus />Describe the work instead</Button>}>Try another word or category.</Empty>
      : <div className="grid gap-3 @2xl:grid-cols-2 @5xl:grid-cols-3">{shown.map(t => <button key={t.id} type="button" onClick={() => setOpen({ kind: "template", template: t })} className="flex cursor-pointer flex-col gap-3 rounded-xl bg-card p-4 text-left text-ui shadow-[0_0_0_1px_var(--hairline-strong)] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"><span className="flex w-full items-center gap-3"><StillAtomAvatar look={t.look} size={36} /><span className="min-w-0 flex-1"><span className="block font-medium">{t.name}</span><span className="block text-muted-foreground">{t.category}</span></span>{atoms.some(a => a.id === t.id) && <Chip tone="on">Added</Chip>}</span><span className="text-pretty">{t.summary}</span><span className="mt-auto flex items-center gap-2 text-muted-foreground">{t.apps.map(a => <ServiceIcon key={a.id} id={a.id} className="size-3.5" />)}<span className="truncate text-xs">{t.apps.map(a => a.label).join(", ")}</span></span></button>)}</div>}</section>
    <Sheet open={open?.kind === "template"} onOpenChange={next => { if (!next) close(); }}>{open?.kind === "template" && <TemplateSheet key={open.template.id} template={open.template} proposal={open.proposal} onClose={close} />}</Sheet>
    <Dialog open={!!open && open.kind !== "template"} onOpenChange={next => { if (!next) close(); }}>{open?.kind === "team" && <TeamDialog team={open.team} onClose={close} />}{open?.kind === "describe" && <Describe onClose={close} onProposed={template => setOpen({ kind: "template", template, proposal: true })} />}{open?.kind === "history" && <FromHistory onClose={close} onProposed={template => setOpen({ kind: "template", template, proposal: true })} />}</Dialog>
  </Page>;
}
