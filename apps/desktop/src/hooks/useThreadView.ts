import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { readLocalStorage, writeLocalStorage, useLocalStorage } from "@/hooks/useLocalStorage";
import { organization, organizationChanged, THREAD_FOLDERS_KEY } from "@/lib/taskOptions";
import { channel } from "@/lib/channel";
import { DEFAULT_IDLE_DAYS, type ThreadGrouping } from "@/lib/sessionGroups";
import type { SessionIndexItem, SessionStatus } from "@/types/events";

const idleKey = "carbon.threads.idleDays";
export const idleIntervals = [0, 1, DEFAULT_IDLE_DAYS, 7, 14, 30];
const stored = readLocalStorage(idleKey, DEFAULT_IDLE_DAYS);
let interval: number = idleIntervals.includes(stored) ? stored : DEFAULT_IDLE_DAYS;
const changed = channel<void>();

export function setIdleDays(days: number) {
  if (!idleIntervals.includes(days)) return;
  interval = days;
  writeLocalStorage(idleKey, days);
  changed.emit();
}

export function useIdleDays() {
  return useSyncExternalStore(changed.subscribe, () => interval, () => DEFAULT_IDLE_DAYS);
}

type GroupBy = ThreadGrouping["groupBy"];
export type Density = "Detailed" | "Compact";
export const threadFilters = ["All", "Unread", "Working", "Waiting for you", "Pinned"] as const;
export type ThreadFilter = (typeof threadFilters)[number];

export function matchesThread(filter: ThreadFilter, item: Pick<SessionIndexItem, "pinned">, status: SessionStatus, asking: boolean) {
  switch (filter) {
    case "Unread": return status === "completed";
    case "Working": return status === "in_progress" && !asking;
    case "Waiting for you": return asking;
    case "Pinned": return item.pinned;
    default: return true;
  }
}

export function useThreadView(initial: GroupBy = "None", key = "carbon.threads") {
  const [groupBy, setGroupBy] = useLocalStorage<GroupBy>(key + ".groupBy", initial);
  const [density, setDensity] = useLocalStorage<Density>(key + ".density", "Detailed");
  const [filter, setFilter] = useState<ThreadFilter>("All");
  const [created, setCreated] = useLocalStorage<string[]>(THREAD_FOLDERS_KEY, []);
  const [labels, setLabels] = useState(organization);
  useEffect(() => organizationChanged.subscribe(() => setLabels(organization())), []);
  const folders = useMemo(() => [...new Set([...created, ...Object.values(labels).flatMap(l => l.folders)])], [created, labels]);
  const idleDays = useIdleDays();
  const grouping = useMemo<ThreadGrouping>(() => ({ groupBy, labels, folders, idleDays }), [groupBy, labels, folders, idleDays]);
  return {
    grouping, setGroupBy, density, setDensity, filter, setFilter,
    createFolder: (name: string) => {
      setCreated(list => list.includes(name) ? list : [...list, name]);
      setGroupBy("Folders");
    },
  };
}

export type ThreadView = ReturnType<typeof useThreadView>;
