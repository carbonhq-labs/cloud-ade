import { translate, useTranslate } from "@/lib/i18n";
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
import { LanguagePicker } from "@/components/LanguageControls";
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
    <SelectField label={translate(label)} value={value} options={options} disabled={disabled} onChange={onChange} />
  </SettingRow>;
}

const destinations = [
  { value: "pane", get label() { return translate("Thread pane"); } },
  { value: "system", get label() { return translate("System browser"); } },
] as const;

export function InterfaceSettings() {
  const tr = useTranslate();
  const { pagesEnabled } = useFeatureFlags();
  const boardOn = useBoardEnabled();
  const { hiddenPages, prLinks } = useTaskPreferences();
  return <section className="settings-section" data-setting="Interface">
    <h2>{tr("Interface")}</h2>
    <div className="settings-card settings-rows">
      <SettingRow asGroup id="language" label="Language"><LanguagePicker /></SettingRow>
      <SettingRow id="edit-pages" label="Sidebar pages" description={tr("Choose which pages show in the sidebar")}>
        <Dialog>
          <Primitive.Trigger asChild>
            <Button id="edit-pages" size="icon-sm" variant="ghost" aria-label={tr("Edit sidebar pages")}>
              <Pencil className="size-3.5 text-muted-foreground" />
            </Button>
          </Primitive.Trigger>
          <DialogContent className="max-w-sm">
            <DialogTitle>{tr("Sidebar pages")}</DialogTitle>
            <DialogDescription>{tr("Hidden pages still open with keyboard shortcuts.")}</DialogDescription>
            {["Atoms", "Spaces", "Automations", "Design", "Issues"].filter(page => page === "Spaces" ? pagesEnabled : page !== "Atoms" || boardOn).map(page =>
              <SettingRow key={page} id={"show-" + page} label={page === "Atoms" ? "Board" : page}>
                <Switch id={"show-" + page} checked={!hiddenPages.includes(page)} onCheckedChange={show =>
                  setTaskPreferences({ hiddenPages: show ? hiddenPages.filter(p => p !== page) : [...hiddenPages, page] })} />
              </SettingRow>)}
          </DialogContent>
        </Dialog>
      </SettingRow>
      <Choice label="Open PR links in" description={tr("Where pull request links in chats and issues open")}
        value={prLinks} options={[{ value: "pane", label: "Carbon" }, destinations[1]] as const}
        onChange={prLinks => setTaskPreferences({ prLinks })} />
    </div>
  </section>;
}

function LoginItem() {
  const tr = useTranslate();
  const [enabled, setEnabled] = useState<boolean>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (nativeDesktop) void invoke<boolean>("login_item").then(setEnabled, e => setError(String(e)));
  }, []);
  return <SettingRow id="login-item" label="Start at login"
    description={error || (nativeDesktop ? tr("Start Carbon when you sign in") : tr("Available in the Carbon app"))}>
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
  const tr = useTranslate();
  const { overview } = useCloudAccount(true);
  const prefs = useTaskPreferences();
  const error = useMenuError();
  const organizations = overview?.workspaces.map(w => ({ value: w.id, label: w.name })) ?? [];
  return <section className="settings-section" data-setting="Desktop app">
    <h2>{tr("Desktop app")}</h2>
    <div className="settings-card settings-rows">
      <Choice label="Switch to existing tab" description={tr("Focus an open thread, issue or browser tab when you open it again")}
        value={prefs.reuseTabs} options={[{ value: "default", label: tr("Carbon default") }, { value: "always", label: tr("Always") }, { value: "never", label: tr("Never") }] as const}
        onChange={reuseTabs => setTaskPreferences({ reuseTabs })} />
      <Choice label="Open preview links in" description={tr("Where local previews open. Modifier clicks always use the system browser.")}
        value={prefs.previewLinks} options={destinations} onChange={previewLinks => setTaskPreferences({ previewLinks })} />
      <Choice label="Open external links in" description={tr("Links outside a thread open in the system browser")}
        value={prefs.externalLinks} options={destinations} onChange={externalLinks => setTaskPreferences({ externalLinks })} />
      {children}
      <Choice label="Search engine" description={tr("Used for searches from the browser address bar")}
        value={prefs.engine} options={(Object.keys(engines) as (keyof typeof engines)[]).map(value => ({ value, label: value }))}
        onChange={engine => setTaskPreferences({ engine })} />
      <LoginItem />
      <SettingRow id="menu-bar" label={`Show in ${TRAY_NAME}`}
        description={error || (nativeDesktop ? tr("Keep the Carbon icon and thread counts in the {{0}}", tr(TRAY_NAME)) : tr("Available in the Carbon app"))}>
        <Switch id="menu-bar" checked={nativeDesktop && prefs.menuBar} disabled={!nativeDesktop}
          onCheckedChange={menuBar => setTaskPreferences({ menuBar })} />
      </SettingRow>
      <Choice label={`${TRAY_NAME[0].toUpperCase()}${TRAY_NAME.slice(1)} organization`}
        description={organizations.length ? tr("Which organization’s threads the {{0}} follows", tr(TRAY_NAME)) : tr("The {{0}} follows threads on this device", tr(TRAY_NAME))}
        disabled={!nativeDesktop || !prefs.menuBar || !organizations.length}
        value={organizations.some(o => o.value === prefs.menuWorkspace) ? prefs.menuWorkspace : ""}
        options={[{ value: "", label: tr("Last used") }, ...organizations]}
        onChange={menuWorkspace => setTaskPreferences({ menuWorkspace })} />
      <Choice label={`${TRAY_NAME[0].toUpperCase()}${TRAY_NAME.slice(1)} item`} description={tr("Show the icon alone or include a thread count")}
        disabled={!nativeDesktop || !prefs.menuBar} value={prefs.menuItem}
        options={[{ value: "icon", label: tr("Icon only") }, { value: "running", label: tr("Running threads") }, { value: "waiting", label: tr("Needs input") }] as const}
        onChange={menuItem => setTaskPreferences({ menuItem })} />
    </div>
  </section>;
}
