import { Checkbox } from "@/components/ui/checkbox";
import { useState } from "react";
import { FileUp } from "lucide-react";
import { Button, ButtonBase } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { maxTranscriptBytes, messageMarkdown, parseTranscript } from "@/lib/importTranscript";
import { openPage } from "@/lib/pages";
import { invoke, LOCAL } from "@/lib/transport";
import { FilePicker, useFilePicker } from "@/components/ui/file-picker";

export default function TranscriptImport() {
  const [preview, setPreview] = useState<ReturnType<typeof parseTranscript>>();
  const [title, setTitle] = useState("");
  const [excluded, setExcluded] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const picker = useFilePicker();
  const [error, setError] = useState("");

  async function read(file: File) {
    setBusy(true);
    setError("");
    setPreview(undefined);
    setExcluded([]);
    try {
      if (!/\.jsonl$/i.test(file.name) || file.size > maxTranscriptBytes) {
        setError("Choose a .jsonl file up to 16 MB.");
        return;
      }
      const text = await file.text();
      try {
        const transcript = parseTranscript(text);
        setTitle(transcript.provider + " conversation");
        setPreview(transcript);
      } catch (e) { setError(e instanceof Error ? e.message : "Couldn’t read this transcript."); }
    } catch { setError("Couldn’t read the selected file."); }
    finally { setBusy(false); }
  }

  async function save() {
    if (!preview || busy || !title.trim() || preview.messages.length === excluded.length) return;
    setBusy(true);
    setError("");
    const markdown = preview.messages.filter((_, i) => !excluded.includes(i)).map(messageMarkdown).join("");
    try {
      const page = await invoke<{ id: string }>("create_page", { title: title.trim(), markdown, projectPaths: [] }, LOCAL);
      setPreview(undefined);
      openPage({ server: LOCAL, id: page.id });
    } catch { setError("Couldn’t save this page. Check local Pages before trying again."); }
    finally { setBusy(false); }
  }

  return <section className="settings-section text-ui" data-setting="Import history">
    <header>
      <h2>Import history</h2>
      <p className="text-muted-foreground">Preview a JSONL conversation and keep a copy in Pages on this computer.</p>
    </header>
    <div className="settings-card settings-rows">
      <div className="grid gap-1">
        <p data-setting="Claude Code">Claude Code <code className="ml-2 text-muted-foreground">~/.claude/projects</code></p>
        <p data-setting="Codex">Codex <code className="ml-2 text-muted-foreground">~/.codex/sessions</code></p>
      </div>
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2"><FileUp className="size-4" />Choose a transcript</span>
          <FilePicker picker={picker} accept=".jsonl" disabled={busy} onPick={([file]) => void read(file)} />
          <ButtonBase type="button" aria-label="Choose a transcript" disabled={busy} onClick={() => picker.open()}
            className="flex w-64 min-w-0 cursor-pointer items-center gap-2 text-left">
            <span className="rounded-full border border-border px-3 py-1">Choose File</span>No file chosen
          </ButtonBase>
        </div>
        <p className="mt-2 text-muted-foreground">Up to 16 MB and 500 messages. Tool activity and likely credentials are skipped. Check the preview for private information before saving.</p>
      </div>
    </div>
    {error && <p role="alert" className="px-4 text-destructive">{error}</p>}
    {preview && <fieldset className="settings-card settings-rows min-w-0" disabled={busy}>
      <label className="grid gap-2">Page title<Input maxLength={240} value={title} onChange={e => setTitle(e.target.value)} /></label>
      <div>
        <h2>Preview</h2>
        <p className="text-muted-foreground">{preview.messages.length - excluded.length} of {preview.messages.length} messages selected.
          {preview.omitted > 0 && " Some entries were skipped."}</p>
        <div className="mt-3 max-h-80 divide-y divide-border overflow-y-auto">
          {preview.messages.map(({ role, text }, i) => <label key={i} className="flex items-start gap-3 py-3">
            <Checkbox className="mt-1" aria-label={"Include message " + (i + 1)} checked={!excluded.includes(i)}
              onCheckedChange={on => setExcluded(on ? excluded.filter(n => n !== i) : [...excluded, i])} />
            <span className="min-w-0">
              <strong className="font-medium">{role === "user" ? "You" : preview.provider}</strong>
              <span className="block select-text whitespace-pre-wrap wrap-anywhere">{text}</span>
            </span>
          </label>)}
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => { setPreview(undefined); setError(""); }}>Cancel</Button>
        <Button type="button" size="sm" disabled={!title.trim() || excluded.length === preview.messages.length} onClick={() => void save()}>Save as local page</Button>
      </div>
    </fieldset>}
  </section>;
}
