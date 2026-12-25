import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { useState } from "react";
import ReactDOM from "react-dom/client";

import code from "@/demo/pairPhone/code.svg?raw";
import type { RemoteAccess } from "@/types/events";
import "../App.css";
import "@/components/settings/settings.css";

/// Where Remote access starts, and how turning it on or drawing the code ends.
const STATES = {
  off: "Off",
  starting: "Starting",
  ready: "Ready",
  failed: "Failed",
  reconnecting: "Reconnecting",
  refused: "Turning on refused",
  nocode: "No code",
  down: "Server down",
  lost: "Connection lost",
  standalone: "Standalone server",
} as const;
type State = keyof typeof STATES;

const ADDRESS = "wss://mbp-4c1e.opentunnel.xyz";
const WHY = "Could not reach the relay: the connection timed out.";
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const asked = new URLSearchParams(location.search).get("state") ?? "";
let state: State = asked in STATES ? (asked as State) : "off";
let remote: RemoteAccess;
let connected = true;
let dropped = false;

function enter(next: State) {
  state = next;
  dropped = false;
  remote = {
    on: !["off", "refused"].includes(next),
    address: ["ready", "reconnecting", "nocode", "lost"].includes(next) ? ADDRESS : null,
    error: next === "failed" ? WHY : next === "reconnecting" ? "Reconnecting to the relay: connection reset" : null,
  };
  void emit("remote_access_changed", remote);
  connected = true;
  void emit("local_server_changed", localServer());
}

/// Drops this machine's server, or brings it back, under an open dialog.
function drop() {
  connected = !connected;
  void emit("local_server_changed", localServer());
}

const announce = (next: RemoteAccess) => {
  remote = next;
  void emit("remote_access_changed", next);
};

const localServer = () => ({ ...local, status: connected ? "connected" : "disconnected" });

const local = {
  id: "local", name: "This Mac", named: true, url: "ws://127.0.0.1:7317", ssh: null, on: true, status: "connected", stage: null,
  error: null, fix: null, release: "0.14.5", beta: false, latest: null, restarting: false, wake: null,
};

mockIPC(
  async (command, payload) => {
    const request = payload as { cmd: string; args: Record<string, unknown> };
    const { cmd, args } = command === "server_invoke" ? request : { cmd: command, args: (payload ?? {}) as Record<string, unknown> };
    switch (cmd) {
      case "local_server": return localServer();
      case "list_servers": return [{ ...local, id: "vps", name: "vps", ssh: "ssh root@203.0.113.7" }];
      case "local_machine_name": return "Sam's MacBook Pro";
      case "get_remote_access":
        if (state === "standalone") throw "unknown command get_remote_access";
        if (state === "down") throw "The server on this Mac is not running.";
        return remote;
      case "set_remote_access":
        await later(150);
        if (state === "refused") throw "Couldn't save the setting: the disk is full.";
        announce({ on: !!args.on, address: null, error: null });
        if (args.on && state !== "starting") {
          void later(1600).then(() => {
            if (remote.on) announce(state === "failed" ? { on: true, address: null, error: WHY } : { on: true, address: ADDRESS, error: null });
          });
        }
        return remote;
      case "remote_access_token": return "9f2c1d7a5be04e6c8d3f7a1b2c4e6f8091a2b3c4d5e6f708192a3b4c5d6e7f80";
      case "remote_access_qr":
        await later(200);
        // The code is up for two seconds, then the connection drops for three.
        if (state === "lost" && !dropped) {
          dropped = true;
          void later(2000).then(drop).then(() => later(3000)).then(drop);
        }
        if (state === "nocode") throw "Remote access has no address yet";
        return code;
      default: return null;
    }
  },
  { shouldMockEvents: true },
);
enter(state);

// After the mock: the app's modules reach for Tauri as they load.
const [{ default: DevicesSettings }, { TooltipProvider }, { Button }, { default: DemoThemeBar }] = await Promise.all([
  import("@/components/settings/DevicesSettings"),
  import("@/components/ui/tooltip"),
  import("@/components/ui/button"),
  import("@/demo/ThemeBar"),
]);

function Demo() {
  const [picked, setPicked] = useState(state);
  return (
    <TooltipProvider>
      <DemoThemeBar />
      <div className="flex flex-wrap gap-1.5 border-b border-border px-6 py-2.5">
        {(Object.keys(STATES) as State[]).map((id) => (
          <Button
            key={id}
            size="sm"
            variant={picked === id ? "secondary" : "ghost"}
            onClick={() => {
              enter(id);
              setPicked(id);
            }}
          >
            {STATES[id]}
          </Button>
        ))}
      </div>
      {/* Room to scroll the last row clear of the theme bar in a small window. */}
      <main className="settings-page" style={{ paddingBottom: 260 }}>
        <header className="settings-heading"><h1>Devices</h1></header>
        <div className="settings-body"><DevicesSettings key={picked} /></div>
      </main>
    </TooltipProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Demo />);
