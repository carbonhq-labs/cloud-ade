import "streamdown/styles.css";
import { command as respond } from "./fixture";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { changes, fileChange, origin } from "./handoff/changes";

mockWindows("main");
Object.assign(Reflect.get(window, "__TAURI_INTERNALS__"), {
  convertFileSrc: (path: string) => path.startsWith("/src/demo/crew/handoff/") || path.startsWith("data:image/") ? path : "",
});
mockIPC((command, payload) => {
  const cmd = command === "server_invoke" && payload && "cmd" in payload ? String(payload.cmd) : command;
  const args = payload && "args" in payload ? payload.args : payload;
  if (cmd === "canvas_thumbnail") {
    const svg = document.querySelector("#flow-thumbnail svg");
    return svg && "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  }
  if (cmd === "save_html_artifact" && args && typeof args === "object" && "html" in args) {
    const link = document.createElement("a");
    link.download = "title" in args && args.title === "Connection check" ? "connection-check.html" : "viewer-checks.html";
    link.href = "data:text/html;charset=utf-8," + encodeURIComponent(String(args.html));
    link.click();
    return null;
  }
  if (cmd === "log_branch_commits" || cmd === "log_commits") return [];
  if (args && typeof args === "object" && "cwd" in args && args.cwd === origin.cwd) {
    if (cmd === "head_tree") return changes.base;
    if (cmd === "changes_since") return changes;
    if (cmd === "file_change" && "path" in args) return fileChange(String(args.path));
  }
  if (cmd === "terminal_open" && args && typeof args === "object" && "id" in args) return [{ id: args.id, number: 1 }];
  if (cmd === "terminal_read") {
    const data = "This preview doesn't run shell commands.\r\n";
    return { start: 0, end: data.length, data: btoa(data), exited: true };
  }
  if (cmd === "simulator_state") return { unsupported: "The simulator is available in the desktop app." };
  if (["browser_tabs", "browser_history", "browser_downloads", "list_local_servers", "atom_memory", "simulator_apps", "simulator_bases"].includes(cmd)) return [];
  const answer = respond(cmd, (args ?? {}) as Record<string, unknown>);
  return structuredClone(answer);
}, { shouldMockEvents: true });
void import("./Workspace").then(({ default: Workspace }) => {
  createRoot(document.getElementById("root")!).render(createElement(Workspace));
});
