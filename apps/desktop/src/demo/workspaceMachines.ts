import { Cloud, Laptop, Monitor, Server } from "lucide-react";
import type { Project, ServerInfo } from "@/types/events";

export const devices = [
  { id: "local", name: "Matthieu’s MacBook Pro", icon: Laptop },
  { id: "studio", name: "Mac Studio", icon: Monitor },
  { id: "devbox", name: "Devbox", icon: Server },
] as const;

export const cloudMachine = { id: "cloud", name: "Cloud", icon: Cloud } as const;
export type DeviceId = typeof devices[number]["id"];
export type MachineId = DeviceId | "cloud";

export function createPersonalServers(onChange: (servers: ServerInfo[]) => void) {
  let list: ServerInfo[] = devices.filter(d => d.id !== "local").map(({ id, name }) => ({
    id, name, named: true, url: `ws://${id}.invalid`, ssh: null, on: true,
    status: id === "studio" ? "disconnected" : "connected", wake: id === "studio" ? "Wake Mac Studio" : null,
    stage: null, error: null, fix: null, release: null, beta: false, latest: null, restarting: false,
  }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<void> | undefined;
  const find = (id: string) => list.find(s => s.id === id);
  const cloud = new Map<string, Project>();
  const drafts = new Set<string>();
  async function prepare(requestId: string, project: Project, base: string | null) {
    const server = `cloud-${requestId}`;
    drafts.add(server);
    await new Promise(resolve => setTimeout(resolve, 900));
    if (!drafts.has(server)) throw new Error("Cloud setup cancelled.");
    cloud.set(server, project);
    list = [...list, {
      id: server, name: "Cloud", named: true, url: `ws://${server}.invalid`, ssh: null, on: true,
      status: "connected", wake: null, stage: null, error: null, fix: null, release: null,
      beta: false, latest: null, restarting: false,
    }];
    onChange(list);
    return { server, path: project.path, branch: base?.replace(/^origin\//, "") || "main" };
  }
  function discard(server: string) {
    if (!drafts.delete(server) || !cloud.delete(server)) return;
    list = list.filter(s => s.id !== server);
    onChange(list);
  }
  function update(id: string, status: ServerInfo["status"]) {
    list = list.map(s => s.id === id ? { ...s, status } : s);
    onChange(list);
  }
  function wake(id: string) {
    const server = find(id);
    if (!server?.wake || server.status === "connected") return;
    if (pending) return pending;
    pending = new Promise<void>(resolve => {
      timer = setTimeout(() => {
        pending = undefined;
        update(id, "connected");
        resolve();
      }, 1500);
    });
    update(id, "waking");
    return pending;
  }
  return { get list() { return list; }, find, wake, prepare, discard, cloud,
    retain: (server: string) => drafts.delete(server),
    dispose() { clearTimeout(timer); drafts.clear(); } };
}
