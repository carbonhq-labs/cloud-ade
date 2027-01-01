import { translate, useTranslate } from "@/lib/i18n";
import { useEffect, useState } from "react";
import { idleIntervals, setIdleDays, useIdleDays } from "@/hooks/useThreadView";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { inputClassName } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { loadThreadSettings, saveThreadSettings, THREAD_DEFAULTS, TITLE_INSTRUCTIONS_LIMIT, useThreadSettings } from "@/lib/threadSettings";
import { cn } from "@/lib/utils";
import type { ThreadSettings } from "@/types/events";
import HandoffSettings from "./HandoffSettings";
import SettingRow from "./SettingRow";
import { InputSettings } from "./TaskPreferences";

const retitles = [
  { value: "never", get label() { return translate("Never"); } },
  { value: "first_reply", get label() { return translate("First reply ends"); } },
  { value: "every_turn", get label() { return translate("Every turn ends"); } },
];
const days = (n: number) => ({ value: n, label: n === 0 ? translate("Never") : n === 1 ? translate("After 1 day") : translate("After {{0}} days", n) });
const archiveDays = [0, 1, 3, 7, 14, 30, 90];
const crewLimits = [0, 1, 2, 3, 4, 6, 8, 12].map(n => ({ value: n, label: n === 0 ? translate("No limit") : String(n) }));
const crewDepths = [
  { value: 1, label: "1 level", get description() { return translate("Crew members can’t start their own crew"); } },
  { value: 2, label: "2 levels", get description() { return translate("Crew members can start crew, once"); } },
  { value: 3, label: "3 levels" },
  { value: 4, label: "4 levels" },
];

/// `options` with the saved value in it, which a hand-edited file or a later build
/// can hold and a picker would otherwise draw as nothing chosen.
function withSaved(options: { value: number; label: string }[], value: number, label: (n: number) => string) {
  return options.some(o => o.value === value) ? options : [...options, { value, label: label(value) }].sort((a, b) => a.value - b.value);
}

function TitleInstructions({ saved, onClose }: { saved: string; onClose: () => void }) {
  const tr = useTranslate();
  const [text, setText] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    setBusy(true);
    try {
      await saveThreadSettings({ titleInstructions: text.trim() });
      onClose();
    } catch {
      setError(tr("Couldn’t save. Your text is still here."));
      setBusy(false);
    }
  }
  return <DialogContent className="max-w-120" dismissible={!busy}>
    <DialogHeader>
      <DialogTitle>{tr("Title instructions")}</DialogTitle>
      <DialogDescription>{tr("Added to Carbon’s own rules, which keep a title to one short line.")}</DialogDescription>
    </DialogHeader>
    <form className="flex flex-col gap-4" onSubmit={event => { event.preventDefault(); void save(); }}>
      <textarea aria-label={tr("Title instructions")} autoFocus rows={5} maxLength={TITLE_INSTRUCTIONS_LIMIT} value={text}
        placeholder={tr("Write titles in French. Start with the part of the app, like “Composer: fix paste”.")}
        onChange={event => setText(event.target.value)}
        className={cn(inputClassName, "h-auto resize-none py-1.5 text-ui md:text-ui")} />
      {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onClose}>{tr("Cancel")}</Button>
        <Button type="submit" size="sm" disabled={busy || text.trim() === saved}>{tr("Save")}</Button>
      </div>
    </form>
  </DialogContent>;
}

export default function ThreadsSettings() {
  const tr = useTranslate();
  const idle = useIdleDays();
  const { settings: held, error, failed } = useThreadSettings();
  const [editing, setEditing] = useState(false);
  // Read again on each visit: another app may have changed them on this server.
  useEffect(() => void loadThreadSettings(), []);
  const settings = held ?? THREAD_DEFAULTS;
  const off = !held;
  // The row goes back by itself, and says why in place of its description.
  const save = (patch: Parameters<typeof saveThreadSettings>[0]) => void saveThreadSettings(patch).catch(() => {});
  const about = (key: keyof ThreadSettings, text: string) =>
    failed === key ? <span role="alert" className="text-destructive">{tr("Couldn’t save.")} {error}</span> : text;
  return <div className="settings-stack text-ui">
    {error && !failed && <p role="alert" className="flex items-center gap-2 text-ui text-destructive">
      {error}
      <Button size="sm" variant="ghost" onClick={() => void loadThreadSettings()}>{tr("Try again")}</Button>
    </p>}
    <section className="settings-section" data-setting="Thread titles">
      <h2>{tr("Thread titles")}</h2>
      <div className="settings-card settings-rows">
        <SettingRow label="Title instructions" id="thread-title-instructions"
          description={tr("Your rules for the titles Carbon writes, such as a language or a prefix. Used for Claude Code, Codex and fx threads.")}>
          <Button id="thread-title-instructions" size="sm" variant="outline" disabled={off} onClick={() => setEditing(true)}>
            {settings.titleInstructions ? tr("Edit") : tr("Add")}
          </Button>
        </SettingRow>
        <SettingRow label="Regenerate the title when" asGroup id="thread-title-trigger"
          description={about("retitle", "Rewrites a title that no longer fits, with a small model call each time. A thread you renamed keeps its name.")}>
          <SelectField disabled={off} size="sm" label={tr("Regenerate the title when")} options={retitles}
            value={retitles.some(r => r.value === settings.retitle) ? settings.retitle : "never"}
            onChange={retitle => save({ retitle })} />
        </SettingRow>
      </div>
    </section>
    <Dialog open={editing} onOpenChange={setEditing}>
      {editing && <TitleInstructions saved={settings.titleInstructions} onClose={() => setEditing(false)} />}
    </Dialog>
    <section className="settings-section" data-setting="Archiving">
      <h2>{tr("Archiving")}</h2>
      <div className="settings-card settings-rows">
        <SettingRow label="Set aside idle threads" asGroup id="thread-idle-aside"
          description={tr("Move inactive local threads to the bottom of their sidebar group. They stay available.")}>
          <SelectField size="sm" label={tr("Set aside idle threads")} value={idle} onChange={setIdleDays}
            options={idleIntervals.map(days)} />
        </SettingRow>
        <SettingRow label="Archive idle threads" asGroup id="thread-idle-archive"
          description={about("archiveDays", "Stops the agent and its dev servers, runs the project’s cleanup command, and keeps the worktree. Pinned, unread and working threads stay, and so do threads with an open pull request.")}>
          <SelectField disabled={off} size="sm" label={tr("Archive idle threads")} value={settings.archiveDays}
            options={withSaved(archiveDays.map(days), settings.archiveDays, n => days(n).label)}
            onChange={archiveDays => save({ archiveDays })} />
        </SettingRow>
      </div>
    </section>
    <section className="settings-section" data-setting="Crew">
      <h2>{tr("Crew")}</h2>
      <div className="settings-card settings-rows">
        <SettingRow label="Concurrent crew members" asGroup id="thread-crew-limit"
          description={about("crewLimit", "How many crew members a thread can have working before its agent has to wait to start another.")}>
          <SelectField disabled={off} size="sm" label={tr("Concurrent crew members")} value={settings.crewLimit}
            options={withSaved(crewLimits, settings.crewLimit, String)} onChange={crewLimit => save({ crewLimit })} />
        </SettingRow>
        <SettingRow label="Nested crew depth" asGroup id="thread-crew-depth"
          description={about("crewDepth", "How many levels of crew can sit below a thread you start.")}>
          <SelectField disabled={off} size="sm" label={tr("Nested crew depth")} options={crewDepths}
            value={Math.min(Math.max(settings.crewDepth, 1), 4)} onChange={crewDepth => save({ crewDepth })} />
        </SettingRow>
      </div>
    </section>
    <InputSettings />
    <HandoffSettings />
  </div>;
}
