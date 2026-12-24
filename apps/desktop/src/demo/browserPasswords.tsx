import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";

import SigninNotice from "@/components/browser/SigninNotice";
import SecretRequest from "@/components/chat/SecretRequest";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import type { SavedLogin, Signin } from "@/lib/passwords";
import "../App.css";

/// The rows under the address and the card in the chat where a saved login is
/// offered. The vault itself is `browserVault.tsx`. The bridge is stubbed and
/// logs each call. No password exists anywhere on it.
const SITE = "https://github.com";
const login = (id: string, username: string, rest: Partial<SavedLogin> = {}): SavedLogin => ({
  id, origin: SITE, username, provider: null, hasCode: false, url: "", title: "", icon: "",
  agents: "ask", used: 0, agentUsed: 0, created: 0, edited: 0, ...rest,
});
const ada = login("1", "ada@example.com", { hasCode: true });
const work = login("2", "ada-work-account-with-a-long-name@analytical-engines.example.com");
const google = login("3", "ada@example.com", { provider: "Google" });

const offer = (rest: Partial<NonNullable<Signin["offer"]>>) => ({ id: "offer", origin: SITE, username: "ada@example.com", replaces: null, provider: null, ...rest });
const signin = (tab: number, rest: Partial<Signin>): Signin => ({
  sessionId: "demo", tab, origin: SITE, page: 1, fields: "password", logins: [], offer: null, ...rest,
});
const TABS: { label: string; width: number; signin: Signin }[] = [
  { label: "Save, 512px", width: 512, signin: signin(1, { offer: offer({}) }) },
  { label: "Save with no username seen, 320px", width: 320, signin: signin(2, { offer: offer({ username: "" }) }) },
  { label: "Update, 512px", width: 512, signin: signin(3, { offer: offer({ replaces: { id: "1", edited: 1 } }) }) },
  { label: "Signed in with Google, 512px", width: 512, signin: signin(4, { offer: offer({ provider: "Google", username: "" }) }) },
  { label: "Fill one, 512px", width: 512, signin: signin(5, { logins: [ada] }) },
  { label: "Fill, two accounts, 320px", width: 320, signin: signin(6, { logins: [ada, work] }) },
  { label: "Fill a code, 512px", width: 512, signin: signin(7, { fields: "code", logins: [ada] }) },
  { label: "A service used here before, 512px", width: 512, signin: signin(8, { fields: "name", logins: [google] }) },
];

const callbacks = new Map<number, (event: unknown) => void>();
const log: string[] = [];
let redraw = () => {};
let next = 1;
Object.assign(window, {
  __TAURI_INTERNALS__: {
    transformCallback: (cb: (event: unknown) => void) => (callbacks.set(next, cb), next++),
    invoke: async (cmd: string, args: Record<string, unknown>) => {
      if (cmd.startsWith("browser_")) {
        log.unshift(`${cmd} ${JSON.stringify(args)}`);
        redraw();
      }
      switch (cmd) {
        case "plugin:event|listen":
          if (args.event === "browser_signin") {
            const send = callbacks.get(args.handler as number);
            setTimeout(() => TABS.forEach((tab) => send?.({ event: "browser_signin", id: 0, payload: tab.signin })));
          }
          return args.handler;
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
  return <pre id="bridge-log" className="max-h-32 overflow-auto text-xs text-muted-foreground">{log.join("\n") || "Bridge calls land here."}</pre>;
}

function Demo() {
  return (
    <TooltipProvider>
      <div className="flex flex-col gap-8 p-10 pb-24">
        <h1 className="text-lg font-medium">Browser passwords</h1>
        <Log />
        <div className="flex flex-wrap items-start gap-8">
          {TABS.map(({ label, width, signin: { tab } }) => (
            <section key={tab} className="flex flex-col gap-2" style={{ width }}>
              <h2 className="flex h-7 items-center justify-between text-ui text-muted-foreground">{label}</h2>
              <div className="overflow-hidden rounded-lg border border-border">
                <SigninNotice tab={tab} />
                <div className="h-16 bg-background" />
              </div>
            </section>
          ))}
        </div>
        <div className="max-w-2xl">
          <SecretRequest
            autoFocus={false}
            request={{
              id: "s", agent: "Claude Code", purpose: "Sign in to GitHub to check the release settings.",
              fields: [{ id: "USERNAME", label: "Username" }, { id: "PASSWORD", label: "Password" }],
              target: { kind: "browser", origin: SITE, fields: [{ id: "USERNAME", selector: "#login_field" }, { id: "PASSWORD", selector: "#password" }], submit: { selector: "input[type=submit]", label: "Sign in" } },
              expiresAt: Date.now() + 600_000, status: "pending", keepFile: false,
              saved: [ada, work].map(({ id, username }) => ({ id, label: `Use saved password for ${username}` })),
            }}
            onSubmit={(values) => { log.unshift(`card ${JSON.stringify(values)}`); redraw(); }}
            onDeny={() => undefined}
          />
        </div>
      </div>
      <DemoThemeBar />
    </TooltipProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode><Demo /></React.StrictMode>);
