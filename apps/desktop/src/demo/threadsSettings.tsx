import { mockIPC } from "@tauri-apps/api/mocks";
import { useState } from "react";
import ReactDOM from "react-dom/client";
import ThreadsSettings from "@/components/settings/ThreadsSettings";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import "../App.css";
import "@/components/settings/settings.css";

const flags = new URLSearchParams(location.search);
let held: unknown = null;
let show: (held: unknown) => void = () => {};
mockIPC((cmd, payload) => {
  const { cmd: inner, args } = (payload ?? {}) as { cmd?: string; args?: { settings?: unknown } };
  const name = cmd === "server_invoke" ? inner : cmd;
  if (name === "thread_settings") return flags.has("wait") ? new Promise(() => {}) : held;
  if (name === "set_thread_settings") {
    if (flags.has("fail")) throw new Error("The settings file is read-only.");
    held = args?.settings ?? (payload as { settings?: unknown }).settings;
    show(held);
    return held;
  }
  return name === "list_servers" ? [] : null;
});

function Demo() {
  const [saved, setSaved] = useState<unknown>(null);
  show = setSaved;
  return <TooltipProvider><main className="h-dvh overflow-y-auto bg-background text-foreground">
    <div className="settings-page" data-page="threads">
      <div className="mb-6"><DemoThemeBar /></div>
      <header className="settings-heading">
        <h1>Threads</h1>
        <p className="text-ui text-muted-foreground">How thread titles and the sidebar behave</p>
      </header>
      <div className="settings-body"><ThreadsSettings /></div>
      <pre className="mt-8 whitespace-pre-wrap text-ui">{JSON.stringify(saved, null, 2)}</pre>
    </div>
  </main></TooltipProvider>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Demo />);
