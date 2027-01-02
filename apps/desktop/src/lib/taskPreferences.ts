import { useSyncExternalStore } from "react";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { channel } from "./channel";

export type MidTurn = "steer" | "queue" | "newline";
export const engines = {
  Google: "https://www.google.com/search?q=",
  DuckDuckGo: "https://duckduckgo.com/?q=",
  Bing: "https://www.bing.com/search?q=",
  Brave: "https://search.brave.com/search?q=",
};
type LinkTarget = "pane" | "system";
export type TaskPreferences = {
  enter: MidTurn;
  queueKey: MidTurn;
  altEnter: MidTurn;
  desktop: boolean;
  inApp: boolean;
  completed: boolean;
  asking: boolean;
  /// A mention, a comment, a share or an issue update from someone else in the workspace.
  teammates: boolean;
  local: boolean;
  remote: boolean;
  preview: boolean;
  sound: boolean;
  hiddenPages: string[];
  reuseTabs: "default" | "always" | "never";
  prLinks: LinkTarget;
  previewLinks: LinkTarget;
  externalLinks: LinkTarget;
  engine: keyof typeof engines;
  menuBar: boolean;
  menuWorkspace: string;
  menuItem: "icon" | "running" | "waiting";
};

const key = "carbon.taskPreferences";
export const defaults: TaskPreferences = {
  reuseTabs: "default",
  prLinks: "pane", previewLinks: "pane", externalLinks: "pane", engine: "Google",
  menuBar: false, menuWorkspace: "", menuItem: "icon",
  hiddenPages: [], enter: "steer", queueKey: "queue", altEnter: "newline", desktop: true, inApp: true,
  completed: true, asking: true, teammates: true, local: true, remote: true, preview: true, sound: true,
};
let current = { ...defaults, ...readLocalStorage<Partial<TaskPreferences>>(key, {}) };
const changes = channel<void>();
export const taskPreferences = () => current;
export const useTaskPreferences = () => useSyncExternalStore(changes.subscribe, taskPreferences);
export function setTaskPreferences(change: Partial<TaskPreferences>) {
  current = { ...current, ...change };
  writeLocalStorage(key, current);
  changes.emit();
}
