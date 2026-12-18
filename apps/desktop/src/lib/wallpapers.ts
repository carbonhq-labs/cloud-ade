import { useSyncExternalStore } from "react";
import { channel } from "./channel";
import { request } from "./workspaceCloud";

type Wallpaper = { image: string; id: string | null };
const changed = channel<void>();
let current: Wallpaper | null = null;
let scope = "";
let version = 0;

export function useWallpaper() {
  return useSyncExternalStore(changed.subscribe, () => current);
}

export async function accountImage(owner: string, id: string): Promise<Wallpaper> {
  const { image } = await request<{ image: string }>("appearance", { owner, op: "get", id });
  if (!/^data:image\/(png|jpeg|gif|webp);base64,/.test(image)) throw new Error("Invalid wallpaper.");
  return { image, id };
}

function storage(owner: string, value?: Wallpaper | null) {
  return new Promise<Wallpaper | null>((resolve, reject) => {
    const open = indexedDB.open("carbon.home", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("images");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("images", value === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore("images");
      const result = value === undefined ? store.get(owner) : value ? store.put(value, owner) : store.delete(owner);
      tx.oncomplete = () => resolve(value ?? result.result ?? null);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}

export async function loadWallpaper(owner: string) {
  const stamp = ++version;
  scope = owner;
  current = null;
  changed.emit();
  const saved = await storage(owner);
  if (stamp === version) {
    current = saved;
    changed.emit();
  }
}

export async function changeWallpaper(owner: string, value: Wallpaper | null) {
  if (scope !== owner) return;
  const stamp = ++version;
  await storage(owner, value);
  if (version === stamp) {
    current = value;
    changed.emit();
  }
}

export async function readImage(file: File) {
  if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024) {
    throw new Error("Choose a PNG, JPEG, GIF or WebP up to 5 MB.");
  }
  const image = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  const test = new Image();
  test.src = image;
  await test.decode();
  return { image, id: null };
}

export const wallpaperStore = { get: () => current, subscribe: changed.subscribe };
