import { translate as tr, useLanguage } from "@/lib/i18n";
import { useEffect, useState } from "react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatBytes } from "@/lib/format";
import { invoke } from "@/lib/transport";
import SettingRow from "./SettingRow";

type Preview = { eligible: number; settled: number; logs: number; titles: string[] };

function period(days: number) {
  return days === 1 ? "1 day" : `${days} days`;
}

export default function SessionExpirySettings() {
  useLanguage();
  const [saved, setSaved] = useState<number | null>(null);
  const [input, setInput] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const days = Number(input);
  const valid = Number.isInteger(days) && days > 0 && days <= 3650;

  useEffect(() => {
    let current = true;
    invoke<number>("session_expiry")
      .then(value => { if (current) setSaved(value); })
      .catch(() => { if (current) setError(tr("Couldn’t load session expiry.")); });
    return () => { current = false; };
  }, [retry]);

  useEffect(() => {
    if (!valid) return;
    let current = true;
    const timer = setTimeout(() => {
      invoke<Preview>("preview_session_expiry", { days })
        .then(value => { if (current) setPreview(value); })
        .catch(() => { if (current) setError(tr("Couldn’t check sessions. Try again.")); });
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [days, valid, retry]);

  function edit(value: string | null) {
    setError("");
    if (Number(value) !== days) setPreview(null);
    setInput(value);
  }

  async function save(value: number) {
    setSaving(true);
    setError("");
    try {
      await invoke("set_session_expiry", { days: value });
      setSaved(value);
      edit(null);
    } catch {
      setError(tr("Couldn’t save session expiry. Try again."));
    } finally {
      setSaving(false);
    }
  }

  const failure = error && <span role="alert" className="text-destructive">{error}</span>;
  const again = <Button size="sm" variant="outline" onClick={() => { setError(""); setRetry(n => n + 1); }}>{tr("Retry")}</Button>;

  return <section className="settings-section" data-setting="Session expiry">
    <h2>{tr("Session expiry")}</h2>
    <div className="settings-card settings-rows">
      <SettingRow label="Automatically delete settled sessions" id="session-expiry" asGroup
        description={input === null && failure || tr("On this server only. Time starts when a session settles and resets with activity.")}>
        {saved === null ? error ? again : tr("Loading…") : <>
          <span>{saved ? tr("After {{0}}", period(saved)) : tr("Never")}</span>
          {saved > 0 && <Button size="sm" variant="ghost" disabled={saving} onClick={() => void save(0)}>{tr("Turn off")}</Button>}
          <Button size="sm" variant="outline" disabled={saving} onClick={() => edit(String(saved || 30))}>
            {saved ? tr("Change…") : tr("Set up…")}
          </Button>
        </>}
      </SettingRow>
    </div>
    <AlertDialog open={input !== null} onOpenChange={open => { if (!open && !saving) edit(null); }}>
      <AlertDialogContent className="max-w-112">
        <AlertDialogHeader>
          <AlertDialogTitle>{tr("Automatically delete settled sessions?")}</AlertDialogTitle>
          <AlertDialogDescription>
            {tr("Every hour, Carbon permanently deletes eligible sessions on this server, including transcripts, chat artifacts and Carbon’s copies of pi chats. Project files, shared media, saved drafts and usage totals stay.")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <label className="flex items-center gap-2 text-ui">
          {tr("Delete after")}
          <Input className="w-20" type="number" min={1} max={3650} step={1} aria-label={tr("Days since settlement or activity")}
            value={input ?? ""} disabled={saving} onChange={event => edit(event.target.value)} />
          {tr("days")}
        </label>
        <div className="space-y-2 text-ui">
          <p aria-live="polite">
            {!valid ? tr("Enter a whole number from 1 to 3,650.") : preview
              ? tr("{{0}} of {{1}} settled sessions qualify now. Carbon checks again before deleting.", preview.eligible, preview.settled)
              : !error && tr("Checking settled sessions…")}
          </p>
          {!!preview?.titles?.length && <details>
            <summary className="cursor-pointer">{tr("Review sessions ·")} {formatBytes(preview.logs)} {tr("in transcripts")}</summary>
            <ul className="max-h-32 overflow-y-auto py-1 wrap-anywhere">
              {preview.titles.map((title, i) => <li key={i}>{title || tr("Untitled thread")}</li>)}
            </ul>
            {preview.eligible > preview.titles.length && <p>{tr("And")} {preview.eligible - preview.titles.length} {tr("more")}</p>}
          </details>}
          <p className="text-muted-foreground">
            {tr("Carbon skips active, pinned, unread and undated sessions, crews, drafts, queued work, linked canvases, worktrees and sessions with attachments or recordings. Dirty or unverified Git checkouts stay too.")}
          </p>
          {failure}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={saving}>{tr("Cancel")}</AlertDialogCancel>
          {error && !preview ? again : <AlertDialogAction destructive disabled={saving || !valid || !preview || saved === days}
            onClick={event => { event.preventDefault(); void save(days); }}>
            {saving ? tr("Saving…") : tr("Enable automatic deletion")}
          </AlertDialogAction>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>;
}
