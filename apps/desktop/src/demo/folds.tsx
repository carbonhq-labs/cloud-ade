import { mockIPC } from "@tauri-apps/api/mocks";
import type { ComponentProps, ReactNode } from "react";
import ReactDOM from "react-dom/client";
import { CanvasTheme } from "@/components/canvases/CanvasTheme";
import { MachineSetupLaunch } from "@/components/cloud/MachineSetupLaunch";
import { SharedTranscript } from "@/components/cloud/SharedTranscript";
import RecoveryNotice from "@/components/composer/RecoveryNotice";
import PrPanel from "@/components/PrPanel";
import BillingSettings from "@/components/settings/BillingSettings";
import ImportSettings from "@/components/settings/ImportSettings";
import UsageSettings from "@/components/settings/usage/UsageSettings";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SpendPopover } from "@/components/workspace/SpendPopover";
import DemoThemeBar from "@/demo/ThemeBar";
import { LOCAL } from "@/lib/transport";
import type { PullRequest } from "@/types/events";
import "../App.css";
import "@/components/canvases/editor.css";
import "@/components/settings/settings.css";

const soon = new Date(Date.now() + 3 * 86400000).toISOString();
const recovery = [{
  id: "r1", sessionId: "s1", kind: "turn", action: "resume", reason: "Carbon restarted while this turn was running.",
  details: { turn: 4, stopped: "restart" },
}];
const subscriptions = () => ["claude_code", "codex"].map((harness, i) => ({
  harness, plan: "pro", checkedAt: new Date().toISOString(), unavailableReason: null,
  windows: [{ label: "Weekly", remainingPercent: 62 - i * 40, resetsAt: soon }, { label: "5 hours", remainingPercent: 88, resetsAt: soon }],
}));

mockIPC((called, payload) => {
  const command = called === "server_invoke" ? (payload as { cmd: string }).cmd : called;
  return command === "list_work_recovery" ? recovery
    : command === "subscription_usage" ? subscriptions()
    : ["session_usage", "list_sessions", "list_open_apps"].includes(command) ? [] : null;
});

const realFetch = window.fetch;
window.fetch = async (input, init) => new URL(String(input), location.href).pathname.endsWith("/transcriptRead")
  ? Response.json({ messages: [
    { role: "user", text: "Why does the build fail?" },
    { role: "tool", text: "pnpm build --filter desktop --reporter=append-only --log-level=warn" },
    { role: "output", text: "src/App.tsx(12,3): error TS2304: Cannot find name 'Fold'.\nExit code 2" },
    { role: "assistant", text: "An import is missing." },
  ] }) : realFetch(input, init);

const pr: PullRequest = {
  number: 129, title: "Fold every section the same way", url: "https://github.com/example/app/pull/129", state: "OPEN", isDraft: false,
  author: "sam", baseRefName: "main", headRefName: "folds", headRefExists: true, isCrossRepository: false, mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN", reviewDecision: null, comments: [], additions: 12, deletions: 4, changedFiles: 2, updatedAt: "2026-12-20T10:00:00Z",
  checks: [
    { name: "Desktop tests", state: "success", url: "https://example.com/1", workflow: "CI", avatar: null },
    { name: "A check whose name is much too long for the width this panel usually has", state: "failure", url: "https://example.com/2", workflow: null, avatar: null },
    { name: "No log to open", state: "pending", url: null, workflow: "Preview", avatar: null },
  ],
};

const plan = { id: "plus", name: "Plus", minutes: 3000, dollars: 20, concurrentSandboxes: 4, startsPerMinute: 6, sizes: [] };
const w = {
  id: "w1", name: "Example", owner: true, admin: true, plan: "plus", billing: true, used: 36000, reserved: 42000, expires: 4102444800,
  sources: [], members: [{ id: "sam", name: "Sam", email: "sam@example.com" }], machines: [], projects: [], invites: [],
  workflow: { prefix: "ISS", states: ["Open"], labels: [] },
};
const overview = {
  local: false, agents: {}, plans: [plan], sizes: [], providers: [], demo: false, versions: {}, connections: [],
  user: { id: "sam", name: "Sam" }, workspaces: [w],
};
const billing = { w, overview, plan } as unknown as ComponentProps<typeof BillingSettings>;
const theme = {
  doc: { version: 1, pages: [], elements: [], tokens: [
    { id: "t1", kind: "Color", name: "Brand", value: "#4567f5" }, { id: "t2", kind: "Color", name: "Ink", value: "#15161a" },
    { id: "t3", kind: "Spacing", name: "Gap", value: "12" },
  ] }, change: () => {}, project: "", projects: [],
} as unknown as ComponentProps<typeof CanvasTheme>;

function Part({ name, children }: { name: string; children: ReactNode }) {
  return <section data-part={name} className="grid content-start gap-3">
    <h2 className="text-sm font-medium">{name}</h2>
    {children}
  </section>;
}

function Demo() {
  return <TooltipProvider><main className="mx-auto grid max-w-5xl gap-10 bg-background p-8 text-ui text-foreground">
    <DemoThemeBar />
    <div className="grid grid-cols-2 gap-8">
      <Part name="Pull request checks">
        <div className="flex h-[34rem] w-96 overflow-hidden border border-border">
          <PrPanel branch="folds" cwd="/Users/you/code/app" select={() => {}} newThread={() => {}} prs={[pr]} error={null}
            loading={false} acting={false} act={async () => {}} refresh={() => {}} />
        </div>
      </Part>
      <div className="grid content-start gap-10">
        <Part name="Canvas theme"><div className="ce-left relative flex h-60 w-60 flex-col border border-border"><CanvasTheme {...theme} /></div></Part>
        <Part name="Spend"><div><SpendPopover value="$1.20" spend={{ total: 84000, api: "$1.20", input: 4000, output: 6000, cached: 70000,
          writes: 4000, hit: 88, rows: [{ model: "Opus", tokens: 84000, usd: 1.2 }] }} /></div></Part>
        <Part name="Interrupted work"><RecoveryNotice sessionId="s1" server={LOCAL} busy={false} /></Part>
        <Part name="Machine launch"><MachineSetupLaunch {...{ ref: null, setup: { review: null, repositories: [{ repo: "example/docs", branch: "main", lazy: true }] },
          w, weight: 1, simulated: false } as unknown as ComponentProps<typeof MachineSetupLaunch>} /></Part>
      </div>
    </div>
    <Part name="Shared transcript"><SharedTranscript workspace="w1" item={{ id: "i1", name: "Fix the build" } as never} close={() => {}} access={null} /></Part>
    <Part name="Usage"><UsageSettings {...billing} /></Part>
    <Part name="Billing"><BillingSettings {...billing} /></Part>
    <Part name="Import"><ImportSettings /></Part>
  </main></TooltipProvider>;
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<Demo />);
