import { useEffect, useRef, useState } from "react";
import ReactDOM from "react-dom/client";
import CloudHandoff, { CloudHandoffMark, CloudReady } from "@/components/chat/CloudHandoff";
import ConversationMachine from "@/components/composer/ConversationMachine";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { handoffRuns, setCloudHandoff, useCloudHandoff, type CloudHandoff as Handoff } from "@/lib/cloudHandoff";
import "@/components/workspace/threads.css";
import "../App.css";

const thread = "example";
const noop = () => {};
const stages: [string, Handoff | null][] = [
  ["Before", null],
  ["Saving", { stage: "saving" }],
  ["Starting", { stage: "starting" }],
  ["Ready elsewhere", { stage: "ready", act: noop }],
  ["Failed", { stage: "failed", text: "Cloud couldn’t open this thread’s work. Push its commits, then try again.", act: noop }],
  ["Agent missing", { stage: "offer", act: noop }],
];

function Demo() {
  const handoff = useCloudHandoff(thread);
  const [arrived, setArrived] = useState(false);
  const timers = useRef<number[]>([]);
  const stop = () => { timers.current.forEach(window.clearTimeout); timers.current = []; };
  useEffect(() => stop, []);
  const show = (next: Handoff | null) => { stop(); setArrived(false); setCloudHandoff(thread, next); };
  const play = () => {
    show({ stage: "saving" });
    timers.current = [
      window.setTimeout(() => setCloudHandoff(thread, { stage: "starting" }), 1500),
      window.setTimeout(() => { setCloudHandoff(thread, null); setArrived(true); }, 5000),
    ];
  };
  return <TooltipProvider>
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-6 bg-background px-6 py-10 text-foreground">
      <div className="space-y-2"><h1 className="text-lg font-medium">Cloud handoff</h1>
        <p className="text-ui text-muted-foreground">Pick Cloud in the machine menu to play it. Example data, no machine starts.</p></div>
      <div className="flex flex-wrap gap-2">
        {stages.map(([label, stage]) => <Button key={label} size="sm" variant="ghost" onClick={() => show(stage)}>{label}</Button>)}
      </div>
      <div className="grid gap-6 rounded-xl border border-border p-4">
        <div className="user-bubble ml-auto w-fit rounded-lg bg-muted px-3 py-2 text-chat">Fix the login redirect loop.</div>
        <p className="text-chat">The redirect ran before the session cookie was set. I moved it after, and the login test passes.</p>
        {arrived ? <CloudHandoffMark><CloudReady /></CloudHandoffMark> : <CloudHandoff sessionId={thread} />}
        <div className="rounded-xl border border-border p-3">
          <p className="mb-6 text-chat text-muted-foreground">Ask for follow-up changes</p>
          <ConversationMachine server={arrived ? "cloud-example" : "local"}
            menu={{ choices: arrived ? [] : [{ name: "Cloud", detail: "Continue on a Cloud machine", select: play }], toCloud: handoffRuns(handoff) }} />
        </div>
      </div>
    </main>
    <DemoThemeBar />
  </TooltipProvider>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Demo />);
