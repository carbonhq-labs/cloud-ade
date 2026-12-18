import { createContext, useContext } from "react";
import { trackSetting } from "@/lib/analytics";

type Value = string | number | boolean;

/// Set by `SettingRow` for the controls inside it, so a switch or a picker
/// reports `setting_changed` without each row wiring it. Null outside a row,
/// where the same controls stay silent.
export const SettingReport = createContext<((value?: Value) => void) | null>(null);

export const useSettingReport = () => useContext(SettingReport);

/// The row's label as a setting name: our own copy, lowercased to an
/// identifier.
export function settingName(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64);
}

/// A reporter for one row.
export const settingReporter = (label: string) => (value?: Value) => trackSetting(settingName(label), value);

/// A picked value worth sending: a yes/no, a number, or a word that reads as a
/// fixed choice (`dark`, `never`, `auto-pick`). Ids, model names and anything
/// else with a digit, a capital or a space is dropped, since a picker can list
/// the reader's own projects, devices or workspaces.
export function fixedChoice(value: unknown): Value | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && /^[a-z][a-z_-]{0,23}$/.test(value)) return value;
  return undefined;
}
