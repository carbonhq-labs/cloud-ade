import { useEffect, useState, type ReactNode } from "react";
import { Dialog as Primitive } from "radix-ui";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { useBoardEnabled } from "@/lib/board/enabled";
import { useFeatureFlags } from "@/hooks/useFeatureFlags";
import { engines, setTaskPreferences, useTaskPreferences } from "@/lib/taskPreferences";
import { invoke } from "@/lib/transport";
import { useCloudAccount } from "@/lib/workspaceCloud";
import { nativeDesktop, TRAY_NAME, useMenuError } from "@/hooks/useMenuBar";
import SettingRow from "./SettingRow";

function Choice<T extends string>({ label, description, value, options, onChange, disabled }: {
  label: string;
  description: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return <SettingRow asGroup id={label.replaceAll(" ", "-")} label={label} description={description}>
    <SelectField label={label} value={value} options={options} disabled={disabled} onChange={onChange} />
  </SettingRow>;
}

const destinations = [
  { value: "pane", label: "Thread pane" },
  { value: "system", label: "System browser" },
] as const;

export function InterfaceSettings() {
  const { pagesEnabled } = useFeatureFlags();
  const boardOn = useBoardEnabled();
  const { hiddenPages, prLinks } = useTaskPreferences();
  return <section className="settings-section" data-setting="Interface">
    <h2>Interface</h2>
    <div className="settings-card settings-rows">
      <SettingRow id="edit-pages" label="Sidebar pages" description="Choose which pages show in the sidebar">
        <Dialog>
          <Primitive.Trigger asChild>
            <Button id="edit-pages" size="icon-sm" variant="ghost" aria-label="Edit sidebar pages">
              <Pencil className="size-3.5 text-muted-foreground" />
            </Button>
          </Primitive.Trigger>
          <DialogContent className="max-w-sm">
            <DialogTitle>Sidebar pages</DialogTitle>
            <DialogDescription>Hidden pages still open with keyboard shortcuts.</DialogDescription>
            {["Atoms", "Spaces", "Automations", "Design", "Issues"].filter(page => page === "Spaces" ? pagesEnabled : page !== "Atoms" || boardOn).map(page =>
              <SettingRow key={page} id={"show-" + page} label={page === "Atoms" ? "Board" : page}>
                <Switch id={"show-" + page} checked={!hiddenPages.includes(page)} onCheckedChange={show =>
                  setTaskPreferences({ hiddenPages: show ? hiddenPages.filter(p => p !== page) : [...hiddenPages, page] })} />
              </SettingRow>)}
          </DialogContent>
        </Dialog>
      </SettingRow>
      <Choice label="Open PR links in" description="Where pull request links in chats and issues open"
        value={prLinks} options={[{ value: "pane", label: "Carbon" }, destinations[1]] as const}
        onChange={prLinks => setTaskPreferences({ prLinks })} />
    </div>
  </section>;
}

function LoginItem() {
  const [enabled, setEnabled] = useState<boolean>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (nativeDesktop) void invoke<boolean>("login_item").then(setEnabled, e => setError(String(e)));
  }, []);
  return <SettingRow id="login-item" label="Start at login"
    description={error || (nativeDesktop ? "Start Carbon when you sign in" : "Available in the Carbon app")}>
    <Switch id="login-item" disabled={enabled === undefined || pending} checked={enabled ?? false} onCheckedChange={async next => {
      setPending(true);
      try {
        setEnabled(await invoke<boolean>("login_item", { enabled: next }));
        setError("");
      } catch (e) { setError(String(e)); }
      finally { setPending(false); }
    }} />
  </SettingRow>;
}

export function DesktopSettings({ children }: { children: ReactNode }) {
  const { overview } = useCloudAccount(true);
  const prefs = useTaskPreferences();
  const error = useMenuError();
  const organizations = overview?.workspaces.map(w => ({ value: w.id, label: w.name })) ?? [];
  return <section className="settings-section" data-setting="Desktop app">
    <h2>Desktop app</h2>
    <div className="settings-card settings-rows">
      <Choice label="Switch to existing tab" description="Focus an open thread, issue or browser tab when you open it again"
        value={prefs.reuseTabs} options={[{ value: "default", label: "Carbon default" }, { value: "always", label: "Always" }, { value: "never", label: "Never" }] as const}
        onChange={reuseTabs => setTaskPreferences({ reuseTabs })} />
      <Choice label="Open preview links in" description="Where local previews open. Modifier clicks always use the system browser."
        value={prefs.previewLinks} options={destinations} onChange={previewLinks => setTaskPreferences({ previewLinks })} />
      <Choice label="Open external links in" description="Links outside a thread open in the system browser"
        value={prefs.externalLinks} options={destinations} onChange={externalLinks => setTaskPreferences({ externalLinks })} />
      {children}
      <Choice label="Search engine" description="Used for searches from the browser address bar"
        value={prefs.engine} options={(Object.keys(engines) as (keyof typeof engines)[]).map(value => ({ value, label: value }))}
        onChange={engine => setTaskPreferences({ engine })} />
      <LoginItem />
      <SettingRow id="menu-bar" label={`Show in ${TRAY_NAME}`}
        description={error || (nativeDesktop ? `Keep the Carbon icon and thread counts in the ${TRAY_NAME}` : "Available in the Carbon app")}>
        <Switch id="menu-bar" checked={nativeDesktop && prefs.menuBar} disabled={!nativeDesktop}
          onCheckedChange={menuBar => setTaskPreferences({ menuBar })} />
      </SettingRow>
      <Choice label={`${TRAY_NAME[0].toUpperCase()}${TRAY_NAME.slice(1)} organization`}
        description={organizations.length ? `Which organization’s threads the ${TRAY_NAME} follows` : `The ${TRAY_NAME} follows threads on this device`}
        disabled={!nativeDesktop || !prefs.menuBar || !organizations.length}
        value={organizations.some(o => o.value === prefs.menuWorkspace) ? prefs.menuWorkspace : ""}
        options={[{ value: "", label: "Last used" }, ...organizations]}
        onChange={menuWorkspace => setTaskPreferences({ menuWorkspace })} />
      <Choice label={`${TRAY_NAME[0].toUpperCase()}${TRAY_NAME.slice(1)} item`} description="Show the icon alone or include a thread count"
        disabled={!nativeDesktop || !prefs.menuBar} value={prefs.menuItem}
        options={[{ value: "icon", label: "Icon only" }, { value: "running", label: "Running threads" }, { value: "waiting", label: "Needs input" }] as const}
        onChange={menuItem => setTaskPreferences({ menuItem })} />
    </div>
  </section>;
}
