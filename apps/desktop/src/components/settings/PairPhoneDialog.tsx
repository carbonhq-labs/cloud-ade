import { useTranslate } from "@/lib/i18n";
import { useEffect, useState } from "react";

import CommandChip from "@/components/settings/CommandChip";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import Spinner from "@/components/ui/spinner";
import { LOCAL_MACHINE, LOCAL_MACHINE_LOWER } from "@/lib/platform";
import { useLocalServer } from "@/lib/servers";
import { invoke, listen, LOCAL } from "@/lib/transport";
import type { RemoteAccess } from "@/types/events";

/// This machine's Remote access as its server last said, `null` until it has.
/// `current` is false from a dropped connection until the server has said again.
export function useRemoteAccess() {
  const [remote, setRemote] = useState<RemoteAccess | null>(null);
  const [current, setCurrent] = useState(false);
  const [unread, setUnread] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  const local = useLocalServer();
  const lost = !!local && local.status !== "connected";

  useEffect(() => {
    if (lost) {
      setCurrent(false);
      return;
    }
    let live = true;
    // Bumped by an event and by a later read, both newer than a read still out.
    let newest = 0;
    const offs: (() => void)[] = [];
    const heard = (now: RemoteAccess) => {
      setRemote(now);
      setCurrent(true);
      setUnread(null);
    };
    const read = async () => {
      const ask = ++newest;
      try {
        const now = await invoke<RemoteAccess>("get_remote_access", {}, LOCAL);
        if (live && ask === newest) heard(now);
      } catch (e) {
        if (live && ask === newest) setUnread(String(e));
      }
    };
    const on = async <T,>(event: string, handle: (payload: T) => void) => {
      const off = await listen<T>(event, ({ payload, server }) => {
        if (server === LOCAL) handle(payload);
      });
      if (live) offs.push(off);
      else off();
    };
    void Promise.all([
      on<RemoteAccess>("remote_access_changed", (now) => {
        newest++;
        heard(now);
      }),
      // A change made while the connection was down is never sent again.
      on("live_state", () => void read()),
    ]).then(() => {
      if (live) void read();
    });
    return () => {
      live = false;
      for (const off of offs) off();
    };
  }, [reads, lost]);

  const reread = () => {
    setUnread(null);
    setReads((n) => n + 1);
  };
  return { remote, current, lost, unread, reread };
}

/// Pairs an iPhone with this machine: turns Remote access on if the reader
/// says so, then shows the QR the phone scans. The code carries the token, so
/// callers mount this only while it is open, which takes the code off the page
/// the moment it closes, with no closing animation to outlive it.
export default function PairPhoneDialog({ onClose }: { onClose: () => void }) {
  const tr = useTranslate();
  const { remote, current, lost, unread, reread } = useRemoteAccess();
  const [turningOn, setTurningOn] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const [noCode, setNoCode] = useState<string | null>(null);
  const [asks, setAsks] = useState(0);
  // Radix hands focus back to a `DialogTrigger`, which a dialog mounted open has none of.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const address = current && !lost && remote?.on ? remote.address : null;

  useEffect(() => {
    if (!remote?.on) return;
    setTurningOn(false);
    setRefused(null);
  }, [remote]);

  // Keyed on the address, so a code goes as soon as Remote access or the
  // connection does, and a new one is asked for once it is back.
  useEffect(() => {
    if (!address) return;
    let live = true;
    void invoke<string>("remote_access_qr", {}, LOCAL)
      .then((qr) => live && setSvg(qr))
      .catch((e) => live && setNoCode(String(e)));
    return () => {
      live = false;
      setSvg(null);
      setNoCode(null);
    };
  }, [address, asks]);

  const turnOn = () => {
    setRefused(null);
    setTurningOn(true);
    void invoke("set_remote_access", { on: true }, LOCAL).catch((e) => {
      setTurningOn(false);
      setRefused(String(e));
    });
  };

  // Only the app's own server hands out a code; a `carbon-serve` started by
  // hand answers `unknown command`.
  const standalone = !!unread?.includes("unknown command");
  let failure: { why: string; retry: () => void } | null = null;
  if (lost || turningOn) failure = null;
  // Ahead of the rest: trying those again restarts Remote access, dropping
  // every device it already serves.
  else if (address) failure = noCode ? { why: noCode, retry: () => setAsks((n) => n + 1) } : null;
  else if (refused) failure = { why: refused, retry: turnOn };
  else if (unread && !standalone) failure = { why: unread, retry: reread };
  else if (current && remote?.on && remote.error) failure = { why: remote.error, retry: turnOn };
  const off = current && !lost && !turningOn && !failure && !remote?.on;

  // One region drawn all along, so each step is announced, the code included.
  const ready = !!address && !failure && !!svg;
  let status: string | null = null;
  if (lost) status = `The connection to ${LOCAL_MACHINE_LOWER}'s Carbon server is lost. Waiting for it to come back.`;
  else if (failure || off || standalone) status = null;
  else if (ready) status = remote?.error ?? "The QR code is ready to scan.";
  else if (address) status = "Getting the QR code…";
  else if (current || turningOn) status = "Starting Remote access. The first time takes about 30 seconds.";
  else status = "Checking Remote access…";
  // The code says the rest itself.
  const quiet = !status || (!!address && !(ready && remote?.error));

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        // Taller than the smallest window, 480px, once the code is up.
        className="max-h-[90dvh] max-w-80 overflow-y-auto"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          opener?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{tr("Pair an iPhone")}</DialogTitle>
          <DialogDescription>
            {tr("Follow and steer")} {LOCAL_MACHINE_LOWER}{tr("'s sessions from Carbon for iOS, while")} {LOCAL_MACHINE_LOWER} {tr("is awake.")}
          </DialogDescription>
        </DialogHeader>
        <p role="status" className={quiet ? "sr-only" : "flex items-center gap-2 text-ui text-muted-foreground"}>
          {!quiet && !ready && <Spinner className="size-3.5 shrink-0" />}
          <span className="min-w-0 break-words">{status}</span>
        </p>
        {standalone && !lost && !address ? (
          <>
            <p role="alert" className="text-ui">
              {LOCAL_MACHINE} {tr("runs a standalone Carbon server, which shows its QR code in the terminal. Run this there:")}
            </p>
            <CommandChip command="carbon server pair" />
          </>
        ) : failure ? (
          <>
            <p role="alert" className="text-ui break-words text-destructive">{failure.why}</p>
            <Button variant="secondary" className="justify-self-end" onClick={failure.retry}>{tr("Try again")}</Button>
          </>
        ) : off ? (
          <>
            <p className="text-ui">
              {tr("This needs Remote access, which is off. It gives")} {LOCAL_MACHINE_LOWER} {tr("a public address that only devices with its token can use. It stays on until you turn it off under")} {LOCAL_MACHINE} {tr("in Devices.")}
            </p>
            <Button className="justify-self-end" onClick={turnOn}>{tr("Turn on Remote access")}</Button>
          </>
        ) : address && (
          <>
            {/* White under the code whatever the theme: a scanner reads dark on light. */}
            <div className="flex aspect-square min-w-0 items-center justify-center rounded-lg bg-white p-3">
              {svg ? (
                <img alt={tr("Pairing QR code")} className="size-full" src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`} />
              ) : (
                <Spinner className="size-4 text-black/40" />
              )}
            </div>
            <ol className="flex list-decimal flex-col gap-1 pl-4 text-ui">
              <li>
                {tr("In Carbon on your iPhone, tap")} <b className="font-medium">{tr("Scan QR code")}</b>{tr(". If the app already has a server, it's in Settings.")}
              </li>
              <li>
                {tr("Scan this code, then tap")} <b className="font-medium">{tr("Add")}</b>.
              </li>
            </ol>
            <p className="text-ui text-muted-foreground">
              {tr("Anyone who scans this code can use")} {LOCAL_MACHINE_LOWER}{tr(". Keep it private.")}
            </p>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
