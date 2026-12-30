import type { AnalyticsLevel } from "@/types/events";

export const LEVEL_KEY = "carbon.analytics.webClientLevel";

export type AnalyticsPreference = { level: AnalyticsLevel; locked: boolean };

export function webAnalyticsLevel(): AnalyticsLevel {
  try {
    const saved = localStorage.getItem(LEVEL_KEY);
    if (saved === null || saved === "full") return "full";
    return saved === "minimal" ? "minimal" : "off";
  } catch {
    return "off";
  }
}
