import { translate, useLanguage } from "@/lib/i18n";
import { useEffect, useSyncExternalStore } from "react";
import { channel } from "@/lib/channel";
import { IS_MAC } from "@/lib/platform";
import { useTaskPreferences } from "@/lib/taskPreferences";
import { invoke } from "@/lib/transport";
import { hasTaskAccess, isCloudConversation, type Overview, type Workspace } from "@/lib/workspaceCloud";

/// The installed app on any platform, as opposed to a browser reaching a server.
export const nativeDesktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
/// Where the icon and counts live: the menu bar on a Mac, the tray elsewhere.
export const TRAY_NAME = IS_MAC ? "menu bar" : "system tray";
const changed = channel<void>();
let error = "";
export const useMenuError = () => useSyncExternalStore(changed.subscribe, () => error);

export function useMenuBar(overview: Overview | undefined, current: Workspace | undefined, local: { running: number; waiting: number }) {
  const language = useLanguage();
  const { menuBar, menuItem, menuWorkspace } = useTaskPreferences();
  const workspace = overview?.workspaces.find(w => w.id === menuWorkspace) ?? current;
  const count = menuItem === "icon" ? null : workspace && hasTaskAccess(workspace, overview)
    ? workspace.machines.filter(m => isCloudConversation(m, overview, workspace) && m.state === "running" &&
      (menuItem === "waiting" ? m.lease?.waiting : m.lease?.working && !m.lease.waiting)).length
    : local[menuItem];
  useEffect(() => {
    if (!nativeDesktop) return;
    let active = true;
    const finish = (message: string) => {
      if (active && error !== message) {
        error = message;
        changed.emit();
      }
    };
    void invoke("set_menu_bar", { visible: menuBar, count, tooltip: translate("Open Carbon") }).then(() => finish(""), e => finish(String(e)));
    return () => { active = false; };
  }, [menuBar, count, language]);
}
