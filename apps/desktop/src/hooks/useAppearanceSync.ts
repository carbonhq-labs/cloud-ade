import { useEffect, useSyncExternalStore } from "react";
import { channel } from "@/lib/channel";
import { coerceFontSizes, setFontSize, sizeStore } from "@/lib/fontSize";
import { cleanCopies } from "@/lib/palettes";
import { coerceTheme } from "@/lib/theme";
import { useBackdrop, useChatSize, useDiffColors, useDiffMarkdown, useDiffView, useHiddenFiles, useIntensity, useMarkdownView } from "@/lib/viewPreferences";
import { accountImage, changeWallpaper, loadWallpaper, wallpaperStore } from "@/lib/wallpapers";
import { request } from "@/lib/workspaceCloud";
import { readLocalStorage, writeLocalStorage } from "./useLocalStorage";
import { setPalette, themeStore } from "./useTheme";

const fields = {
  effect: useBackdrop, intensity: useIntensity, chat: useChatSize,
  layout: useDiffView, colors: useDiffColors, markdown: useDiffMarkdown, hidden: useHiddenFiles, page: useMarkdownView,
};

function snapshot() {
  const { name, mode, copies, custom } = themeStore.get();
  return { name, mode, copies, custom, sizes: sizeStore.get(),
    ...Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.get()])) };
}
type Preferences = ReturnType<typeof snapshot> & Record<string, unknown>;
type Remote = { preferences: Preferences | null; revision: number; active: string | null };

function apply(p: Preferences) {
  setPalette({ name: coerceTheme(p.name), mode: p.mode === "light" || p.mode === "dark" ? p.mode : "system",
    custom: p.custom === true, copies: cleanCopies(p.copies) });
  const sizes = coerceFontSizes(p.sizes);
  setFontSize("ui", sizes.ui);
  setFontSize("code", sizes.code);
  for (const [key, field] of Object.entries(fields)) field.restore(p[key]);
}

const changed = channel<void>();
let status = { owner: "", enabled: false, error: "" };
function update(next: typeof status) {
  status = next;
  changed.emit();
}

export function useSyncStatus() {
  const state = useSyncExternalStore(changed.subscribe, () => status);
  return { ...state, enable(enabled: boolean) {
    if (!enabled) writeLocalStorage("carbon.pendingAppearance." + state.owner, {});
    writeLocalStorage("carbon.sync." + state.owner, enabled);
    update({ ...state, enabled, error: "" });
  } };
}

export function AppearanceSync({ owner }: { owner: string }) {
  const state = useSyncStatus();
  useEffect(() => {
    const previous = readLocalStorage("carbon.appearanceOwner", "");
    if (previous !== owner) {
      writeLocalStorage("carbon.appearanceCache." + previous, snapshot());
      const guest = readLocalStorage<Preferences | null>("carbon.appearanceCache.", null);
      const cached = readLocalStorage<Preferences | null>("carbon.appearanceCache." + owner, guest);
      if (cached) apply(cached);
      writeLocalStorage("carbon.appearanceOwner", owner);
    }
    const enabled = !!owner && readLocalStorage("carbon.sync." + owner, true) === true;
    let live = true;
    update({ owner, enabled: false, error: "" });
    void loadWallpaper(owner).catch(() => {
      if (live) update({ owner, enabled: false, error: "Couldn’t load the wallpaper on this device." });
    }).then(() => {
      if (live && enabled) update({ owner, enabled, error: status.error });
    });
    return () => { live = false; };
  }, [owner]);
  useEffect(() => {
    if (!owner || owner !== state.owner || !state.enabled) return;
    return startSync(owner);
  }, [owner, state.owner, state.enabled]);
  return null;
}

export function startSync(owner: string) {
  let live = true;
  let applying = false;
  let busy = false;
  let timer: number;
  let previous: Preferences = snapshot();
  const key = "carbon.pendingAppearance." + owner;
  const pending = readLocalStorage<Record<string, unknown>>(key, {});
  let lastImage = wallpaperStore.get();
  let lastRevision = -1;

  function schedule(delay = 350) {
    clearTimeout(timer);
    timer = window.setTimeout(sync, delay);
  }
  // Queue only changed fields so another device’s unrelated edits survive the next write.
  function edited() {
    if (applying || !live) return;
    const next: Preferences = snapshot();
    for (const key of Object.keys(next)) {
      if (JSON.stringify(previous[key]) !== JSON.stringify(next[key])) pending[key] = next[key];
    }
    previous = next;
    const image = wallpaperStore.get();
    if (image !== lastImage) {
      if (image && !image.id) delete pending.active;
      else pending.active = image?.id ?? null;
    }
    lastImage = image;
    writeLocalStorage(key, pending);
    schedule();
  }
  async function sync() {
    if (busy || !live) return;
    busy = true;
    try {
      const remote = await request<Remote>("appearance", { owner, op: "read" });
      if (!live) return;
      const patch = { ...pending };
      const { active = remote.active, ...values } = patch;
      const preferences = { ...(remote.preferences ?? previous), ...values } as Preferences;
      const dirty = !remote.preferences || Object.keys(patch).length > 0;
      if (dirty) {
        const saved = await request<{ revision: number }>("appearance",
          { owner, op: "write", revision: remote.revision, preferences, active });
        if (!live) return;
        remote.revision = saved.revision;
        for (const [field, value] of Object.entries(patch)) {
          if (pending[field] === value) delete pending[field];
        }
        writeLocalStorage(key, pending);
      }
      if (remote.revision !== lastRevision) {
        applying = true;
        apply({ ...preferences, ...pending });
        previous = snapshot();
        applying = false;
        const before = wallpaperStore.get();
        if ((!before || before.id) && (before?.id ?? null) !== active && !("active" in pending)) {
          const image = typeof active === "string" ? await accountImage(owner, active) : null;
          if (!live || before !== wallpaperStore.get()) return;
          lastImage = image;
          await changeWallpaper(owner, image);
        }
        lastRevision = remote.revision;
      }
      if (live && status.error) update({ ...status, error: "" });
    } catch (error) {
      if (live && (error as { status?: number }).status === 400 && "active" in pending) {
        delete pending.active;
        writeLocalStorage(key, pending);
        lastRevision = -1;
      }
      if (live) update({ ...status, error: error instanceof Error ? error.message : "Couldn’t sync appearance." });
    } finally {
      applying = false;
      busy = false;
      if (live) schedule(status.error ? 15000 : Object.keys(pending).length ? 350 : 30000);
    }
  }
  const subscriptions = [themeStore, sizeStore, wallpaperStore, ...Object.values(fields)].map(field => field.subscribe(edited));
  void sync();
  window.addEventListener("focus", sync);
  return () => {
    live = false;
    clearTimeout(timer);
    subscriptions.forEach(stop => stop());
    window.removeEventListener("focus", sync);
  };
}
