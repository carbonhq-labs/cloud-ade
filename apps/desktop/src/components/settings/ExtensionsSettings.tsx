import { useTranslate } from "@/lib/i18n";
import { Ellipsis } from "lucide-react";
import { useId, useState } from "react";

import { Access } from "@/components/browser/extensions/ExtensionNotice";
import ExtensionIcon from "@/components/browser/extensions/ExtensionIcon";
import SettingRow from "@/components/settings/SettingRow";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { changeExtension, useExtensions, type Extension, type ExtensionAction } from "@/lib/extensions";

/// The extensions in the in-app browser. Nothing where it cannot run any.
export default function ExtensionsSettings() {
  const tr = useTranslate();
  const extensions = useExtensions();
  if (!extensions) return null;
  return (
    <>
      <SettingRow asGroup id="browser-extensions" label="Browser extensions"
        description={tr("Open an extension’s page in the Chrome Web Store, in Carbon’s browser, and choose Add to Carbon.")}>
        {!extensions.length && <span className="text-ui text-muted-foreground">{tr("None yet")}</span>}
      </SettingRow>
      {extensions.map((extension) => <ExtensionRow key={extension.id} extension={extension} />)}
    </>
  );
}

function ExtensionRow({ extension }: { extension: Extension }) {
  const tr = useTranslate();
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = (action: ExtensionAction) => {
    setBusy(true);
    setProblem(null);
    void changeExtension(extension.id, action)
      .catch((error: unknown) => setProblem(String(error)))
      .finally(() => setBusy(false));
  };
  const news = extension.asks?.filter((line) => !extension.access.includes(line)) ?? [];
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <ExtensionIcon src={extension.icon} className="size-6" />
        <div className="min-w-0 flex-1">
          <label htmlFor={id} className="block truncate text-ui font-medium">{extension.name}</label>
          <p className="truncate text-ui text-muted-foreground" title={extension.description}>
            {extension.waiting ? tr("Starts when Carbon restarts")
              : extension.fills === "yes" && extension.enabled ? tr("Carbon leaves passwords on pages to it")
              : extension.description || tr("Version {{0}}", extension.version)}
          </p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={tr("More for {{0}}", extension.name)} disabled={busy}><Ellipsis /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-max">
            <DropdownMenuItem onSelect={() => setReading(!reading)}>{reading ? tr("Hide what it can access") : tr("See what it can access")}</DropdownMenuItem>
            {extension.fills && (
              <DropdownMenuCheckboxItem checked={extension.fills === "yes"} onCheckedChange={(on) => run({ kind: "fill", on })}>
                {tr("Stop Carbon’s own password offers")}
              </DropdownMenuCheckboxItem>
            )}
            <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(true)}>{tr("Remove")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Switch id={id} checked={extension.enabled} disabled={busy} onCheckedChange={(on) => run({ kind: "enable", on })} />
      </div>
      {reading && (
        <div className="pl-9">
          {extension.access.length ? <Access lines={extension.access} /> : <p className="text-ui">{tr("It asks for no special access.")}</p>}
          <p className="mt-1 text-ui text-muted-foreground">{tr("Version")} {extension.version}</p>
        </div>
      )}
      {extension.asks && (
        <div className="flex items-start gap-3 pl-9">
          <div className="min-w-0 flex-1 text-ui">
            <p>{news.length ? tr("An update is waiting. It also wants to:") : tr("An update is waiting. It asks for wider access than before.")}</p>
            {news.length > 0 && <Access lines={news} className="mt-1" />}
          </div>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => run({ kind: "agree", seal: extension.seal })}>{tr("Allow")}</Button>
        </div>
      )}
      {problem && <p role="alert" className="pl-9 text-ui text-destructive">{problem}</p>}
      <AlertDialog open={removing} onOpenChange={setRemoving}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tr("Remove")} {extension.name}?</AlertDialogTitle>
            <AlertDialogDescription>{tr("What it stored in Carbon’s browser goes with it, and it will be signed out.")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tr("Cancel")}</AlertDialogCancel>
            <AlertDialogAction destructive onClick={() => run({ kind: "remove" })}>{tr("Remove")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
