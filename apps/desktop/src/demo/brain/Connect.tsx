import { Plug, Plus } from "./icons";

import { Button } from "@/components/ui/button";
import { TOOLS } from "./data";
import { ToolIcon } from "./ConnectTool";
import { Empty, Guarded, Page, Rows, SectionTitle, Tile } from "./parts";
import { useBrain } from "./store";

export default function Connect() {
  const { connected, owner, set, say, open, record } = useBrain();
  return <Page wide icon={<Plug />} title="Other AIs" description="Tools outside Carbon that use this Brain. They see shared items only, and what they get is marked as reference, not instructions." actions={<Button onClick={() => open({ kind: "tool" })}><Plus />Connect another AI</Button>}>
    <section className="flex flex-col gap-2"><SectionTitle>Connected</SectionTitle>
      {connected.length === 0 ? <Empty icon={Plug} title="Nothing outside Carbon is connected" action={<Button variant="outline" onClick={() => open({ kind: "tool" })}>Connect one</Button>}>Claude Code, Cursor, ChatGPT and others can share this memory.</Empty>
        : <Rows>{connected.map(c => { const tool = TOOLS.find(t => t.id === c.tool)!; const may = owner || c.owner === "You"; return <div key={c.id} className="flex items-center gap-3 px-3.5 py-2.5 text-ui"><Tile><ToolIcon id={c.tool} /></Tile>
          <span className="min-w-0 flex-1"><span className="block truncate font-medium">{tool.name}</span><span className="block truncate text-muted-foreground">{c.owner} · {tool.way === "key" ? `Key ${c.hint}` : "Signed in"} · {c.access === "read" ? "Reads" : "Reads and suggests"}</span></span>
          <span className="hidden text-right text-muted-foreground @xl:block"><span className="block tabular-nums">{c.reads} reads this week</span><span className="block">{c.last}</span></span>
          <Guarded size="sm" variant="destructive" allowed={may} reason="Only its owner or a workspace owner can revoke it" onClick={() => { set({ connected: connected.filter(x => x.id !== c.id) }); record(`revoked ${tool.name}`); say(`${tool.name} can’t read the Brain any more.`); }}>{tool.way === "key" ? "Revoke" : "Sign out"}</Guarded></div>; })}</Rows>}</section>
    <section className="flex flex-col gap-2"><SectionTitle>What they may do</SectionTitle><Rows>{[["Search and read shared items", "Always"], ["Suggest facts", "Only if allowed, and an owner reviews them"], ["See items marked “Only me”", "Never"], ["Requests", "120 a minute for each connection"]].map(([what, when]) => <div key={what} className="flex flex-wrap justify-between gap-x-6 gap-y-0.5 px-3.5 py-2.5 text-ui"><span>{what}</span><span className="text-muted-foreground">{when}</span></div>)}</Rows></section>
  </Page>;
}
