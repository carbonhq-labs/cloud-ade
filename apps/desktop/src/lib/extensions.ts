import { useEffect, useSyncExternalStore } from "react";

import { channel } from "@/lib/channel";
import { IS_MAC } from "@/lib/platform";
import { invoke, listen, LOCAL } from "@/lib/transport";

/// An extension installed in the in-app browser, or one looked at to install.
export type Extension = {
  id: string;
  name: string;
  description: string;
  version: string;
  icon: string | null;
  enabled: boolean;
  /// On, and running only once Carbon has restarted.
  waiting: boolean;
  /// What it can do, a line each.
  access: string[];
  /// The same for an update held until the reader agrees to it.
  asks: string[] | null;
  /// Names the package a yes is about: the one looked at, or that update.
  seal: string | null;
  /// Its settings page.
  options: string | null;
  /// For a password manager: whether it, rather than Carbon, saves and fills.
  fills: "ask" | "yes" | "no" | null;
};

/// A running extension's toolbar button, for the tab in front.
export type ExtensionButton = {
  id: string;
  name: string;
  icon: string | null;
  title: string | null;
  badge: string | null;
  /// Red, green, blue and alpha, 0 to 255. No alpha is Chromium's own blue.
  color: number[] | null;
  enabled: boolean;
  options: string | null;
};

export type ExtensionAction = { kind: "enable" | "fill"; on: boolean } | { kind: "remove" } | { kind: "agree"; seal: string | null };

export const WEB_STORE = "https://chromewebstore.google.com/";

let list: Extension[] | null = null;
let started = false;
const { emit: notify, subscribe } = channel<void>();

async function refresh() {
  // A build without the browser knows no such command, and shows nothing.
  list = await invoke<Extension[]>("browser_extensions").catch(() => list);
  notify();
}

/// What is installed, by name. Null until it is known, and where there is no
/// browser for one to run in.
export function useExtensions(): Extension[] | null {
  useEffect(() => {
    if (started || !IS_MAC) return;
    started = true;
    void listen("browser_extensions_changed", ({ server }) => {
      if (server === LOCAL) void refresh();
    }).catch(() => undefined);
    void refresh();
  }, []);
  return useSyncExternalStore(subscribe, () => list);
}

/// Downloads an extension and says what it is. Installs nothing.
export function lookAtExtension(id: string) {
  return invoke<Extension>("browser_extension_look", { id });
}

/// Installs the package that was looked at, and no other.
export function addExtension({ id, seal }: Extension) {
  return invoke<void>("browser_extension_add", { id, seal });
}

export function changeExtension(id: string, action: ExtensionAction) {
  return invoke<void>("browser_extension_action", { id, action });
}

export function extensionButtons() {
  return invoke<ExtensionButton[]>("browser_extension_buttons");
}

let presses = 0;

/// Numbers a press. Above every one before it, a reload's included, which is
/// how a late popup is told from the one that was asked for.
export function nextPress() {
  return (presses = Math.max(presses + 1, Date.now()));
}

/// True where a popup is on its way, whose size `browser_extension_popup_size`
/// tells.
export function pressExtension(id: string, press: number) {
  return invoke<boolean>("browser_extension_press", { id, press });
}

export type Slot = { x: number; y: number; width: number; height: number; radius: number };

/// Puts the popup of a press in the window at `slot`, or closes it.
export function placePopup(press: number, slot: Slot | null) {
  void invoke("browser_extension_popup", { press, slot }).catch(() => undefined);
}

/// The extension a Chrome Web Store page is about.
export function storeExtension(url: string): string | null {
  try {
    const { hostname, pathname, protocol } = new URL(url);
    if (protocol !== "https:" || hostname !== "chromewebstore.google.com") return null;
    return /^\/detail\/(?:[^/]+\/)?([a-p]{32})(?:\/|$)/.exec(pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function badgeColor(color: number[] | null) {
  const [r, g, b, alpha] = color ?? [];
  return alpha ? `rgb(${r} ${g} ${b})` : "#1a73e8";
}
