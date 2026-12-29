import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { useState } from "react";
import ReactDOM from "react-dom/client";
import type { Atom } from "@/components/atoms/types";
import type { ServerInfo } from "@/types/events";
import "@/components/workspace/threads.css";
import "../App.css";

// Only the machines and the account are faked. The list, the dialog, the menu
// and the whole move are the app's own, so this plays what a reader sees.
type Args = Record<string, unknown>;
// Every demo shares this storage, and these Atoms would turn up in the others.
const forget = () => ["carbon.atoms.seen", "carbon.atoms.order", "carbon.atomMoves"].forEach(key => localStorage.removeItem(key));
forget();
addEventListener("pagehide", forget);
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const HOME = "/home/user/.carbon/atoms/";
const atom = (id: string, name: string, look: string, harness: Atom["harness"], favorite = false): Atom => ({
  id, name, role: "", look, harness, sessionId: "chat-" + id, folder: HOME + id, template: null, created: new Date().toISOString(),
  routines: [], favorite,
});
const world = {
  atoms: { local: [atom("a1", "Scout", "carbon-blue", "claude_code"), atom("a2", "Buildie", "carbon-orange", "codex")], studio: [atom("a3", "Rover", "carbon-green", "claude_code")] } as Record<string, Atom[]>,
  machines: [] as { id: string; session: string; name: string; state: string }[],
  servers: [{ id: "studio", name: "Studio", status: "connected", wake: null }, { id: "attic", name: "Attic", status: "disconnected", wake: "ssh attic" }] as Partial<ServerInfo>[],
  fail: false, polls: 0,
};
const list = () => world.servers.map(s => ({ named: true, url: "", ssh: null, on: true, stage: null, error: null, fix: null, release: null, beta: false, latest: null, restarting: false, wake: null, ...s }));
const connect = (id: string, status: ServerInfo["status"]) => {
  world.servers = world.servers.map(s => s.id === id ? { ...s, status } : s);
  void emit("servers_changed", list());
};

mockIPC(async (command, payload) => {
  const outer = (payload ?? {}) as Args;
  const remote = command === "server_invoke";
  const cmd = remote ? String(outer.cmd) : command;
  const args = (remote ? outer.args : outer) as Args;
  const at = remote ? String(outer.server) : "local";
  const here = world.atoms[at] ??= [];
  const find = () => here.find(a => a.id === args.id)!;
  switch (cmd) {
    case "list_servers": return list();
    case "local_server": return { id: "local", name: "This Mac", status: "connected" };
    case "local_machine_name": return "MacBook";
    case "agent_availability": return ["claude_code", "codex"].map(harness => ({ harness, available: true, label: harness }));
    case "list_session_index_items": return [];
    case "mac_cloud_session": return null;
    case "mac_provider_connection": return [];
    case "sync_cloud_threads": {
      const wanted = args.threads as { server: string; running: boolean }[];
      const kept = world.servers.filter(s => !s.id!.startsWith("cloud-") || wanted.some(t => t.server === s.id));
      world.servers = [...kept, ...wanted.filter(t => !kept.some(s => s.id === t.server)).map(t => ({ id: t.server, name: "Cloud", status: "connecting" as const }))];
      return void emit("servers_changed", list());
    }
    case "wake_server": {
      const id = String(args.server);
      connect(id, "waking");
      await wait(1200);
      return connect(id, "connected");
    }
    case "atom_list": return { root: HOME, atoms: here, board: false };
    case "atom_create": {
      await wait(400);
      const made = { ...atom(String(args.id ?? crypto.randomUUID()), String(args.name), String(args.look), args.harness as Atom["harness"]) };
      if (args.id) made.sessionId = made.id;
      here.push(made);
      return made.id;
    }
    case "atom_delete": world.atoms[at] = here.filter(a => a.id !== args.id); return null;
    case "atom_export": {
      await wait(700);
      find().moving = { operation: String(args.operation) };
      return { left: [], model: "demo", atom: { ...find(), moving: null } };
    }
    case "atom_import": {
      await wait(1500);
      if (world.fail) throw new Error("The disk on that machine is full.");
      const { atom: arrived } = args.bundle as { atom: Atom };
      const sessionId = String(args.session ?? crypto.randomUUID());
      here.push({ ...arrived, sessionId });
      return { id: arrived.id, sessionId };
    }
    case "atom_finish": world.atoms[at] = here.filter(a => a.id !== args.id); return null;
    case "atom_release": find().moving = null; return null;
    case "atom_projects": console.log("atom_projects", at, JSON.stringify(args.projects)); return null;
    default: return null;
  }
}, { shouldMockEvents: true });

const plan = { modelSettings: { routes: [], disabled: [], allowPersonal: true }, id: "w1", name: "Demo", owner: true, plan: "plus", billing: true, sources: [],
  defaultSharing: "private", mySharing: "private", invites: [], expires: null, used: 0, reserved: 0, members: [],
  projects: [{ id: "p1", repo: "acme/shop", audience: "private", creator: "u1" }] };
const overview = () => ({
  user: { id: "u1", name: "Demo" }, versions: { anthropic: "v1", github: "v1" }, connections: ["anthropic", "github"], agents: { claude_code: ["anthropic"], codex: ["openai"] },
  plans: [{ id: "plus", name: "Plus", minutes: 1, dollars: 1 }], sizes: [{ id: "large", ram: 8, cpu: 4, weight: 2, available: true }], providers: [], local: false, demo: true,
  hosted: {}, privateTasks: true, workflows: true, delivery: true, macLogins: true,
  workspaces: [{ ...plan, machines: world.machines.map(m => ({ ...m, kind: "atom", audience: "private", creator: "u1", project: null, harness: "claude_code", modelProvider: "anthropic", needsKey: false, size: "large", deadline: null })) }],
});
const real = window.fetch;
window.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  const path = url.startsWith(import.meta.env.VITE_CARBON_CLOUD_URL || "none:") ? new URL(url).pathname.slice(1) : null;
  if (path === null) return real(input, init);
  const body = init?.body ? JSON.parse(String(init.body)) as Args : {};
  const answer = (data: object) => Response.json(data, { headers: { "set-auth-token": "demo" } });
  if (path === "overview") return answer(overview());
  if (path === "desktop/create") { world.polls = 0; world.machines.push({ id: "m-" + body.requestId, session: String(body.requestId), name: String(body.prompt), state: "running" }); }
  if (path === "desktop/receipt") return answer({ state: ++world.polls < 3 ? "queued" : "succeeded", status: 200 });
  if (path === "workflows/submit") {
    const { id } = body.data as { id: string };
    if (body.action === "taskDelete") world.machines = world.machines.filter(m => m.id !== id);
    else world.machines = world.machines.map(m => m.id === id ? { ...m, state: "running" } : m);
  }
  if (path === "workflows/receipt") return answer({ state: "succeeded", status: 200 });
  return answer({});
};

// After the fakes: the app's modules reach for Tauri as they load.
const [{ default: NewAtomDialog }, { useAtomMove }, { default: AtomMachine }, { atomServer }, { default: AtomAvatar }, { default: CloudHandoff }, { default: ConversationMachine },
  { useAtoms }, { useAtomProjects }, { Button }, { TooltipProvider }, { default: DemoThemeBar }, cloud, { syncCloudThreads }] = await Promise.all([
  import("@/components/atoms/NewAtomDialog"), import("@/components/atoms/useAtomMove"), import("@/components/atoms/AtomMachine"), import("@/components/atoms/atomServers"),
  import("@/components/atoms/AtomAvatar"), import("@/components/chat/CloudHandoff"), import("@/components/composer/ConversationMachine"),
  import("@/hooks/useAtoms"), import("@/components/atoms/useAtomProjects"), import("@/components/ui/button"), import("@/components/ui/tooltip"),
  import("@/demo/ThemeBar"), import("@/lib/workspaceCloud"), import("@/lib/cloudThreads"),
]);
if (cloud.managedCloud) {
  await cloud.request("api/auth/sign-in/email", {});
  await syncCloudThreads(await cloud.loadOverview());
}
const NONE: never[] = [];

function Demo() {
  const atoms = useAtoms(true, true);
  const [picked, pick] = useState("a1");
  const [creating, setCreating] = useState(false);
  const [fail, setFail] = useState(false);
  const all = atoms.inventory?.atoms ?? [];
  const shown = all.find(a => a.id === picked) ?? all[0];
  const move = useAtomMove({ atoms: atoms.inventory?.atoms, landed: atoms.landed, onMoved: () => {}, settings: () => {} });
  useAtomProjects(NONE);
  const sleep = () => {
    const server = atomServer(shown);
    world.machines = world.machines.map(m => "cloud-" + m.session === server ? { ...m, state: "stopped" } : m);
    void cloud.loadOverview().then(syncCloudThreads);
    connect(server, "disconnected");
  };
  return <TooltipProvider>
    <main className="mx-auto flex min-h-screen max-w-4xl flex-col gap-6 bg-background px-6 py-10 text-foreground">
      <div className="space-y-2"><h1 className="text-lg font-medium">Atom machines</h1>
        <p className="text-ui text-muted-foreground">Create an Atom on any machine, then move it from the machine menu in its chat. Example data, no machine starts.</p></div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => setCreating(true)}>New Atom</Button>
        <Button size="sm" variant="ghost" aria-pressed={fail} onClick={() => { world.fail = !fail; setFail(!fail); }}>{fail ? "Moves fail" : "Moves work"}</Button>
        {shown && atomServer(shown).startsWith("cloud-") && <Button size="sm" variant="ghost" onClick={sleep}>Put it to sleep</Button>}
        {shown && <Button size="sm" variant="ghost" onClick={() => void atoms.act("atom_delete", { id: shown.id })}>Delete {shown.name}</Button>}
      </div>
      <div className="grid grid-cols-[14rem_minmax(0,1fr)] gap-4">
        <ul aria-label="Atoms" className="grid content-start gap-0.5">
          {all.map(a => <li key={a.id}><button type="button" aria-current={a.id === shown?.id} onClick={() => pick(a.id)}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-ui hover:bg-muted/50 aria-current:bg-muted">
            <AtomAvatar look={a.look} size={24} presence="idle" /><span className="truncate">{a.name}</span><AtomMachine atom={a} /></button></li>)}
        </ul>
        {shown && <div className="grid gap-6 rounded-xl border border-border p-4">
          <div className="user-bubble ml-auto w-fit rounded-lg bg-muted px-3 py-2 text-chat">Watch the nightly build.</div>
          <p className="text-chat">I check it every morning and tell you when it breaks.</p>
          <CloudHandoff sessionId={shown.sessionId} />
          <div className="rounded-xl border border-border p-3">
            <p className="mb-6 text-chat text-muted-foreground">Message {shown.name}…</p>
            <ConversationMachine server={atomServer(shown)} menu={move(shown, false)} />
          </div>
        </div>}
      </div>
    </main>
    {creating && <NewAtomDialog act={atoms.act} harness="claude_code" agents={["claude_code", "codex"]}
      onClose={() => setCreating(false)} onCreated={id => { setCreating(false); pick(id); }} />}
    <DemoThemeBar />
  </TooltipProvider>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Demo />);
