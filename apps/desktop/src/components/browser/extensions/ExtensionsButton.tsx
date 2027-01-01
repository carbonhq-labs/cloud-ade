import { useTranslate } from "@/lib/i18n";
import { ChevronLeft, Puzzle, Settings2 } from "lucide-react";
import { Popover } from "radix-ui";
import { useEffect, useRef, useState } from "react";

import ExtensionIcon from "@/components/browser/extensions/ExtensionIcon";
import { Button } from "@/components/ui/button";
import Spinner from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { openInBrowser } from "@/lib/browser";
import {
  badgeColor,
  extensionButtons,
  nextPress,
  placePopup,
  pressExtension,
  useExtensions,
  WEB_STORE,
  type ExtensionButton,
} from "@/lib/extensions";
import { listen, LOCAL } from "@/lib/transport";
import { cn } from "@/lib/utils";
import { openCloudSettings } from "@/lib/workspaceCloud";
import { zoomLevel } from "@/lib/zoom";

type Size = { press: number; width: number; height: number };

/// The puzzle in the browser's toolbar, the list of extensions under it, and
/// the popup of the one pressed. A Mac's alone.
export default function ExtensionsButton({ sessionId, className }: { sessionId: string; className?: string }) {
  const tr = useTranslate();
  const installed = useExtensions();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [pressed, setPressed] = useState<{ id: string; press: number } | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // The one whose answers still count: its extension can take a while.
  const latest = useRef(0);

  const press = (id: string) => {
    const number = (latest.current = nextPress());
    setProblem(null);
    setSize(null);
    setPressed({ id, press: number });
    void pressExtension(id, number).then((popup) => {
      if (!popup && latest.current === number) setOpen(false);
    }).catch((error: unknown) => {
      if (latest.current !== number) return;
      setPressed(null);
      setProblem(String(error));
    });
  };
  const back = () => {
    latest.current = 0;
    setPressed(null);
  };
  const change = (next: boolean) => {
    setOpen(next);
    back();
    setProblem(null);
  };

  // Here and not in `Popup`: StrictMode unmounts a new component once, which
  // closed each popup as it opened.
  useEffect(() => {
    if (pressed) return () => placePopup(pressed.press, null);
  }, [pressed]);
  const pressNow = useRef(press);
  pressNow.current = press;
  useEffect(() => {
    if (!installed) return;
    const mine = <T,>(event: string, hear: (payload: T) => void) =>
      listen<T>(event, ({ payload, server }) => { if (server === LOCAL) hear(payload); });
    const heard = [
      mine<Size>("browser_extension_popup_size", setSize),
      mine<{ press: number }>("browser_extension_popup_closed", ({ press }) => {
        if (latest.current !== press) return;
        setOpen(false);
        setPressed(null);
      }),
      // One asking for its own popup gets it in the pane on screen.
      mine<{ id: string }>("browser_extension_popup", ({ id }) => {
        if (!trigger.current?.checkVisibility()) return;
        setOpen(true);
        pressNow.current(id);
      }),
    ];
    return () => heard.forEach((off) => void off.then((stop) => stop()).catch(() => undefined));
  }, [!installed]);

  if (!installed) return null;
  const running = installed.filter((extension) => extension.enabled && !extension.waiting);
  const popup = pressed ? installed.find((extension) => extension.id === pressed.id) : undefined;
  const visit = (url: string) => {
    change(false);
    void openInBrowser(sessionId, url, true).catch(() => undefined);
  };
  return (
    <Popover.Root modal open={open} onOpenChange={change}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Popover.Trigger asChild>
            <Button ref={trigger} type="button" variant="ghost" size="icon" aria-label={tr("Extensions")}
              // At the narrowest the address needs the room more.
              className={cn(className, !installed.length && "@max-[360px]:hidden")}><Puzzle className="size-4" /></Button>
          </Popover.Trigger>
        </TooltipTrigger>
        <TooltipContent side="top">{tr("Extensions")}</TooltipContent>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={5} collisionPadding={8} aria-label={popup?.name ?? tr("Extensions")}
          className="z-[60] flex max-h-(--radix-popover-content-available-height) max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-2xl border border-foreground/15 bg-popover text-popover-foreground shadow-(--shadow-surface) outline-none backdrop-blur-xl">
          {pressed && popup ? (
            <Popup key={pressed.press} press={pressed.press} name={popup.name} icon={popup.icon} size={size?.press === pressed.press ? size : null}
              onBack={back} />
          ) : (
            <List running={running} problem={problem} onPress={press} onVisit={visit}
              onManage={() => {
                change(false);
                openCloudSettings.emit("general");
              }} />
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

type Row = Pick<ExtensionButton, "id" | "name" | "icon" | "options"> & Partial<ExtensionButton>;

function List({ running, problem, onPress, onVisit, onManage }: {
  running: Row[];
  problem: string | null;
  onPress: (id: string) => void;
  onVisit: (url: string) => void;
  onManage: () => void;
}) {
  const tr = useTranslate();
  // The names draw at once. What each says of the tab in front comes after.
  const [buttons, setButtons] = useState<ExtensionButton[]>([]);
  useEffect(() => void extensionButtons().then(setButtons).catch(() => undefined), []);
  const rows = running.map((row): Row => ({ ...row, enabled: true, ...buttons.find((button) => button.id === row.id) }));
  return (
    <div className="flex min-h-0 w-72 flex-col text-ui">
      {problem && <p role="alert" className="px-3 pt-2.5 text-destructive">{problem}</p>}
      {rows.length ? (
        <ul className="min-h-0 overflow-y-auto p-1">
          {rows.map((row) => (
            <li key={row.id} className="group flex items-center rounded-[calc(var(--radius-2xl)-var(--spacing)-1px)] hover:bg-foreground/6 focus-within:bg-foreground/6">
              <button type="button" disabled={!row.enabled} onClick={() => onPress(row.id)}
                className="flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-[inherit] px-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50">
                <ExtensionIcon src={row.icon} />
                <span className="min-w-0 flex-1 truncate" title={row.title ?? undefined}>{row.name}</span>
                {row.badge && (
                  <span className="max-w-14 shrink-0 truncate rounded px-1 text-[10px]/4 font-medium text-white tabular-nums" style={{ background: badgeColor(row.color ?? null) }}>
                    {row.badge}
                  </span>
                )}
              </button>
              {row.options && (
                <Button type="button" variant="ghost" size="icon-sm" aria-label={tr("{{0}} settings", row.name)} onClick={() => onVisit(row.options!)}
                  className="mr-1 text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:text-foreground">
                  <Settings2 className="size-3.5" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-3.5 pt-3 pb-2.5 text-muted-foreground">
          {tr("No extensions are running. Open one in the Chrome Web Store and choose Add to Carbon.")}
        </p>
      )}
      <div className="flex shrink-0 justify-between gap-1 border-t border-foreground/10 p-1">
        <FootButton onClick={() => onVisit(WEB_STORE)}>{tr("Chrome Web Store")}</FootButton>
        <FootButton onClick={onManage}>{tr("Manage")}</FootButton>
      </div>
    </div>
  );
}

function FootButton(props: React.ComponentProps<"button">) {
  return <Button type="button" variant="ghost" size="sm" {...props} className="rounded-[calc(var(--radius-2xl)-var(--spacing)-1px)] text-muted-foreground hover:text-foreground" />;
}

/// The heading over an extension's popup, and the slot under it. The popup is
/// a native view Chromium draws, which follows the slot.
function Popup({ press, name, icon, size, onBack }: { press: number; name: string; icon: string | null; size: Size | null; onBack: () => void }) {
  const tr = useTranslate();
  const slot = useRef<HTMLDivElement>(null);
  const ready = !!size;
  useEffect(() => {
    if (!ready) return;
    let sent = "";
    let seen = "";
    let frame = 0;
    // Read each frame while it is up: the panel moves with the window, the
    // zoom and its own growth, and no one observer hears of all three.
    const follow = () => {
      frame = requestAnimationFrame(follow);
      const rect = slot.current?.getBoundingClientRect();
      if (!rect?.width || !rect.height) return;
      const z = zoomLevel();
      const radius = parseFloat(getComputedStyle(slot.current!).borderBottomLeftRadius) || 0;
      const at = { x: rect.left * z, y: rect.top * z, width: rect.width * z, height: rect.height * z, radius: radius * z };
      const text = JSON.stringify(at);
      // The panel takes a few frames to settle, and a native view following
      // each would be seen jumping.
      const settled = text === seen;
      seen = text;
      if (!settled || text === sent) return;
      sent = text;
      placePopup(press, at);
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, [press, ready]);
  const z = zoomLevel();
  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-foreground/10 px-1.5 text-ui">
        <Button type="button" variant="ghost" size="icon-xs" className="rounded-full" aria-label={tr("All extensions")} onClick={onBack}><ChevronLeft className="size-3.5" /></Button>
        <ExtensionIcon src={icon} className="size-4" />
        <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
      </div>
      <div ref={slot} className={cn("min-h-0 max-w-full shrink rounded-b-[calc(var(--radius-2xl)-1px)]", !size && "grid h-28 w-72 place-items-center")}
        style={size ? { width: size.width / z, height: size.height / z } : undefined}>
        {!size && <Spinner className="size-4 text-muted-foreground" />}
      </div>
    </>
  );
}
