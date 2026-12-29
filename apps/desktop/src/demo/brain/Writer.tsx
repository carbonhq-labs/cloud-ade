import { useState } from "react";

import AgentIcon from "@/components/AgentIcon";
import { Choice } from "@/components/onboarding/SetupFields";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "@/components/ui/select-field";
import { useBrain } from "./store";

const VENDOR = { claude_code: { name: "Claude Code", company: "Anthropic" }, codex: { name: "Codex", company: "OpenAI" } } as const;

/// The consent for writing facts on a member's own plan. Off until they agree.
export default function Writer() {
  const { writer, set, open, say } = useBrain();
  const [agent, setAgent] = useState(writer.agent ?? "claude_code");
  const [limit, setLimit] = useState(writer.limit);
  const { name, company } = VENDOR[agent];
  return <DialogContent className="max-w-md">
    <DialogHeader><DialogTitle>Write facts on your plan</DialogTitle><DialogDescription>Your Mac turns key documents into short facts while it is on. Carbon doesn’t bill you for it.</DialogDescription></DialogHeader>
    <div className="flex flex-wrap gap-2">{(["claude_code", "codex"] as const).map(id => <Choice key={id} selected={agent === id} pick={() => setAgent(id)}><AgentIcon harness={id} brand className="size-4" />{VENDOR[id].name}</Choice>)}</div>
    <ul className="grid list-disc gap-1.5 pl-4 text-ui marker:text-muted-foreground">
      <li>The text of key documents goes to {company}, through your own {name} sign-in.</li>
      <li>It counts against your {name} limits.</li>
      <li>Your work comes first. It stops as soon as you start a turn.</li>
      <li>Your Mac only gets what you may see. Your private items are written up here and nowhere else.</li>
    </ul>
    <div className="flex items-center justify-between gap-3"><span className="text-ui font-medium">Stop after</span><SelectField label="Stop after" size="sm" value={limit} onChange={setLimit} options={[20, 40, 60].map(value => ({ value, label: `${value} turns in 5 hours` }))} /></div>
    <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => open(null)}>Not now</Button><Button onClick={() => { set({ writer: { ...writer, agent, limit } }); open(null); say(`${name} writes facts while your Mac is on.`); }}>Allow {name}</Button></div>
  </DialogContent>;
}
