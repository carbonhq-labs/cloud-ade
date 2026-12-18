import { useEffect, useMemo, useState } from "react";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import type { IntegrationsView } from "@/types/events";
import { invoke, LOCAL } from "@/lib/transport";
import { nativeMac, request, useCloudAccount, type Overview, type Workspace } from "@/lib/workspaceCloud";
import { cloudEntries, localEntries, matchBranches, projects, snapshot, withMerges, type Cloud, type Local, type Pull } from "./data";

const installation = "carbon.activity.installation";
const device = readLocalStorage<string>(installation, "") || crypto.randomUUID();
writeLocalStorage(installation, device);
const empty: Local = { projects: [], sessions: [] };
const interval = 600000;
let localRead: { at: number; value: Promise<Local> } | undefined;
const history = new Map<string, { at: number; value: Promise<Pull[]> }>();

function readLocal() {
  if (!localRead || Date.now() - localRead.at > 60000) {
    localRead = { at: Date.now(), value: invoke<Local>("local_activity", {}, LOCAL) };
    localRead.value.catch(() => { localRead = undefined; });
  }
  return localRead.value;
}

async function github(items: ReturnType<typeof projects>["items"], user: string, live: () => boolean) {
  const work = items.filter(p => p.repo);
  const pulls = new Map<string, Pull[]>();
  let partial = false;
  async function next() {
    while (work.length && live()) {
      const { id, repo } = work.shift()!;
      const key = user + ":" + repo;
      let cached = history.get(key);
      if (!cached || Date.now() - cached.at > interval) {
        cached = { at: Date.now(), value: invoke<Pull[]>("activity_pulls", { repo }, LOCAL) };
        history.set(key, cached);
      }
      try {
        const list = await cached.value;
        pulls.set(id, list);
        if (list.length >= 1000) partial = true;
      } catch {
        history.delete(key);
        partial = true;
      }
    }
  }
  await Promise.all([next(), next(), next()]);
  return { pulls, partial };
}

function scopeKey(w: Workspace, user: string) {
  return JSON.stringify([user, w.id, w.plan, w.projects.map(p => [p.id, p.repo, p.archived]), w.members.map(m => m.id)]);
}

export function useActivitySync() {
  const { w, overview } = useCloudAccount(true);
  const user = overview?.user.id;
  const scope = nativeMac && w?.plan && overview?.activityReport && user ? scopeKey(w, user) : "";
  useEffect(() => {
    if (!scope || !user || !w) return;
    let live = true;
    let busy = false;
    const sync = async () => {
      if (!navigator.onLine || busy) return;
      busy = true;
      try {
        const local = await readLocal();
        const { ids, items } = projects(w, local);
        const rows = localEntries(local, ids, user);
        const linked = items.filter(p => !p.id.startsWith("local:") && ids.includes(p.id));
        const { pulls } = await github(linked, user, () => live);
        for (const [id, list] of pulls) rows.push(...matchBranches(local, ids, id, list, user));
        if (live) await request("syncActivity", { workspace: w.id, device, groups: snapshot(rows) });
      } catch {
        if (live) console.warn("Couldn’t sync Activity. Carbon will retry.");
      } finally { busy = false; }
    };
    void sync();
    const timer = setInterval(sync, interval);
    window.addEventListener("online", sync);
    return () => { live = false; clearInterval(timer); window.removeEventListener("online", sync); };
  }, [scope]);
}

export function useActivity(w: Workspace, overview: Overview) {
  const [local, setLocal] = useState<Local>();
  const [login, setLogin] = useState<string>();
  const [remoteData, setCloud] = useState<{ scope: string; data: Cloud }>();
  const [pulls, setPulls] = useState(new Map<string, Pull[]>());
  const [errors, setErrors] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const user = overview.user.id;
  const scope = scopeKey(w, user);
  const cloud = remoteData?.scope === scope ? remoteData.data : undefined;
  useEffect(() => {
    let live = true;
    setErrors([]);
    setLoading(true);
    function fail(label: string) { if (live) setErrors(previous => [...previous, label]); }
    const remote = overview.activityReport ? request<Cloud>("activityReport", { workspace: w.id })
      .then(data => { if (live) setCloud({ scope, data }); }, () => { if (live) setCloud(undefined); fail("Cloud"); }) : Promise.resolve();
    const read = readLocal().catch(() => { fail("Local"); return undefined; }).then(async data => {
      if (!live) return;
      setLocal(data);
      const { items } = projects(w, data ?? empty);
      if (items.some(item => item.repo)) {
        void invoke<IntegrationsView>("get_integrations", {}, LOCAL).then(
          data => { if (live) setLogin(data?.github?.userId); }, () => {});
      }
      const result = await github(items, user, () => live);
      if (live) setPulls(result.pulls);
      if (result.partial) fail("GitHub");
    });
    Promise.all([remote, read]).finally(() => { if (live) setLoading(false); });
    const timer = setTimeout(() => setVersion(v => v + 1), interval);
    return () => { live = false; clearTimeout(timer); };
  }, [scope, version, overview.activityReport]);

  const result = useMemo(() => {
    const { items, ids } = projects(w, local ?? empty);
    const rows = localEntries(local ?? empty, ids, user);
    if (cloud) rows.push(...cloudEntries(w, overview.user, cloud, local ? device : ""));
    const visible = new Map(items.flatMap(({ id }) => pulls.has(id) ? [[id, pulls.get(id)!] as const] : []));
    for (const [id, list] of visible) rows.push(...matchBranches(local ?? empty, ids, id, list, user));
    if (rows.some(e => e.project === "none")) items.push({ id: "none", name: "No project" });
    if (rows.some(e => e.project === "other")) items.push({ id: "other", name: "Other local projects" });
    return { items, entries: withMerges(rows, visible, login ? { member: user, login } : undefined) };
  }, [w, local, cloud, pulls, user, login]);
  return { ...result, loading, errors, retry: () => { localRead = undefined; history.clear(); setVersion(v => v + 1); } };
}
