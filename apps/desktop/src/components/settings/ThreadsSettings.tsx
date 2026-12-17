import { idleIntervals, setIdleDays, useIdleDays } from "@/hooks/useThreadView";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import HandoffSettings from "./HandoffSettings";
import SettingRow from "./SettingRow";
import { InputSettings } from "./TaskPreferences";

export default function ThreadsSettings() {
  const days = useIdleDays();
  return <div className="settings-stack text-ui">
    <section className="settings-section" data-setting="Thread titles">
      <h2>Thread titles</h2>
      <div className="settings-card settings-rows">
        <SettingRow label="Title instructions" id="thread-title-instructions"
          description="Carbon uses your first message to name a thread. Custom instructions are unavailable.">
          <Button id="thread-title-instructions" size="sm" variant="outline" disabled>Edit</Button>
        </SettingRow>
        <SettingRow label="Regenerate the title when" asGroup id="thread-title-trigger"
          description="Automatic title updates are unavailable. You can rename threads in the sidebar.">
          <SelectField disabled size="sm" label="Regenerate the title when" value="never"
            options={[{ value: "never", label: "Never" }]} onChange={() => {}} />
        </SettingRow>
      </div>
    </section>
    <section className="settings-section" data-setting="Archiving">
      <h2>Archiving</h2>
      <div className="settings-card settings-rows">
        <SettingRow label="Set aside idle threads" asGroup id="thread-idle-aside"
          description="Move inactive local threads to the bottom of their sidebar group. They stay available.">
          <SelectField size="sm" label="Set aside idle threads" value={days} onChange={setIdleDays}
            options={idleIntervals.map(value => ({ value, label: value === 0 ? "Never" : value === 1 ? "After 1 day" : `After ${value} days` }))} />
        </SettingRow>
        <SettingRow label="Archive idle threads" asGroup id="thread-idle-archive"
          description="Automatic archiving is unavailable. Archive threads manually from the sidebar.">
          <SelectField disabled size="sm" label="Archive idle threads" value="never"
            options={[{ value: "never", label: "Never" }]} onChange={() => {}} />
        </SettingRow>
      </div>
    </section>
    <section className="settings-section" data-setting="Subagents">
      <h2>Subagents</h2>
      <div className="settings-card settings-rows">
        <SettingRow label="Concurrent subagents" asGroup id="thread-subagent-limit"
          description="Your agent controls how many subagents can run at once.">
          <SelectField disabled size="sm" label="Concurrent subagents" value={null} placeholder="Agent default" options={[]} onChange={() => {}} />
        </SettingRow>
        <SettingRow label="Nested subagent depth" asGroup id="thread-subagent-depth"
          description="Your agent decides whether subagents can start their own subagents.">
          <SelectField disabled size="sm" label="Nested subagent depth" value={null} placeholder="Agent default" options={[]} onChange={() => {}} />
        </SettingRow>
      </div>
    </section>
    <InputSettings />
    <HandoffSettings />
  </div>;
}
