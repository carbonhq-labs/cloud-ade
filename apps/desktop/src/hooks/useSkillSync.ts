import { useEffect, useSyncExternalStore } from "react";
import { channel } from "@/lib/channel";
import { remoteServers, useServers } from "@/lib/servers";
import { invoke, LOCAL } from "@/lib/transport";
import { serverSkills, skippedSkills, syncPair, type SkillPeer } from "@/lib/skillSync";
import { request, useCloudAccount } from "@/lib/workspaceCloud";
import { readLocalStorage, writeLocalStorage } from "./useLocalStorage";

const preference = "carbon.syncSkills";
const changed = channel<void>();
export const skillsChanged = channel<void>();
export const syncRequested = channel<void>();
let status = { enabled: readLocalStorage(preference, true), busy: false, error: "" };
function update(patch: Partial<typeof status>) {
  status = { ...status, ...patch };
  changed.emit();
}

export function useSkillSyncStatus() {
  const snapshot = useSyncExternalStore(changed.subscribe, () => status);
  return { ...snapshot, setEnabled(enabled: boolean) {
    writeLocalStorage(preference, enabled);
    update({ enabled, error: "" });
  } };
}

const server = (id: string) => serverSkills(req => invoke("skill_sync", { request: req }, id));
const local = server(LOCAL);
let running = Promise.resolve();
const uploading = new Map<string, Promise<void>>();

export function pendingCloudSkills(workspace: string) {
  return uploading.get(workspace);
}

export function pendingSkillSync() {
  return running;
}

export function useSkillSync() {
  const enabled = useSyncExternalStore(changed.subscribe, () => status.enabled);
  const ids = JSON.stringify(useServers().filter(s => s.status === "connected" && !s.id.startsWith("cloud-")
    && !s.url.startsWith("cloud://")).map(s => s.id));
  const { overview } = useCloudAccount();
  const owner = overview?.user.id;
  const spaces = JSON.stringify(overview?.skillSync ? overview.workspaces.filter(w => w.plan).map(w => w.id) : []);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let live = true;
    let queued = false;
    const active = () => live && enabled === status.enabled;
    async function sync() {
      queued = false;
      if (!active()) return;
      const errors: string[] = [];
      update({ busy: true });
      async function pair(id: string, label: string, peer: SkillPeer) {
        const key = "carbon.skills.base." + id;
        try {
          const { pulled, errors: skipped, tooLarge } = await syncPair(local, peer, readLocalStorage(key, {}),
            versions => writeLocalStorage(key, versions), active);
          if (pulled) skillsChanged.emit();
          if (skipped.length) errors.push(skippedSkills(label, skipped, tooLarge));
        } catch (error) {
          errors.push(`${label} — ${String(error)}`);
        }
      }
      try {
        for (const workspace of JSON.parse(spaces) as string[]) {
          if (!active()) return;
          async function cloud<T>(operation: object) {
            const { ticket } = await request<{ ticket: string }>("onboarding/setup", { workspace, models: true });
            if (!active()) throw Error("Account or sync setting changed.");
            return request<T>("skills", { models: { op: "skills", owner, workspace, request: operation } }, ticket);
          }
          if (!enabled) {
            try { await cloud({ op: "pause" }); }
            catch { errors.push("Couldn’t pause Cloud sync. Carbon will retry."); }
          } else {
            const transfer = pair(`cloud.${owner}.${workspace}`, "Carbon Cloud", {
              list: () => cloud({ op: "list" }),
              read: keys => cloud({ op: "read", keys }),
              apply: changes => cloud({ op: "apply", changes }),
            });
            uploading.set(workspace, transfer);
            await transfer.finally(() => uploading.delete(workspace));
          }
        }
        if (enabled) for (const id of JSON.parse(ids) as string[]) {
          if (!active()) return;
          const machine = remoteServers().find(s => s.id === id && s.status === "connected");
          if (machine) await pair(id, machine.name, server(id));
        }
      } finally {
        if (live) update({ busy: false, error: errors.join(" · ") });
      }
    }
    function schedule() {
      if (queued) return;
      queued = true;
      running = running.then(sync).catch(error => update({ busy: false, error: String(error) }));
    }
    if (spaces === "[]" && ids === "[]") {
      update({ busy: false, error: "" });
      return;
    }
    schedule();
    const timer = setInterval(() => { if (enabled || status.error) schedule(); }, 30_000);
    const off = syncRequested.subscribe(schedule);
    return () => { live = false; clearInterval(timer); off(); };
  }, [enabled, ids, owner, spaces]);
}
