/// The frameless window's own buttons on Windows and Linux: Carbon's toolbar
/// fills the top edge and minimize, maximize and close sit at its right end.
/// `?platform=linux` draws the Linux set; Windows is the default.

const PLATFORM = new URLSearchParams(location.search).get("platform") === "linux" ? "Linux x86_64" : "Win32";
// platform.ts reads this once at import, so it has to be in place first.
Object.defineProperty(Navigator.prototype, "platform", { get: () => PLATFORM });

const log: string[] = [];
const notify = () => window.dispatchEvent(new Event("demo-log"));
let maximized = false;
let nextId = 1;
const callbacks = new Map<number, (event: unknown) => void>();
const resized: number[] = [];

Object.assign(window, {
  __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback: (cb: (event: unknown) => void) => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    },
    unregisterCallback: (id: number) => callbacks.delete(id),
    invoke: async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === "plugin:event|listen") {
        if (args.event === "tauri://resize") resized.push(args.handler as number);
        return args.handler;
      }
      if (cmd === "plugin:window|is_maximized") return maximized;
      if (cmd.startsWith("plugin:event|")) return null;
      log.unshift(cmd.replace("plugin:window|", ""));
      notify();
      if (cmd === "plugin:window|toggle_maximize") {
        maximized = !maximized;
        for (const id of resized) callbacks.get(id)?.({ event: "tauri://resize", id, payload: {} });
      }
      return null;
    },
  },
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: AppShell } = await import("@/components/layout/AppShell");
const { default: Rail } = await import("@/components/layout/Rail");
const { default: WindowToolbar } = await import("@/components/layout/WindowToolbar");
const { SidebarToggle } = await import("@/components/Sidebar");
const { TooltipProvider } = await import("@/components/ui/tooltip");
const { default: DemoThemeBar } = await import("@/demo/ThemeBar");
await import("../App.css");

function Demo() {
  const [, render] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    window.addEventListener("demo-log", render);
    return () => window.removeEventListener("demo-log", render);
  }, []);
  return (
    <TooltipProvider>
      <div className="flex h-dvh flex-col">
        <div className="h-[560px] shrink-0 overflow-hidden border-b border-hairline">
          <AppShell
            sidebarMode="docked"
            sidebar={<aside className="w-60 p-3 text-ui text-muted-foreground">Threads</aside>}
            footer={null}
            rail={<Rail place="home" spaces={false} onHome={() => {}} onDesign={() => {}} onSpaces={() => {}} onIssues={() => {}} footer={null} />}
            header={
              <WindowToolbar fullscreen={false}>
                <SidebarToggle onToggle={() => {}} expanded />
                <span className="text-ui text-muted-foreground">Fix the PR panel</span>
              </WindowToolbar>
            }
          >
            <div className="p-6 text-ui text-muted-foreground">Sheet</div>
          </AppShell>
        </div>
        <div className="flex flex-col gap-2 p-4 text-ui">
          <p>
            Showing {PLATFORM.startsWith("Win") ? "Windows" : "Linux"} ·{" "}
            <a className="underline" href="?platform=windows">Windows</a> · <a className="underline" href="?platform=linux">Linux</a>
          </p>
          <p className="text-muted-foreground">Sent: {log.slice(0, 6).join(", ") || "nothing yet"}</p>
          <DemoThemeBar />
        </div>
      </div>
    </TooltipProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Demo />);
