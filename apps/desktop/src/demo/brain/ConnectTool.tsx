import { useState } from "react";
import { Check, ChevronRight, Copy, Plug } from "./icons";

import AgentIcon from "@/components/AgentIcon";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "@/components/ui/select-field";
import Spinner from "@/components/ui/spinner";
import { COMPANY, TOOLS, type ToolId } from "./data";
import { RowButton, Rows } from "./parts";
import { useBrain, useLater } from "./store";

/// Stands in for the server's address, which isn't decided.
const ADDRESS = "https://brain.example/mcp";

export function ToolIcon({ id }: { id: ToolId }) {
  if (id === "claude_code" || id === "claude") return <AgentIcon harness="claude_code" brand className="size-4" />;
  if (id === "codex" || id === "chatgpt") return <AgentIcon harness="codex" className="size-4" />;
  return <Plug aria-hidden className="size-4 text-muted-foreground" />;
}

function setupFor(tool: ToolId, key: string) {
  if (tool === "claude_code") return `claude mcp add --transport http brain ${ADDRESS} \\\n  --header "Authorization: Bearer ${key}"`;
  if (tool === "codex") return `export BRAIN_KEY=${key}\ncodex mcp add brain --url ${ADDRESS} \\\n  --bearer-token-env-var BRAIN_KEY`;
  if (tool === "gemini") return `gemini mcp add --transport http brain ${ADDRESS} \\\n  --header "Authorization: Bearer ${key}"`;
  return JSON.stringify({ mcpServers: { brain: { url: ADDRESS, headers: { Authorization: `Bearer ${key}` } } } }, null, 2);
}

export default function ConnectTool({ initial }: { initial?: ToolId }) {
  const { set, open, say, connected, record } = useBrain();
  const later = useLater();
  const [tool, setTool] = useState(TOOLS.find(t => t.id === initial));
  const [access, setAccess] = useState<"read" | "write">("read");
  const [key, setKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const add = (hint?: string) => {
    set({ connected: [...connected, { id: crypto.randomUUID(), tool: tool!.id, owner: "You", access, reads: 0, last: "Not used yet", hint }] });
    record(`connected ${tool!.name}`);
  };
  const mint = () => {
    const made = `cbn_demo_${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;
    setKey(made);
    add(`…${made.slice(-4)}`);
  };
  const signIn = () => { setWaiting(true); later(() => { add(); open(null); say(`${tool!.name} can ${access === "read" ? "read" : "read and suggest facts to"} the Brain.`); }, 1600); };
  if (!tool) return <DialogContent className="max-w-md"><DialogHeader><DialogTitle>Connect another AI</DialogTitle><DialogDescription>Agents in Carbon already use the Brain. This is for tools outside it.</DialogDescription></DialogHeader>
    <Rows>{TOOLS.map(t => <RowButton key={t.id} onClick={() => setTool(t)}><ToolIcon id={t.id} /><span className="min-w-0 flex-1 truncate font-medium">{t.name}</span><span className="text-muted-foreground">{t.way === "key" ? "With a key" : "Sign in"}</span><ChevronRight aria-hidden className="size-4 text-muted-foreground" /></RowButton>)}</Rows></DialogContent>;
  return <DialogContent className="max-w-lg" dismissible={!waiting}>
    <DialogHeader><DialogTitle>{key ? `Add this to ${tool.name}` : `Connect ${tool.name}`}</DialogTitle><DialogDescription>{key ? "The key shows only once. Copy it now." : `It reads what the ${COMPANY} workspace shares, and never private items.`}</DialogDescription></DialogHeader>
    {key ? <pre className="max-h-64 overflow-auto rounded-lg bg-muted/60 p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap select-text">{setupFor(tool.id, key)}</pre> : <>
      <div className="flex items-center justify-between gap-3"><span className="text-ui font-medium">It may</span><SelectField<"read" | "write"> label="It may" size="sm" value={access} onChange={setAccess} options={[{ value: "read", label: "Read", description: "Search and open shared items" }, { value: "write", label: "Read and suggest", description: "New facts wait for review" }]} /></div>
      {waiting ? <p role="status" className="flex items-center gap-2 text-ui"><Spinner className="size-4" />Approve it in {tool.name}…</p> : <p className="text-ui text-muted-foreground">{tool.way === "key" ? "The key works for this workspace alone, and stops when you leave it." : `Sign in with Carbon inside ${tool.name}, pick ${COMPANY} and approve.`}</p>}</>}
    <div className="flex justify-end gap-2">{key ? <><Button variant="outline" onClick={() => { void navigator.clipboard?.writeText(setupFor(tool.id, key)).catch(() => {}); setCopied(true); }}>{copied ? <Check /> : <Copy />}{copied ? "Copied" : "Copy"}</Button><Button onClick={() => open(null)}>Done</Button></>
      : <><Button variant="ghost" disabled={waiting} onClick={() => setTool(undefined)}>Back</Button>{tool.way === "key" ? <Button onClick={mint}>Make a key</Button> : <Button disabled={waiting} onClick={signIn}>Sign in</Button>}</>}</div>
  </DialogContent>;
}
