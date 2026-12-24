import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";

import VaultButton from "@/components/browser/vault/VaultButton";
import VaultPanel from "@/components/browser/vault/VaultPanel";
import PasswordsSettings from "@/components/settings/PasswordsSettings";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import type { BrowserTab } from "@/lib/browser";
import type { SavedLogin, Signin } from "@/lib/passwords";
import type { LoginDraft } from "@/lib/vault";
import "../App.css";

/// The vault over a stubbed bridge that logs each call: from the toolbar key,
/// at two widths, and from Settings. Starts locked; `?open` starts unlocked,
/// `?refuse` has macOS say no, `?empty` holds nothing, `?many` holds 600.
const query = new URLSearchParams(location.search);
const at = (day: string) => new Date(`${day}T12:00`).getTime();
/// A drawn tile, since a demo asks no site for its icon.
const icon = (fill: string, path: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="5" fill="${fill}"/><path d="${path}" fill="#fff"/></svg>`)}`;
const login = (id: string, origin: string, username: string, rest: Partial<SavedLogin> = {}): SavedLogin => ({
  id, origin, username, provider: null, hasCode: false, url: origin, title: "", icon: "",
  agents: "ask", used: at("2026-12-02"), agentUsed: 0, created: at("2026-12-02"), edited: at("2026-12-02"), ...rest,
});
let logins: SavedLogin[] = query.has("empty") ? [] : [
  login("1", "https://vercel.com", "ada@example.com", { title: "Login – Vercel", provider: "Google", url: "https://vercel.com/login", used: at("2026-12-22"), icon: icon("#000", "M12 6l7 12H5z") }),
  login("2", "https://www.npmjs.com", "ada", { title: "npm | Sign In", url: "https://www.npmjs.com/login", hasCode: true, icon: icon("#c12127", "M5 7h14v10h-3V10h-4v7H5z") }),
  login("3", "https://github.com", "ada@example.com", { title: "Sign in to GitHub · GitHub", url: "https://github.com/login", hasCode: true, agents: "always", agentUsed: at("2026-12-20"), used: at("2026-12-20"), edited: at("2026-12-11") }),
  login("4", "https://github.com", "ada-work-account-with-a-long-name@analytical-engines.example.com", { title: "Sign in to GitHub · GitHub", url: "https://github.com/login", used: at("2026-08-14"), created: at("2026-08-14") }),
  login("5", "https://news.example.com", "", { used: at("2026-08-03"), created: at("2026-08-03") }),
  login("6", "http://localhost:3000", "admin", { url: "http://localhost:3000/admin/sign-in", agents: "never", used: at("2026-08-01"), created: at("2026-08-01") }),
];
if (query.has("many")) logins.push(...Array.from({ length: 600 }, (_, i) => login(`m${i}`, `https://site-${i}.example.com`, `user${i}`, { used: at("2026-05-01") - i * 86_400_000 })));
let never = ["https://bank.example.com"];
let open = query.has("open");

const callbacks = new Map<number, (event: unknown) => void>();
const log: string[] = [];
let redraw = () => {};
let next = 1;
const TAB: BrowserTab = { id: 1, url: "https://github.com/login?return_to=/", title: "Sign in to GitHub · GitHub", favicon: "" } as BrowserTab;
const SIGNIN: Signin = { sessionId: "demo", tab: 1, origin: "https://github.com", page: 1, fields: "password", logins: logins.filter((l) => l.origin === "https://github.com"), offer: null };

/// The vault locking itself, as before a sleep.
const lockers = new Set<(event: unknown) => void>();
function lock() {
  open = false;
  for (const tell of lockers) tell({ event: "browser_vault_locked", id: 0, payload: {} });
}

Object.assign(window, {
  __TAURI_INTERNALS__: {
    transformCallback: (cb: (event: unknown) => void) => (callbacks.set(next, cb), next++),
    invoke: async (cmd: string, args: Record<string, unknown>) => {
      if (/^browser_(vault_(?!codes)|password|import)/.test(cmd)) {
        log.unshift(`${cmd} ${JSON.stringify(args)}`);
        redraw();
      }
      const action = args.action as { kind: string; id?: string; ids?: string[]; origin?: string; agents?: SavedLogin["agents"] } | undefined;
      switch (cmd) {
        case "plugin:event|listen":
          if (args.event === "browser_signin") {
            const send = callbacks.get(args.handler as number);
            setTimeout(() => send?.({ event: "browser_signin", id: 0, payload: SIGNIN }));
          }
          if (args.event === "browser_vault_locked") lockers.add(callbacks.get(args.handler as number)!);
          return args.handler;
        case "chromium_status":
          return { state: "ready", version: "demo", sizeBytes: 0 };
        case "browser_vault":
          return open ? { open, logins: [...logins], never } : { open, logins: [], never: [] };
        case "browser_vault_unlock":
          await new Promise((done) => setTimeout(done, 700));
          if (query.has("refuse")) throw "macOS couldn’t confirm it’s you.";
          open = true;
          return null;
        case "browser_vault_codes": {
          const now = Math.floor(Date.now() / 1000);
          return logins.filter((l) => l.hasCode).map(({ id }) => ({
            id, period: 30, left: 30 - (now % 30), code: String((Math.floor(now / 30) * 7919 * (Number(id) + 3)) % 1_000_000).padStart(6, "0"),
          }));
        }
        case "browser_vault_reveal":
          return "not-a-real-password-1234";
        case "browser_vault_action":
          if (action?.kind === "lock") lock();
          if (action?.kind === "remove") logins = logins.filter((l) => !action.ids?.includes(l.id));
          if (action?.kind === "agents") logins = logins.map((l) => (l.id === action.id ? { ...l, agents: action.agents! } : l));
          if (action?.kind === "allow") never = never.filter((o) => o !== action.origin);
          return null;
        case "browser_vault_save": {
          const draft = args.login as LoginDraft;
          const old = logins.find((l) => l.id === draft.id);
          if (!draft.provider && !draft.password && !old) throw "Enter a password.";
          const url = draft.url.includes("://") ? draft.url : `https://${draft.url}`;
          const saved = {
            ...(old ?? login(String(Date.now()), "", "", { used: Date.now(), created: Date.now() })),
            origin: new URL(url).origin, url, title: draft.title, username: draft.username, provider: draft.provider, edited: Date.now(),
            hasCode: draft.setup === null ? !!old?.hasCode : draft.setup !== "",
          };
          logins = [...logins.filter((l) => l.id !== saved.id), saved];
          return saved.id;
        }
        case "browser_import_sources":
          return [
            { browser: "Chrome", profile: "Default", label: "Personal" },
            { browser: "Chrome", profile: "Profile 1", label: "Work" },
            { browser: "Arc", profile: "Default", label: "Default" },
          ];
        case "browser_import":
          await new Promise((done) => setTimeout(done, 1200));
          if (args.browser === "Arc") throw "macOS didn’t allow it. Import again and choose Allow to read Arc’s passwords.";
          return { passwords: 214, known: 2, cookies: 1830, skipped: 3 };
        default:
          return null;
      }
    },
  },
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
});

function Log() {
  const [, bump] = useState(0);
  useEffect(() => {
    redraw = () => bump((n) => n + 1);
  }, []);
  return <pre id="bridge-log" className="h-24 overflow-auto text-xs text-muted-foreground">{log.join("\n") || "Bridge calls land here."}</pre>;
}

const PAGE = { url: TAB.url, title: TAB.title, origin: SIGNIN.origin, signin: SIGNIN };

function Demo() {
  return (
    <TooltipProvider>
      <div className="flex flex-col gap-6 p-8 pb-32">
        <div className="flex h-11 max-w-4xl items-center justify-end gap-1.5 rounded-lg bg-card px-2">
          <h1 className="flex-1 px-2 text-ui font-medium">Browser vault</h1>
          <VaultButton sessionId="demo" tab={TAB} className="flex h-8 items-center rounded-full bg-foreground/7 hover:bg-foreground/12" />
          <span className="size-8 rounded-full bg-foreground/7" />
        </div>
        <div className="flex flex-wrap items-start gap-6">
          {[600, 340].map((width) => (
            <section key={width} style={{ width }}>
              <h2 className="mb-2 text-ui text-muted-foreground">{width}px</h2>
              <VaultPanel page={PAGE} onOpen={() => undefined} onFill={async () => { log.unshift("fill"); redraw(); }}
                className="h-[27.5rem] overflow-hidden rounded-2xl bg-popover ring-1 ring-foreground/12" />
            </section>
          ))}
        </div>
        <button type="button" className="self-start rounded-lg bg-foreground/7 px-3 py-1 text-ui" onClick={lock}>Mac sleeps</button>
        <div className="max-w-2xl"><PasswordsSettings /></div>
        <Log />
      </div>
      <DemoThemeBar />
    </TooltipProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode><Demo /></React.StrictMode>);
