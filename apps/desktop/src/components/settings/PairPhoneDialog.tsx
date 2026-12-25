import { useEffect, useState } from "react";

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
import { invoke, listen, LOCAL } from "@/lib/transport";
import type { RemoteAccess } from "@/types/events";

/// This machine's Remote access as its server last said, `null` until it has.
export function useRemoteAccess() {
  const [remote, setRemote] = useState<RemoteAccess | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [reads, setReads] = useState(0);

  useEffect(() => {
    let live = true;
    // An event landing during the read is newer than the read's answer.
    let heard = false;
    let unlisten: (() => void) | undefined;
    void listen<RemoteAccess>("remote_access_changed", ({ payload, server }) => {
      if (server !== LOCAL) return;
      heard = true;
      setRemote(payload);
      setUnread(null);
    })
      .then(async (off) => {
        if (!live) return off();
        unlisten = off;
        const now = await invoke<RemoteAccess>("get_remote_access", {}, LOCAL);
        if (live && !heard) setRemote(now);
      })
      .catch((e) => live && !heard && setUnread(String(e)));
    return () => {
      live = false;
      unlisten?.();
    };
  }, [reads]);

  const reread = () => {
    setUnread(null);
    setReads((n) => n + 1);
  };
  return { remote, unread, reread };
}

/// Pairs an iPhone with this machine: turns Remote access on if the reader
/// says so, then shows the QR the phone scans. The code carries the token, so
/// callers mount this only while it is open, which takes the code off the page
/// the moment it closes, with no closing animation to outlive it.
export default function PairPhoneDialog({ onClose }: { onClose: () => void }) {
  const { remote, unread, reread } = useRemoteAccess();
  const [turningOn, setTurningOn] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const [noCode, setNoCode] = useState<string | null>(null);
  const [asks, setAsks] = useState(0);
  // Radix hands focus back to a `DialogTrigger`, which a dialog mounted open has none of.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const address = remote?.on ? remote.address : null;

  useEffect(() => {
    if (remote?.on) setTurningOn(false);
  }, [remote]);

  // Keyed on the address, so a code goes as soon as Remote access does.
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

  const down = remote?.on && !address ? remote.error : null;
  const problem = turningOn ? null : (refused ?? unread ?? down ?? noCode);
  const retry = () => {
    if (refused || down) turnOn();
    else if (unread) reread();
    else setAsks((n) => n + 1);
  };

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="max-w-80"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          opener?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Pair an iPhone</DialogTitle>
          <DialogDescription>
            Follow and steer {LOCAL_MACHINE_LOWER}'s sessions from Carbon for iOS, while {LOCAL_MACHINE_LOWER} is awake.
          </DialogDescription>
        </DialogHeader>
        {problem ? (
          <>
            <p role="alert" className="text-ui break-words text-destructive">{problem}</p>
            <Button variant="secondary" className="justify-self-end" onClick={retry}>Try again</Button>
          </>
        ) : remote && !remote.on && !turningOn ? (
          <>
            <p className="text-ui">
              This needs Remote access, which is off. It gives {LOCAL_MACHINE_LOWER} a public address that only devices with its
              token can use. It stays on until you turn it off under {LOCAL_MACHINE} in Devices.
            </p>
            <Button className="justify-self-end" onClick={turnOn}>Turn on Remote access</Button>
          </>
        ) : address ? (
          <>
            {/* White under the code whatever the theme: a scanner reads dark on light. */}
            <div className="flex aspect-square min-w-0 items-center justify-center rounded-lg bg-white p-3">
              {svg ? (
                <img alt="Pairing QR code" className="size-full" src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`} />
              ) : (
                <Spinner className="size-4 text-black/40" />
              )}
            </div>
            {remote?.error && <p role="status" className="text-ui break-words text-muted-foreground">{remote.error}</p>}
            <ol className="flex list-decimal flex-col gap-1 pl-4 text-ui">
              <li>
                In Carbon on your iPhone, tap <b className="font-medium">Scan QR code</b>. If the app already has a server, it's in Settings.
              </li>
              <li>
                Scan this code, then tap <b className="font-medium">Add</b>.
              </li>
            </ol>
            <p className="text-ui text-muted-foreground">
              Anyone who scans this code can use {LOCAL_MACHINE_LOWER}. Keep it private.
            </p>
          </>
        ) : (
          <p role="status" className="flex items-center gap-2 text-ui text-muted-foreground">
            <Spinner className="size-3.5 shrink-0" />
            {remote || turningOn ? "Starting Remote access. The first time takes about 30 seconds." : "Checking Remote access…"}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
