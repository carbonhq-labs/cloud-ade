import { translate as tr, useLanguage } from "@/lib/i18n";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/format";
import { invoke, LOCAL } from "@/lib/transport";
import { CancelOrConfirm } from "./InRowConfirm";

type StorageUsage = {
  sessionLogs: number;
  attachments: number;
  recordings: number;
  diagnostics: number;
  temporary: number;
  largest: { id: string; title: string; bytes: number }[];
  incomplete: boolean;
  cleanup: { token: string; logBytes: number; uploads: number; uploadBytes: number };
};

const categories = [
  ["sessionLogs", "Session logs"],
  ["attachments", "Attachments and completed uploads"],
  ["recordings", "Recordings"],
  ["diagnostics", "Diagnostic logs"],
  ["temporary", "Caches and temporary uploads"],
] as const;

function size(bytes: number) {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : formatBytes(bytes);
}

function SizeRow({ label, bytes }: { label: string; bytes: number }) {
  useLanguage();
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="min-w-0 wrap-anywhere">{label}</span>
      <span className="shrink-0 tabular-nums text-muted-foreground" aria-label={tr("{{0}} bytes", bytes.toLocaleString())}>
        {size(bytes)}
      </span>
    </div>
  );
}

export default function StorageSettings() {
  useLanguage();
  const [usage, setUsage] = useState<StorageUsage>();
  const [attempt, setAttempt] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    void invoke<StorageUsage>("storage_usage", {}, LOCAL).then(
      result => { if (active) setUsage(result); },
      () => { if (active) setError(tr("Couldn’t read storage usage. Try refreshing.")); },
    ).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [attempt]);

  function refresh() {
    setConfirming(false);
    setError("");
    setNotice("");
    setBusy(true);
    setAttempt(n => n + 1);
  }

  const preview = usage?.cleanup;
  const bytes = preview ? preview.logBytes + preview.uploadBytes : 0;
  async function cleanup() {
    if (!confirming || !preview?.token || busy) return;
    setBusy(true);
    setConfirming(false);
    setNotice("");
    try {
      setUsage(await invoke<StorageUsage>("cleanup_storage", { preview: preview.token, confirmed: true }, LOCAL));
      setNotice(tr("Removed {{0}} of disposable files.", size(bytes)));
    } catch {
      setError(tr("Cleanup couldn’t finish. Refresh to review the remaining files."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="settings-stack">
      <section className="settings-section" data-setting="Storage usage">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h2>{tr("Storage usage")}</h2>
          <Button size="sm" variant="outline" disabled={busy} onClick={refresh}>{tr("Refresh")}</Button>
        </header>
        {usage ? (
          <div className="settings-card settings-rows">
            <div className="flex items-center justify-between gap-3 font-medium">
              <span>{tr("Total across these categories")}</span>
              <span className="shrink-0 tabular-nums">{size(categories.reduce((sum, [key]) => sum + usage[key], 0))}</span>
            </div>
            {categories.map(([key, label]) => <SizeRow key={key} label={label} bytes={usage[key]} />)}
            {usage.incomplete && <p className="text-muted-foreground">{tr("Some files couldn’t be read. Totals may be incomplete.")}</p>}
          </div>
        ) : busy && <p role="status">{tr("Measuring storage…")}</p>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
      </section>

      {usage && usage.largest.length > 0 && (
        <section className="settings-section">
          <header>
            <h2>{tr("Largest sessions")}</h2>
            <p className="text-muted-foreground">{tr("Includes each session’s log, attachments and browser recordings.")}</p>
          </header>
          <div className="settings-card settings-rows">
            {usage.largest.map(row => <SizeRow key={row.id} label={row.title || row.id} bytes={row.bytes} />)}
          </div>
        </section>
      )}

      <section className="settings-section" data-setting="Cleanup">
        <h2>{tr("Cleanup")}</h2>
        <div className="settings-card settings-rows">
          <div className="flex flex-col gap-1">
            <p>{tr("Carbon keeps your sessions, attachments, completed uploads and recordings.")}</p>
            <p className="text-muted-foreground">
              {tr("The parse error log stops growing at 10 MiB. The server log resets at startup above 10 MiB. Up to 64 uploads can be pending at once. Active files stay in place.")}
            </p>
          </div>
          {preview && !error && <>
            {preview.logBytes > 0 && <SizeRow label={tr("Parse error log")} bytes={preview.logBytes} />}
            {preview.uploads > 0 && <SizeRow label={tr("{{0}} interrupted upload{{1}}", preview.uploads, preview.uploads === 1 ? "" : "s")} bytes={preview.uploadBytes} />}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span role="status">
                {busy ? tr("Updating storage…") : notice || (preview.token
                  ? confirming ? tr("Permanently delete {{0}}? This can’t be undone.", size(bytes)) : tr("{{0}} available to remove", size(bytes))
                  : tr("Nothing to clean up."))}
              </span>
              {preview.token && (confirming
                ? <CancelOrConfirm autoFocus verb="Delete files" onCancel={() => setConfirming(false)} onConfirm={() => void cleanup()} />
                : <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirming(true)}>{tr("Clean up…")}</Button>)}
            </div>
          </>}
        </div>
      </section>
    </div>
  );
}
