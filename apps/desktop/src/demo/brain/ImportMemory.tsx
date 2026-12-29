import { useState } from "react";
import { Check, Copy } from "./icons";

import Segmented from "@/components/Segmented";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { count, type Item, type Visibility } from "./data";
import { Field, Rows, TextArea, VisibilityField } from "./parts";
import { useBrain } from "./store";

const PROMPT = "List everything you remember about me and my work, one memory per line, in plain sentences. Leave out anything you are unsure of.";
const SAMPLE = "- I run Carbon, a workspace for coding agents.\n- I prefer replies under five lines.\n- I read what changed before I read the summary.\n- My board meets on the first Tuesday of the month.";

export default function ImportMemory() {
  const { set, open, say } = useBrain();
  const [from, setFrom] = useState<"ChatGPT" | "Claude">("ChatGPT");
  const [copied, setCopied] = useState(false);
  const [answer, setAnswer] = useState("");
  const [memories, setMemories] = useState<{ text: string; keep: boolean }[] | null>(null);
  const [visibility, setVisibility] = useState<Visibility>("me");
  const kept = memories?.filter(m => m.keep && m.text.trim()) ?? [];
  const split = () => setMemories(answer.split("\n").map(line => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim()).filter(Boolean).map(text => ({ text, keep: true })));
  const save = () => {
    set(s => ({ items: [...kept.map((m): Item => ({ id: crypto.randomUUID(), title: m.text.slice(0, 60), kind: "memory", sourceId: "s-notes", area: "learnings", date: "Today", visibility, by: from, passage: m.text, isNew: true, pages: 1 })), ...s.items] }));
    open(null);
    say(`${count(kept.length, "memory").replace("memorys", "memories")} saved, visible to ${visibility === "me" ? "only you" : "the workspace"}.`);
  };
  return <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
    <DialogHeader><DialogTitle>{memories ? "Check each memory" : "Bring over what another AI knows"}</DialogTitle><DialogDescription>{memories ? "Edit or untick anything that’s wrong. Nothing is saved yet." : "Paste this prompt there, then paste its answer here."}</DialogDescription></DialogHeader>
    {!memories ? <>
      <Segmented label="From" className="justify-self-start" value={from} onPick={setFrom} options={[{ value: "ChatGPT", label: "ChatGPT" }, { value: "Claude", label: "Claude" }]} />
      <div className="flex items-start gap-3 rounded-lg bg-muted/60 p-3 text-ui"><p className="min-w-0 flex-1">{PROMPT}</p><Button size="sm" variant="secondary" onClick={() => { void navigator.clipboard?.writeText(PROMPT).catch(() => {}); setCopied(true); }}>{copied ? <Check /> : <Copy />}{copied ? "Copied" : "Copy"}</Button></div>
      <Field label={`${from}’s answer`}>{id => <TextArea id={id} className="min-h-32" value={answer} onChange={e => setAnswer(e.target.value)} placeholder="Paste it here" />}</Field>
      <div className="flex justify-end gap-2"><Button variant="ghost" className="mr-auto" onClick={() => setAnswer(SAMPLE)}>Use a sample answer</Button><Button variant="ghost" onClick={() => open({ kind: "add" })}>Back</Button><Button disabled={!answer.trim()} onClick={split}>Review</Button></div>
    </> : <>
      <Rows label="Memories">{memories.map((memory, i) => <div key={i} className="flex items-center gap-2.5 px-3 py-1.5 text-ui">
        <input type="checkbox" aria-label={`Keep “${memory.text}”`} className="size-3.5 accent-foreground" checked={memory.keep} onChange={() => setMemories(all => all!.map((m, j) => j === i ? { ...m, keep: !m.keep } : m))} />
        <input aria-label={`Memory ${i + 1}`} disabled={!memory.keep} value={memory.text} onChange={e => setMemories(all => all!.map((m, j) => j === i ? { ...m, text: e.target.value } : m))} className="min-w-0 flex-1 rounded-md bg-transparent px-1.5 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:text-muted-foreground disabled:line-through" /></div>)}</Rows>
      <VisibilityField value={visibility} onChange={setVisibility} />
      <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setMemories(null)}>Back</Button><Button disabled={!kept.length} onClick={save}>Save {kept.length}</Button></div>
    </>}
  </DialogContent>;
}
