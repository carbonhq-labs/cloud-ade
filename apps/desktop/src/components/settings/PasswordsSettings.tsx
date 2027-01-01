import { useTranslate } from "@/lib/i18n";
import { useEffect, useId, useState } from "react";

import VaultPanel from "@/components/browser/vault/VaultPanel";
import SettingRow from "@/components/settings/SettingRow";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import Spinner from "@/components/ui/spinner";
import { useChromium } from "@/lib/browser";
import {
  describeImport,
  importBrowser,
  importSources,
  type ImportSource,
} from "@/lib/passwords";
import { IS_MAC } from "@/lib/platform";

/// Passwords saved in the in-app browser, and bringing in another browser's.
/// A Mac's alone for now, and nothing where this build has no browser.
export default function PasswordsSettings() {
  const chromium = useChromium();
  if (!IS_MAC || !chromium) return null;
  return (
    <>
      <SavedRow />
      <ImportRow ready={chromium.state === "ready"} />
    </>
  );
}

function SavedRow() {
  const tr = useTranslate();
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <SettingRow
      id={id}
      label="Saved passwords"
      description={tr("Encrypted, with the key in your Keychain. Also under the key in the browser’s toolbar.")}
    >
      <Button id={id} variant="outline" size="sm" onClick={() => setOpen(true)}>{tr("Open")}</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent showClose={false} aria-describedby={undefined} className="h-[min(30rem,80vh)] grid-rows-[minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:max-w-[40rem]">
          <DialogTitle className="sr-only">{tr("Saved passwords")}</DialogTitle>
          <VaultPanel className="h-full" />
        </DialogContent>
      </Dialog>
    </SettingRow>
  );
}

function ImportRow({ ready }: { ready: boolean }) {
  const tr = useTranslate();
  const id = useId();
  const [sources, setSources] = useState<ImportSource[]>([]);
  const [from, setFrom] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => void importSources().then(setSources).catch(() => undefined), []);
  if (!sources.length) return null;

  const run = (source: ImportSource) => {
    setFrom(source.browser);
    setDone(null);
    setProblem(null);
    void importBrowser(source)
      .then((result) => setDone(describeImport(result)))
      .catch((error: unknown) => setProblem(String(error)))
      .finally(() => setFrom(null));
  };
  return (
    <SettingRow
      id={id}
      label="Import from another browser"
      description={
        problem ? <span className="text-destructive">{problem}</span>
          : from ? tr("Reading {{0}}. macOS may ask you to allow it.", from)
          : done ? tr("{{0}} Reload open pages to use them.", done)
          : ready ? tr("Brings in passwords and sign-ins. Sites signed in here switch to that browser’s account.")
          : tr("Available once Chromium has downloaded.")
      }
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button id={id} variant="outline" size="sm" disabled={!ready || from !== null}>
            {from && <Spinner className="size-3.5" />}
            {tr("Import")}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max">
          {sources.map((source) => (
            <DropdownMenuItem key={`${source.browser} ${source.profile}`} onSelect={() => run(source)}>
              {sources.filter((s) => s.browser === source.browser).length > 1 ? `${source.browser} · ${source.label}` : source.browser}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </SettingRow>
  );
}
