import { useTranslate } from "@/lib/i18n";
import { KeyRound, Puzzle, X } from "lucide-react";
import { useState } from "react";

import ExtensionIcon from "@/components/browser/extensions/ExtensionIcon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import Spinner from "@/components/ui/spinner";
import {
  addExtension,
  changeExtension,
  lookAtExtension,
  storeExtension,
  useExtensions,
  type Extension,
} from "@/lib/extensions";

const row = "flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-card px-3 py-1 text-ui";
const mark = "size-3.5 shrink-0 text-muted-foreground";

/// The row under the address about extensions: adding the one a Web Store page
/// is about, and who fills passwords once a password manager is in. Above the
/// page rather than in it, so a site can neither draw nor press it.
export default function ExtensionNotice({ url }: { url: string | undefined }) {
  const extensions = useExtensions();
  if (!extensions) return null;
  const asking = extensions.find((extension) => extension.fills === "ask" && extension.enabled && !extension.waiting);
  if (asking) return <FillsRow key={asking.id} extension={asking} />;
  const id = url ? storeExtension(url) : null;
  if (!id) return null;
  return <StoreRow key={id} id={id} have={extensions.find((extension) => extension.id === id)} />;
}

function StoreRow({ id, have }: { id: string; have: Extension | undefined }) {
  const tr = useTranslate();
  const [hidden, setHidden] = useState(false);
  const [looking, setLooking] = useState(false);
  const [found, setFound] = useState<Extension | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (hidden) return null;
  const look = () => {
    setLooking(true);
    setProblem(null);
    void lookAtExtension(id)
      .then(setFound)
      .catch((error: unknown) => setProblem(String(error)))
      .finally(() => setLooking(false));
  };
  return (
    <div role="group" aria-label={tr("Chrome Web Store")} className={row}>
      {have ? <ExtensionIcon src={have.icon} className="size-4" /> : <Puzzle aria-hidden className={mark} />}
      <span role="status" className="min-w-0 flex-1 truncate">
        {!have ? tr("Add this extension?")
          : have.waiting ? tr("{{0}} is added. It starts when Carbon restarts.", have.name)
          : have.enabled ? tr("{{0}} is added. It’s under the puzzle button.", have.name)
          : tr("{{0}} is added, and turned off in Settings.", have.name)}
      </span>
      {!have && (
        <Button type="button" size="sm" disabled={looking} onClick={look}>
          {looking && <Spinner className="size-3.5" />}
          {tr("Add to Carbon")}
        </Button>
      )}
      <Button type="button" variant="ghost" size="icon-xs" aria-label={tr("Dismiss")} onClick={() => setHidden(true)}><X /></Button>
      {problem && <p role="alert" className="basis-full text-destructive">{problem}</p>}
      {found && !have && <AddDialog extension={found} onClose={() => setFound(null)} />}
    </div>
  );
}

function AddDialog({ extension, onClose }: { extension: Extension; onClose: () => void }) {
  const tr = useTranslate();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const add = () => {
    setBusy(true);
    setProblem(null);
    void addExtension(extension)
      .then(onClose)
      .catch((error: unknown) => {
        setProblem(String(error));
        setBusy(false);
      });
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent showClose={false} dismissible={!busy}>
        <div className="flex items-center gap-3">
          <ExtensionIcon src={extension.icon} className="size-9" />
          <div className="min-w-0">
            {/* Whole and on its own, so a name can hide none of itself and turn none of the question. */}
            <DialogTitle className="wrap-anywhere">{tr("Add")} <bdi>{extension.name}</bdi>?</DialogTitle>
            <DialogDescription>{extension.access.length ? tr("It will be able to:") : tr("It asks for no special access.")}</DialogDescription>
          </div>
        </div>
        {extension.access.length > 0 && <Access lines={extension.access} className="max-h-56 overflow-y-auto" />}
        <p className="text-ui text-muted-foreground">{tr("It runs in every session’s browser, on the accounts you’re signed in to there.")}</p>
        <p className="text-ui wrap-anywhere text-muted-foreground">{tr("Version")} {extension.version}, <span className="select-text">{extension.id}</span></p>
        {problem && <p role="alert" className="text-ui text-destructive">{problem}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>{tr("Cancel")}</Button>
          <Button type="button" size="sm" disabled={busy} onClick={add}>
            {busy && <Spinner className="size-3.5" />}
            {tr("Add extension")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/// What an extension can do, a line each.
export function Access({ lines, className }: { lines: string[]; className?: string }) {
  return (
    <ul className={`list-disc space-y-1 pl-4 text-ui marker:text-muted-foreground ${className ?? ""}`}>
      {lines.map((line) => <li key={line}>{line}</li>)}
    </ul>
  );
}

/// Two managers offering on one form would draw over each other. Carbon can
/// quieten its own offers alone, so that is what it asks about, once.
function FillsRow({ extension }: { extension: Extension }) {
  const tr = useTranslate();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const pick = (on: boolean) => {
    setBusy(true);
    setProblem(null);
    void changeExtension(extension.id, { kind: "fill", on })
      .catch((error: unknown) => {
        setProblem(String(error));
        setBusy(false);
      });
  };
  return (
    <div role="group" aria-label={tr("Carbon’s password offers")} className={row}>
      <KeyRound aria-hidden className={mark} />
      <span role="status" className="min-w-40 flex-1">{tr("Should Carbon stop offering to save and fill passwords?")}</span>
      <div className="flex min-w-0 items-center gap-2">
        <Button type="button" size="sm" disabled={busy} className="min-w-0 shrink" onClick={() => pick(true)}>
          <span className="truncate">{tr("Leave it to")} {extension.name.split(/ [–—-] | Password Manager/)[0]}</span>
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => pick(false)}>{tr("Keep offering")}</Button>
      </div>
      {problem && <p role="alert" className="basis-full text-destructive">{problem}</p>}
    </div>
  );
}
