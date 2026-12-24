import { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";

import ExtensionNotice from "@/components/browser/extensions/ExtensionNotice";
import ExtensionsButton from "@/components/browser/extensions/ExtensionsButton";
import ExtensionsSettings from "@/components/settings/ExtensionsSettings";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import type { Extension, ExtensionAction, ExtensionButton, Slot } from "@/lib/extensions";
import "../App.css";

/// Extensions over a stubbed bridge that logs each call: the puzzle button and
/// a popup, the row on a Web Store page, who fills passwords, and Settings. A
/// drawn box stands in for the popup Chromium draws. `?empty` has none
/// installed, `?many` has 30, `?refuse` fails every install.
const query = new URLSearchParams(location.search);
const icon = (fill: string, path: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="5" fill="${fill}"/><path d="${path}" fill="#fff"/></svg>`)}`;
const EVERY = "Read and change everything on every website";
const extension = (id: string, name: string, rest: Partial<Extension> = {}): Extension => ({
  id: id.repeat(32), name, description: "", version: "1.0", icon: null, enabled: true, waiting: false,
  access: [EVERY], asks: null, seal: null, options: null, fills: null, ...rest,
});
const BITWARDEN = extension("n", "Bitwarden Password Manager", {
  description: "At home, at work, or on the go, Bitwarden easily secures all your passwords, passkeys, and sensitive information",
  version: "2026.11.2", icon: icon("#175ddc", "M12 5l6 2v5c0 4-3 6-6 7-3-1-6-3-6-7V7z"), fills: "ask", options: "chrome-extension://n/options.html",
  access: [EVERY, "Talk to other apps on this Mac", "See the address and title of your tabs", "Change what you copy", "Read what you copy", "Show notifications", "Block or change what pages load"],
});
let list: Extension[] = query.has("empty") ? [] : [
  extension("d", "uBlock Origin Lite", { description: "An efficient content blocker. Blocks ads, trackers, miners, and more immediately upon installation.", icon: icon("#7a0000", "M12 5l6 2v5c0 4-3 6-6 7-3-1-6-3-6-7V7z"), options: "chrome-extension://d/dashboard.html", access: [EVERY, "Block or change what pages load"] }),
  extension("f", "React Developer Tools", { description: "Adds React debugging tools to the Chrome Developer Tools.", version: "8.0.1", asks: [EVERY, "Read and change your browsing history"], icon: icon("#0b7285", "M12 10a2 2 0 110 4 2 2 0 010-4z") }),
  extension("e", "A page translator with a name far too long for one line of the list", { waiting: true, description: "Translates." }),
  extension("c", "Colour picker", { enabled: false, access: [], description: "Picks a colour off the page." }),
];
if (query.has("many")) list.push(...Array.from({ length: 30 }, (_, i) => ({ ...extension("b", `Extension ${i}`), id: `many${i}` })));

const SIZES: Record<string, { width: number; height: number }> = { n: { width: 380, height: 520 }, d: { width: 273, height: 374 }, f: { width: 426, height: 55 } };
const callbacks = new Map<number, (event: unknown) => void>();
const listeners = new Map<string, Set<(event: unknown) => void>>();
const log: string[] = [];
let next = 1;
let popup: { press: number; slot: Slot | null } | null = null;
let redraw = () => {};
const tell = (event: string, payload: unknown = {}) => listeners.get(event)?.forEach((hear) => hear({ event, id: 0, payload }));
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const change = (f: (all: Extension[]) => Extension[]) => {
  list = f(list).sort((a, b) => a.name.localeCompare(b.name));
  tell("browser_extensions_changed");
};

function act(id: string, action: ExtensionAction) {
  const edit = (f: (e: Extension) => Partial<Extension>) => change((all) => all.map((e) => (e.id === id ? { ...e, ...f(e) } : e)));
  if (action.kind === "remove") change((all) => all.filter((e) => e.id !== id));
  else if (action.kind === "enable") edit(() => ({ enabled: action.on }));
  else if (action.kind === "fill") edit(() => ({ fills: action.on ? "yes" : "no" }));
  else edit(() => ({ asks: null }));
}

Object.assign(window, {
  __TAURI_INTERNALS__: {
    transformCallback: (hear: (event: unknown) => void) => (callbacks.set(next, hear), next++),
    invoke: async (cmd: string, args: Record<string, unknown>) => {
      const id = args?.id as string;
      if (/^browser_(extension_(?!buttons)|open)/.test(cmd)) {
        log.unshift(`${cmd} ${JSON.stringify(args)}`);
        redraw();
      }
      switch (cmd) {
        case "plugin:event|listen": {
          const name = args.event as string;
          if (!listeners.has(name)) listeners.set(name, new Set());
          listeners.get(name)!.add(callbacks.get(args.handler as number)!);
          return args.handler;
        }
        case "browser_extensions": return [...list];
        case "browser_extension_look":
          await wait(900);
          if (query.has("refuse")) throw "The Chrome Web Store has no such extension for this version of Chromium.";
          return BITWARDEN;
        case "browser_extension_add":
          await wait(700);
          change((all) => [...all, BITWARDEN]);
          return null;
        case "browser_extension_action": await wait(150); act(id, args.action as ExtensionAction); return null;
        case "browser_extension_buttons":
          await wait(120);
          return list.filter((e) => e.enabled && !e.waiting).map(({ id, name, icon, options }): ExtensionButton => ({
            id, name, icon, options, title: null, badge: id[0] === "d" ? "14" : null, color: null, enabled: id !== "many3",
          }));
        case "browser_extension_press": {
          const size = SIZES[id[0]!] ?? { width: 300, height: 200 };
          const press = args.press as number;
          popup = { press, slot: null };
          setTimeout(() => tell("browser_extension_popup_size", { press, ...size }), 350);
          return true;
        }
        case "browser_extension_popup":
          if (popup && popup.press === args.press) popup = args.slot ? { ...popup, slot: args.slot as Slot } : null;
          redraw();
          return null;
        default: return null;
      }
    },
  },
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
});

const button = "flex h-8 shrink-0 items-center rounded-full bg-foreground/7 hover:bg-foreground/12";
const STORE = `https://chromewebstore.google.com/detail/bitwarden-password-manage/${BITWARDEN.id}`;

function Demo() {
  const [, bump] = useState(0);
  useEffect(() => { redraw = () => bump((n) => n + 1); }, []);
  const slot = popup?.slot;
  return (
    <TooltipProvider>
      <div className="flex flex-col gap-6 p-8 pb-96">
        {[832, 340].map((width) => (
          <section key={width} style={{ width }} className="overflow-hidden rounded-lg border border-border">
            <div className="flex h-11 items-center justify-end gap-1.5 border-b border-border bg-card px-2">
              <h1 className="flex-1 truncate px-2 text-ui font-medium">Browser extensions, {width}px</h1>
              <ExtensionsButton sessionId="demo" className={button} />
              <span className="size-8 shrink-0 rounded-full bg-foreground/7" />
            </div>
            <ExtensionNotice url={STORE} />
            <div className="h-10" />
          </section>
        ))}
        <section className="settings-section max-w-[46rem]">
          <h2>Settings</h2>
          <div className="settings-card settings-rows"><ExtensionsSettings /></div>
        </section>
        <pre id="bridge-log" className="h-24 overflow-auto text-xs text-muted-foreground">{log.join("\n") || "Bridge calls land here."}</pre>
        <DemoThemeBar />
      </div>
      {slot && (
        <div id="native-popup" className="fixed z-[70] grid place-items-center overflow-hidden bg-[#1b2333] text-ui text-white"
          style={{ left: slot.x, top: slot.y, width: slot.width, height: slot.height, borderRadius: `0 0 ${slot.radius}px ${slot.radius}px` }}>
          Chromium draws this
        </div>
      )}
    </TooltipProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Demo />);
