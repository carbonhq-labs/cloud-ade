import { useSyncExternalStore } from "react";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { channel } from "./channel";

function preference<T extends string | number>(key: string, initial: T, valid: (value: T) => boolean) {
  const events = channel<void>();
  const stored = readLocalStorage(key, initial);
  let current = valid(stored) ? stored : initial;
  const get = () => current;
  function set(value: T) {
    if (!valid(value) || current === value) return;
    current = value;
    writeLocalStorage(key, value);
    events.emit();
  }
  return function usePreference() {
    return [useSyncExternalStore(events.subscribe, get), set] as const;
  };
}

export const useDiffView = preference<"unified" | "split">("ade.diffStyle", "split", v => v === "split" || v === "unified");
export const useMarkdownView = preference<"rich" | "source" | "preview">("carbon.pageView", "rich", v => ["rich", "source", "preview"].includes(v));
export const useBackdrop = preference<"motion" | "still" | "off">("carbon.home.effect", "motion", v => ["motion", "still", "off"].includes(v));
export const useIntensity = preference<number>("carbon.home.intensity", 15, v => Number.isInteger(v) && v >= 1 && v <= 50);
