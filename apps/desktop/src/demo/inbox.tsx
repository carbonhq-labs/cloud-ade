import { useState } from "react";
import ReactDOM from "react-dom/client";
import InboxButton from "@/components/InboxButton";
import Rail from "@/components/layout/Rail";
import ProfileMenu from "@/components/profile/ProfileMenu";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { rowAction, type AgentRow, type TeammateRow } from "@/lib/inbox";
import "../App.css";

const minutes = (n: number) => Math.floor(Date.now() / 1000) - n * 60;
const ada = { id: "ada", name: "Ada Lovelace" };
const sam = { id: "sam", name: "Sam Rivera" };
const everyKind: TeammateRow[] = [
  { id: "1", kind: "mention", target: "p1", title: "Release plan", excerpt: "@Mo can you confirm the date before we send this to the customers on Thursday? I would rather move it than rush the last checks.", source: "mention:1", created: minutes(4), unread: true, actor: ada },
  { id: "2", kind: "comment", target: "p1", title: "Release plan", excerpt: "Agreed, let’s ship it on Tuesday.", source: "comment:2", created: minutes(12), unread: true, actor: sam },
  { id: "board:3", kind: "mention", target: "3", title: "projects/web", channel: "projects/web", excerpt: "@mo the staging build is up", source: "board:3", created: minutes(35), unread: true, actor: ada },
  { id: "4", kind: "issue", target: "i1", title: "Sign-in loops on Safari", excerpt: "", source: "assigned:i1:2", created: minutes(70), unread: true, actor: sam },
  { id: "5", kind: "issue", target: "i2", title: "Export keeps the old title", excerpt: "In progress", source: "state:i2:3", created: minutes(180), unread: false, actor: ada },
  { id: "6", kind: "issue", target: "i2", title: "Export keeps the old title", excerpt: "", source: "edited:i2:4", created: minutes(200), unread: false, actor: { id: "gone", name: null } },
  { id: "7", kind: "share_thread", target: "s1", title: "Trace the memory leak in the worker", excerpt: "", source: "share:s1", created: minutes(1500), unread: false, actor: sam },
  { id: "8", kind: "share_atom", target: "a1", title: "Buildie", excerpt: "", source: "share:a1", created: minutes(4400), unread: false, actor: ada },
];
const agents: AgentRow[] = [
  { sessionId: "one", title: "Add retry to the upload client", harness: "claude_code", modified: new Date(Date.now() - 2 * 60_000).toISOString(), asking: true },
  { sessionId: "two", title: "Review the billing migration", harness: "codex", modified: new Date(Date.now() - 50 * 60_000).toISOString(), asking: false },
];
const many = Array.from({ length: 200 }, (_, i): TeammateRow => ({ ...everyKind[i % everyKind.length], id: "many" + i, created: minutes(i * 9), unread: i < 20 }));
const scenarios: Record<string, { rows: TeammateRow[]; agents: AgentRow[]; workspace?: string; failed?: boolean }> = {
  "Every kind": { rows: everyKind, agents, workspace: "Northwind" },
  "All read": { rows: everyKind.map(row => ({ ...row, unread: false })), agents: [], workspace: "Northwind" },
  "No Cloud account": { rows: [], agents },
  "Only waiting": { rows: [], agents: agents.slice(0, 1) },
  Empty: { rows: [], agents: [], workspace: "Northwind" },
  Offline: { rows: everyKind, agents, workspace: "Northwind", failed: true },
  "200 rows": { rows: many, agents, workspace: "Northwind Traders International Holdings" },
};

function Demo() {
  const [pick, setPick] = useState("Every kind");
  const [state, setState] = useState(scenarios[pick]);
  const [open, setOpen] = useState(true);
  const [opened, setOpened] = useState("");
  const nothing = () => {};
  return (
    <TooltipProvider>
      <main className="flex h-screen bg-sidebar text-foreground">
        <Rail place="home" spaces onHome={nothing} onDesign={nothing} onSpaces={nothing} onIssues={nothing} onAutomations={nothing} footer={<>
          <InboxButton {...state} failed={!!state.failed} open={open} onOpenChange={setOpen}
            onAgent={agent => {
              setOpened("Thread: " + agent.title);
              if (!agent.asking) setState({ ...state, agents: state.agents.filter(item => item !== agent) });
            }}
            onRow={row => {
              setOpened(rowAction(row));
              setState({ ...state, rows: state.rows.map(item => item === row ? { ...item, unread: false } : item) });
            }}
            onReadAll={() => setState({ ...state, agents: state.agents.filter(agent => agent.asking), rows: state.rows.map(row => ({ ...row, unread: false })) })} />
          <ProfileMenu profile={{ name: "Mo Chen", avatar: null }} onOpen={nothing} onProfile={nothing} onSettings={nothing} />
        </>} />
        <section className="flex-1 rounded-tl-xl border-t border-l border-border bg-background p-10 pl-112">
          <h1 className="text-lg font-medium">Inbox</h1>
          <p className="mt-2 max-w-lg text-sm text-muted-foreground">Open the tray above the profile. A row opens what it is about and marks it read. A waiting agent stays until it is answered.</p>
          <div className="mt-6 flex flex-wrap gap-2">
            {Object.keys(scenarios).map(name => (
              <Button key={name} size="sm" variant={name === pick ? "secondary" : "ghost"} onClick={() => { setPick(name); setState(scenarios[name]); setOpened(""); setTimeout(() => setOpen(true), 50); }}>{name}</Button>
            ))}
          </div>
          {opened && <p role="status" className="mt-6 text-sm">Opened: {opened}</p>}
        </section>
        <div className="[&>div]:left-auto! [&>div]:right-4"><DemoThemeBar /></div>
      </main>
    </TooltipProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Demo />);
