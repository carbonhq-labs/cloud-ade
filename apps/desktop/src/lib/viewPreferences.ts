import { useSyncExternalStore } from "react";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { channel } from "./channel";

function preference<T>(key: string, initial: T, valid: (value: T) => boolean) {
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
  function usePreference() {
    return [useSyncExternalStore(events.subscribe, get), set] as const;
  }
  return Object.assign(usePreference, { get, restore: (value: unknown) => set(value as T), subscribe: events.subscribe });
}

export const useDiffView = preference<"unified" | "split">("ade.diffStyle", "unified", v => v === "split" || v === "unified");
export const useMarkdownView = preference<"rich" | "source" | "preview">("carbon.pageView", "rich", v => ["rich", "source", "preview"].includes(v));
export const useBackdrop = preference<"motion" | "still" | "off" | "dither" | "blur">("carbon.home.effect", "dither", v => ["motion", "still", "off", "dither", "blur"].includes(v));
export const useIntensity = preference<number>("carbon.home.intensity", 15, v => Number.isInteger(v) && v >= 1 && v <= 50);

export const useDiffColors = preference<"standard" | "accessible">("carbon.diffColors", "standard",
  v => v === "standard" || v === "accessible");
export const useDiffMarkdown = preference<"preview" | "source">("carbon.diffMarkdown", "preview",
  v => v === "preview" || v === "source");
export const useChatSize = preference<number>("carbon.chatSize", 0, v => [-2, 0, 2, 4, 6].includes(v));

export const categories = ["Tests", "Database", "Generated"] as const;
export type Category = typeof categories[number];
export const useHiddenFiles = preference<Category[]>("carbon.hiddenFiles", [...categories],
  value => Array.isArray(value) && value.every(item => categories.includes(item)));

const patterns: Record<Category, RegExp> = {
  Tests: /(?:^|\/)(?:__tests__|tests?|specs?|fixtures)(?:\/|\.)|[._-](?:test|spec)s?\.|(?:^|\/)test_|Test\.java$/i,
  Database: /(?:^|\/)(?:db|database|migrations?|prisma)\/|\.(?:sql|sqlite|prisma)$/i,
  Generated: /(?:^|\/)(?:__generated__|generated|dist|build|vendor|node_modules)\/|\.(?:generated|gen|min)\.|\.(?:lock|map|pb\.go)$|(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|go\.sum)$/i,
};

export function hiddenFile(path: string, selected: readonly Category[]) {
  return selected.some(category => patterns[category].test(path));
}

export function applyChatSize() {
  document.documentElement.style.setProperty("--chat-offset", useChatSize.get() + "px");
}
useChatSize.subscribe(applyChatSize);
