import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { isUnsetModel, usableFxModel } from "@/lib/model";
import type { Model, ModelId } from "@/types/events";

/// fx's model list per provider, kept in local storage so a switch to a
/// provider visited before shows its shortlist instantly — the same way a
/// starred list is a fact the reader carries. Gateway's 247 come back from a
/// ~2s probe, so without this every switch to it blanks the shortlist while it
/// reloads; with it the cached rows are on screen at once and the probe just
/// refreshes them.
const FX_MODELS_KEY = "ade.fxModels";

export function readFxModelCache(): Record<string, Model[]> {
  return readLocalStorage<Record<string, Model[]>>(FX_MODELS_KEY, {});
}

/// Stores fx's freshly-read list under its own provider (read off the rows, all
/// of which share it), leaving every other provider's cache untouched.
export function cacheFxModels(list: Model[]): void {
  const provider = list[0]?.provider;
  if (!provider) return;
  writeLocalStorage(FX_MODELS_KEY, { ...readFxModelCache(), [provider]: list });
}

/// The reader's last-picked fx model per provider, so switching providers
/// restores the model that provider was left on rather than dropping to "let fx
/// decide". A provider never picked in has no entry — the honest "nothing to
/// restore" — and falls to the unset sentinel.
const FX_PICK_KEY = "ade.fxModelPick";

export function readFxPicks(): Record<string, ModelId> {
  return readLocalStorage<Record<string, ModelId>>(FX_PICK_KEY, {});
}

export function recordFxPick(provider: string | undefined, id: ModelId): void {
  if (!provider || isUnsetModel(id)) return;
  writeLocalStorage(FX_PICK_KEY, { ...readFxPicks(), [provider]: id });
}

/// [`usableFxModel`] with the reader's stored picks read for it.
export const repairFxModel = (list: Model[], picked: ModelId): ModelId =>
  usableFxModel(list, picked, readFxPicks());
