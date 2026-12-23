import { mockIPC } from "@tauri-apps/api/mocks";
import { useState, type ReactNode } from "react";
import ReactDOM from "react-dom/client";
import { ScheduleFields } from "@/components/automations/AutomationEditor";
import { ScheduleRow } from "@/components/automations/ScheduleRow";
import type { Schedule } from "@/components/automations/types";
import { Field } from "@/components/canvases/EditorControls";
import VideoPlayer from "@/components/chat/VideoPlayer";
import { Dashboard } from "@/components/settings/activity/Activity";
import AppearanceSettings from "@/components/settings/AppearanceSettings";
import TranscriptImport from "@/components/settings/TranscriptImport";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import clip from "./fieldsClip.webm";
import "../App.css";
import "@/components/automations/automations.css";
import "@/components/canvases/editor.css";
import "@/components/settings/settings.css";

mockIPC(() => null);

const once: Schedule = {
  frequency: "once", every: null, weekday: null, time: "14:30:00", date: "2026-12-23", timezone: "Europe/Paris",
};

/// What each control last stored, which is the half no screenshot shows.
function Part({ name, stored, children }: { name: string; stored?: unknown; children: ReactNode }) {
  return <section data-part={name} className="grid gap-3">
    <h2 className="text-sm font-medium">{name}</h2>
    {children}
    {stored !== undefined && <output className="font-mono text-xs text-muted-foreground">{JSON.stringify(stored)}</output>}
  </section>;
}

function Demo() {
  const [schedule, setSchedule] = useState(once);
  const [color, setColor] = useState("#4567f5");
  return <TooltipProvider><main className="mx-auto grid max-w-4xl gap-10 bg-background p-8 text-foreground">
    <DemoThemeBar />
    <Part name="Automation" stored={schedule}>
      <div className="auto-page h-auto!"><div className="auto-trigger flex flex-wrap items-center gap-1.5">
        <ScheduleRow value={schedule} update={setSchedule} />
      </div></div>
    </Part>
    <Part name="Atom routine">
      <div className="grid max-w-xl grid-cols-2 gap-3">
        <ScheduleFields schedule={schedule} onChange={patch => setSchedule({ ...schedule, ...patch })} />
      </div>
    </Part>
    <Part name="Canvas fill" stored={color}>
      <div className="w-64"><Field label="Fill" kinds={["Color"]} value={color} onChange={setColor} /></div>
    </Part>
    <Part name="Activity dates"><Dashboard items={[]} members={[]} entries={[]} /></Part>
    <Part name="Video"><VideoPlayer src={clip} /></Part>
    <Part name="Transcript"><div className="settings-page h-auto!"><TranscriptImport /></div></Part>
    <Part name="Appearance">
      <div className="settings-page h-auto!" data-page="appearance"><div className="settings-body"><AppearanceSettings /></div></div>
    </Part>
  </main></TooltipProvider>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Demo />);
