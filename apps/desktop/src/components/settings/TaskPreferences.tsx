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
  { value: "steer", label: "Steer", description: "Send during the current turn" },
  { value: "queue", label: "Queue", description: "Wait for the turn to finish" },
  { value: "newline", label: "New line" },
] as const;

export function InputSettings({ children }: { children?: ReactNode }) {
  const values = useTaskPreferences();
  const chord = useChord("queue.send");
  const shortcut = chord ? formatChord(chord).join("+") : "Queue shortcut";
  const queueLabel = chord && sameChord(chord, defaultChord("queue.send")) ? "⌘/Ctrl+Enter" : shortcut;
  const keys = { enter: "Enter", queueKey: shortcut, altEnter: "Alt / Option + Enter" };
  const title = children ? "Input" : "During a turn";
  return <section className="settings-section" data-setting={title}>
    <h2>{title}</h2>
    <div className="settings-card settings-rows">
      {(Object.keys(keys) as (keyof typeof keys)[]).map(key => {
        const name = children ? { enter: "Enter behavior", queueKey: `${queueLabel} behavior`, altEnter: "⌥/Alt+Enter behavior" }[key] : keys[key];
        return <SettingRow key={key} asGroup id={"mid-turn-" + key} label={name}
          searchLabel={children && key === "queueKey" ? "⌘/Ctrl+Enter behavior" : undefined}
          description={key === "queueKey" && !chord ? "Assign a queue shortcut in Shortcuts first." :
            key === "enter" ? "What Enter does during a turn. Shift+Enter always starts a new line." :
            `What ${key === "queueKey" ? queueLabel : "⌥/Alt+Enter"} does during a turn`}>
          <SelectField label={name} disabled={key === "queueKey" && !chord}
            value={values[key]} options={actions} onChange={value => setTaskPreferences({ [key]: value })} />
        </SettingRow>;
      })}
      {children}
    </div>
    <div className="flex items-center justify-end px-2">
      <Button size="sm" variant="ghost" onClick={() => setTaskPreferences({ enter: defaults.enter, queueKey: defaults.queueKey, altEnter: defaults.altEnter })}><RotateCcw />Reset input behavior</Button>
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
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState<string>();
  const [error, setError] = useState("");
  useEffect(() => { void import("@/lib/sound").then(mod => setName(mod.toneName())).catch(() => setError("Audio is unavailable.")); }, []);
  const change = async (file?: File) => {
    try {
      setError("");
      const sound = await import("@/lib/sound");
      await sound.changeNotificationSound(file);
      setName(sound.toneName());
    } catch (e) { setError(String(e)); }
  };
  return <div data-setting="Custom sound" className="flex flex-wrap items-center gap-2">
    <span className="mr-auto max-w-52 truncate">{name ?? "Default chime"}</span>
    <input type="file" accept="audio/*" hidden ref={input} onChange={event => {
      const file = event.target.files?.[0];
      if (file) void change(file);
      event.target.value = "";
    }} />
    <Button size="sm" variant="ghost" onClick={() => import("@/lib/sound").then(mod => mod.playNotification())}>Preview</Button>
    <Button size="sm" variant="outline" onClick={() => input.current?.click()}>{name ? "Replace sound" : "Upload custom sound"}</Button>
    {name && <Button size="sm" variant="ghost" onClick={() => change()}>Reset</Button>}
    {error && <span role="alert" className="text-destructive">{error}</span>}
  </div>;
}

export function NotificationSettings() {
  const [result, setResult] = useState("");
  const values = useTaskPreferences();
  return <>
    <section className="settings-section">
      <h2 data-setting="This device">On this device</h2>
      <div className="settings-card settings-rows text-ui">
        <Toggle name="desktop" label="Desktop notifications" description="Show system banners while Carbon is in the background." />
        <Toggle name="preview" label="Task titles" description="Include the task name in system banners." />
        <Toggle name="inApp" label="In-app alerts" description="Show a card when a different task needs your attention." />
        <Toggle name="sound" label="Task sound" description="Play a chime for in-app alerts when Sounds is on." />
        <NotificationClip />
        <div className="flex items-center gap-3">
          <Button size="sm" variant="outline" disabled={!values.desktop} onClick={async () => {
            try {
              await invoke("notify_session", { sessionId: "", kind: "completed", title: "Test notification", body: values.preview ? "Carbon task finished" : "" });
              setResult(import.meta.env.DEV ? "Desktop banners require an installed build on macOS." : "Check system permissions if no banner appears.");
            } catch { setResult("Couldn’t send a notification. Check system permissions."); }
          }}><Bell />Test notification</Button>
          <span role="status" className="text-muted-foreground">{result}</span>
        </div>
      </div>
    </section>
    <section className="settings-section">
      <h2>Notify when</h2>
      <div className="settings-card settings-rows">
        <Toggle name="completed" label="Task finished" description="An agent finishes its turn." />
        <Toggle name="asking" label="Needs input" description="An agent asks for permission, a secret or an answer." />
      </div>
    </section>
    <section className="settings-section">
      <h2>Notify for</h2>
      <div className="settings-card settings-rows">
        <Toggle name="local" label="Local tasks" description="Tasks running on this computer." />
        <Toggle name="remote" label="Remote tasks" description={localOnlyBuild ? "Tasks on attached servers." : "Tasks on attached servers, plus Cloud tasks and Atoms you follow."} />
      </div>
    </section>
  </>;
}
