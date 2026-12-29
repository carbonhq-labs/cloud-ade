import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Check } from "./icons";

import AgentIcon from "@/components/AgentIcon";
import { Choice, Heading } from "@/components/onboarding/SetupFields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import Spinner from "@/components/ui/spinner";
import { COMPANY } from "./data";
import { Card, Field, Meter, ServiceIcon } from "./parts";
import { useBrain } from "./store";
import { readAddress } from "./Website";
import "@/components/onboarding/welcome.css";

const PAGES = 42;
type Step = "website" | "documents" | "facts";

/// The Brain's part of first-run setup. Reading goes on while the other steps are answered.
export default function Setup() {
  const { set, go, say, writer } = useBrain();
  const [step, setStep] = useState<Step>("website");
  const [company, setCompany] = useState("");
  const [site, setSite] = useState("");
  const [read, setRead] = useState<number | null>(null);
  const [failed, setFailed] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [agent, setAgent] = useState<"claude_code" | "codex" | null>(null);
  const { url, problem } = readAddress(site);
  const reading = read !== null && read < PAGES;
  useEffect(() => {
    if (!reading) return;
    const timer = window.setTimeout(() => setRead(n => n! + 1), 160);
    return () => window.clearTimeout(timer);
  }, [reading, read]);
  const start = () => {
    if (!url || !company.trim()) return;
    if (url.hostname.startsWith("closed.")) return setFailed(`${url.hostname} doesn’t let anyone read it. Try another address, such as a help center or a blog.`);
    setFailed("");
    setRead(0);
    setStep("documents");
  };
  const finish = (agent: "claude_code" | "codex" | null) => {
    // A new Brain holds only what was just read. Reset brings the demo company back.
    const site = read !== null;
    set(s => ({
      writer: { ...writer, agent }, fresh: true, reviews: [], connected: [], threads: [], sent: {}, log: [{ who: "You", what: "started the Brain", when: "Just now" }],
      atoms: s.atoms.map(a => ({ ...a, owner: "p-founder" })), keeper: null, people: s.people.filter(p => p.id === "p-founder"),
      items: site ? s.items.filter(x => x.sourceId === "s-site") : [],
      facts: site ? s.facts.filter(f => s.items.some(x => x.id === f.itemId && x.sourceId === "s-site")) : [],
      sources: site ? s.sources.filter(x => x.id === "s-site").map(x => ({ ...x, name: url!.hostname, ...(reading ? { pages: read, target: PAGES, status: "syncing" as const } : { pages: PAGES }) })) : [],
    }));
    go({ at: "overview" });
    if (picked.length) say(`Next: sign in to ${picked.map(p => p === "gdrive" ? "Google Drive" : p[0].toUpperCase() + p.slice(1)).join(" and ")} from Sources.`);
  };
  const back = () => step === "website" ? go({ at: "locked" }) : setStep(step === "facts" ? "documents" : "website");
  const dots = (["website", "documents", "facts"] as const);
  return <main className="first-run relative grid min-h-0 flex-1 overflow-y-auto bg-background px-5 pt-16 pb-12 text-ui">
    <Button className="absolute top-3 left-5" variant="ghost" size="sm" onClick={back}><ArrowLeft />Back</Button>
    {read !== null && <Card className="absolute top-3 right-5 grid w-60 gap-2 px-3 py-2.5" role="status"><span className="flex items-center gap-2">{reading ? <Spinner className="size-3.5" /> : <Check className="size-3.5" />}<span className="min-w-0 truncate">{reading ? `Reading ${url?.hostname}` : `${url?.hostname} is in`}</span><span className="ml-auto text-muted-foreground tabular-nums">{read}/{PAGES}</span></span><Meter value={read} max={PAGES} label="Pages read" /></Card>}
    <div className="m-auto w-full max-w-[560px] text-center">
      {step === "website" && <form key="website" className="onboarding-step" onSubmit={e => { e.preventDefault(); start(); }}><Heading title="What’s your website?">The Brain reads it, so your agents know what you sell from the first minute.</Heading>
        <div className="mx-auto grid max-w-xs gap-4 text-left"><Field label="Company">{id => <Input id={id} autoFocus autoComplete="organization" className="h-10" placeholder={COMPANY} value={company} onChange={e => setCompany(e.target.value)} />}</Field><Field label="Website">{id => <Input id={id} inputMode="url" className="h-10" placeholder="carbonhq.sh" value={site} aria-invalid={!!(problem || failed)} onChange={e => { setSite(e.target.value); setFailed(""); }} />}</Field>{(problem || failed) && <p role="alert" className="-mt-2 text-pretty text-destructive">{problem || failed}</p>}</div>
        <div className="mt-8 flex justify-center gap-2"><Button type="button" variant="ghost" onClick={() => setStep("documents")}>Skip</Button><Button type="submit" disabled={!url || !company.trim()}>Read it<ArrowRight /></Button></div>
        <p className="mt-6 text-muted-foreground"><button type="button" className="cursor-pointer rounded-sm underline underline-offset-3 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50" onClick={() => { setCompany(COMPANY); setSite("closed.carbonhq.sh"); }}>Try a site that can’t be read</button></p></form>}
      {step === "documents" && <div key="documents" className="onboarding-step"><Heading title="Where do your documents live?">Pick what to connect. Nothing is copied until you choose what to sync.</Heading><div className="flex flex-wrap justify-center gap-2">{[["notion", "Notion"], ["gdrive", "Google Drive"], ["confluence", "Confluence"], ["dropbox", "Dropbox"]].map(([id, label]) => <Choice key={id} selected={picked.includes(id)} pick={() => setPicked(list => list.includes(id) ? list.filter(x => x !== id) : [...list, id])}><ServiceIcon id={id} />{label}</Choice>)}</div>
        <div className="mt-8 flex justify-center gap-2"><Button variant="ghost" onClick={() => { setPicked([]); setStep("facts"); }}>Skip</Button><Button disabled={!picked.length} onClick={() => setStep("facts")}>Continue<ArrowRight /></Button></div></div>}
      {step === "facts" && <div key="facts" className="onboarding-step"><Heading title="Who writes the facts?">Your own plan can turn key documents into short facts while your Mac is on.</Heading><div className="flex flex-wrap justify-center gap-2">{(["claude_code", "codex"] as const).map(id => <Choice key={id} selected={agent === id} pick={() => setAgent(agent === id ? null : id)}><AgentIcon harness={id} brand className="size-4" />{id === "codex" ? "Codex" : "Claude Code"}</Choice>)}</div>
        <p className="mx-auto mt-5 min-h-10 max-w-[46ch] text-pretty text-muted-foreground">{agent ? `The text of key documents goes to ${agent === "codex" ? "OpenAI" : "Anthropic"} through your own sign-in, and counts against your limits. Your work always comes first.` : "Off unless you pick one. Without it, everything can still be found by search."}</p>
        <div className="mt-8 flex justify-center gap-2"><Button variant="ghost" onClick={() => finish(null)}>Skip</Button><Button disabled={!agent} onClick={() => finish(agent)}>Allow and finish<Check /></Button></div></div>}
      <div aria-label={`Step ${dots.indexOf(step) + 1} of 3`} role="img" className="mt-10 flex justify-center gap-1.5">{dots.map(d => <span key={d} className={d === step ? "size-1.5 rounded-full bg-foreground" : "size-1.5 rounded-full bg-foreground/20"} />)}</div>
    </div></main>;
}
