import { translate as tr, useLanguage } from "@/lib/i18n";
import { type ReactNode, useEffect, useRef, useId, useState } from "react";
import { Bell, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SelectField } from "@/components/ui/select-field";
import { invoke } from "@/lib/transport";
import { localOnlyBuild } from "@/lib/workspaceCloud";
import { defaults, useTaskPreferences, setTaskPreferences, type TaskPreferences } from "@/lib/taskPreferences";
import { useChord } from "@/hooks/useShortcuts";
import { defaultChord, formatChord, sameChord } from "@/lib/shortcuts";
import SettingRow from "./SettingRow";

const actions = [
  { value: "steer", get label() { return tr("Steer"); }, get description() { return tr("Send during the current turn"); } },
  { value: "queue", get label() { return tr("Queue"); }, get description() { return tr("Wait for the turn to finish"); } },
  { value: "newline", get label() { return tr("New line"); } },
] as const;

export function InputSettings({ children }: { children?: ReactNode }) {
  useLanguage();
  const values = useTaskPreferences();
  const chord = useChord("queue.send");
  const shortcut = chord ? formatChord(chord).join("+") : "Queue shortcut";
  const queueLabel = chord && sameChord(chord, defaultChord("queue.send")) ? "⌘/Ctrl+Enter" : shortcut;
  const keys = { enter: "Enter", queueKey: shortcut, altEnter: "Alt / Option + Enter" };
  const title = children ? "Input" : "During a turn";
  return <section className="settings-section" data-setting={title}>
    <h2>{tr(title)}</h2>
    <div className="settings-card settings-rows">
      {(Object.keys(keys) as (keyof typeof keys)[]).map(key => {
        const name = children ? { enter: "Enter behavior", queueKey: `${queueLabel} behavior`, altEnter: "⌥/Alt+Enter behavior" }[key] : keys[key];
        return <SettingRow key={key} asGroup id={"mid-turn-" + key} label={name}
          searchLabel={children && key === "queueKey" ? "⌘/Ctrl+Enter behavior" : undefined}
          description={key === "queueKey" && !chord ? tr("Assign a queue shortcut in Shortcuts first.") :
            key === "enter" ? tr("What Enter does during a turn. Shift+Enter always starts a new line.") :
            tr("What {{0}} does during a turn", key === "queueKey" ? queueLabel : "⌥/Alt+Enter")}>
          <SelectField label={tr(name)} disabled={key === "queueKey" && !chord}
            value={values[key]} options={actions} onChange={value => setTaskPreferences({ [key]: value })} />
        </SettingRow>;
      })}
      {children}
    </div>
    <div className="flex items-center justify-end px-2">
      <Button size="sm" variant="ghost" onClick={() => setTaskPreferences({ enter: defaults.enter, queueKey: defaults.queueKey, altEnter: defaults.altEnter })}><RotateCcw />{tr("Reset input behavior")}</Button>
    </div>
  </section>;
}

type Flag = { [K in keyof TaskPreferences]: TaskPreferences[K] extends boolean ? K : never }[keyof TaskPreferences];
function Toggle({ name, label, description }: { name: Flag; label: string; description: string }) {
  const id = useId();
  const values = useTaskPreferences();
  return <SettingRow id={id} label={label} description={description}>
    <Switch id={id} checked={values[name]} onCheckedChange={on => setTaskPreferences({ [name]: on })} />
  </SettingRow>;
}

function NotificationClip() {
  useLanguage();
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState<string>();
  const [error, setError] = useState("");
  useEffect(() => { void import("@/lib/sound").then(mod => setName(mod.toneName())).catch(() => setError(tr("Audio is unavailable."))); }, []);
  const change = async (file?: File) => {
    try {
      setError("");
      const sound = await import("@/lib/sound");
      await sound.changeNotificationSound(file);
      setName(sound.toneName());
    } catch (e) { setError(String(e)); }
  };
  return <div data-setting="Custom sound" className="flex flex-wrap items-center gap-2">
    <span className="mr-auto max-w-52 truncate">{name ?? tr("Default chime")}</span>
    <input type="file" accept="audio/*" hidden ref={input} onChange={event => {
      const file = event.target.files?.[0];
      if (file) void change(file);
      event.target.value = "";
    }} />
    <Button size="sm" variant="ghost" onClick={() => import("@/lib/sound").then(mod => mod.playNotification())}>{tr("Preview")}</Button>
    <Button size="sm" variant="outline" onClick={() => input.current?.click()}>{name ? tr("Replace sound") : tr("Upload custom sound")}</Button>
    {name && <Button size="sm" variant="ghost" onClick={() => change()}>{tr("Reset")}</Button>}
    {error && <span role="alert" className="text-destructive">{error}</span>}
  </div>;
}

export function NotificationSettings() {
  useLanguage();
  const [result, setResult] = useState("");
  const values = useTaskPreferences();
  return <>
    <section className="settings-section">
      <h2 data-setting="This device">{tr("On this device")}</h2>
      <div className="settings-card settings-rows text-ui">
        <Toggle name="desktop" label={tr("Desktop notifications")} description={tr("Show system banners while Carbon is in the background.")} />
        <Toggle name="preview" label={tr("Task titles")} description={tr("Include the task name in system banners.")} />
        <Toggle name="inApp" label={tr("In-app alerts")} description={tr("Show a card when a different task needs your attention.")} />
        <Toggle name="sound" label={tr("Task sound")} description={tr("Play a chime for in-app alerts when Sounds is on.")} />
        <NotificationClip />
        <div className="flex items-center gap-3">
          <Button size="sm" variant="outline" disabled={!values.desktop} onClick={async () => {
            try {
              await invoke("notify_session", { sessionId: "", kind: "completed", title: tr("Test notification"), body: values.preview ? tr("Carbon task finished") : "" });
              setResult(import.meta.env.DEV ? "Desktop banners require an installed build on macOS." : "Check system permissions if no banner appears.");
            } catch { setResult(tr("Couldn’t send a notification. Check system permissions.")); }
          }}><Bell />{tr("Test notification")}</Button>
          <span role="status" className="text-muted-foreground">{result}</span>
        </div>
      </div>
    </section>
    <section className="settings-section">
      <h2>{tr("Notify when")}</h2>
      <div className="settings-card settings-rows">
        <Toggle name="completed" label={tr("Task finished")} description={tr("An agent finishes its turn.")} />
        <Toggle name="asking" label={tr("Needs input")} description={tr("An agent asks for permission, a secret or an answer.")} />
        {!localOnlyBuild && <Toggle name="teammates" label={tr("Teammates")} description={tr("Someone in your workspace mentions you, comments, shares something or changes an issue of yours. Carbon tells you only while it is in the background.")} />}
      </div>
    </section>
    <section className="settings-section">
      <h2>{tr("Notify for")}</h2>
      <div className="settings-card settings-rows">
        <Toggle name="local" label={tr("Local tasks")} description={tr("Tasks running on this computer.")} />
        <Toggle name="remote" label={tr("Remote tasks")} description={localOnlyBuild ? tr("Tasks on attached servers.") : tr("Tasks on attached servers, plus Cloud tasks and Atoms you follow.")} />
      </div>
    </section>
  </>;
}
