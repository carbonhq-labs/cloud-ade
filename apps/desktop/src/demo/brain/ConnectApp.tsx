import { useState } from "react";
import { ChevronRight, FileText, Folder } from "./icons";

import Segmented from "@/components/Segmented";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import Spinner from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { appLabel } from "./AddSource";
import { count, CUSTOMER_APPS, number, PERSONAL, SYNCED, type Source } from "./data";
import { Card, Guarded, Meter, ServiceIcon, Tile } from "./parts";
import { BRAIN } from "./settingsTab";
import { useBrain, useLater } from "./store";

export function ConnectApp({ service, customers }: { service: string; customers?: boolean }) {
  const { sources, set, open, go, say, record, owner } = useBrain();
  const later = useLater();
  const [waiting, setWaiting] = useState(false);
  const label = appLabel(service);
  const synced = !!SYNCED[service];
  const personal = PERSONAL.includes(service);
  const existing = sources.find(s => s.service === service);
  const finish = () => {
    if (existing) {
      set(s => ({ sources: s.sources.map(x => x.id === existing.id ? { ...x, status: x.kind === "live" ? "live" : "current", problem: undefined, updated: "Just now" } : x) }));
      go({ at: "source", id: existing.id });
      return say(`Signed in to ${label} again.`);
    }
    record(`connected ${label}`);
    if (synced) return open({ kind: "scope", service });
    const id = `s-${service}`;
    set(s => ({ sources: [...s.sources, { id, name: label, kind: "live", service, detail: "Read when an agent asks", pages: 0, status: "live", updated: "Just now", feeds: [], visibility: personal ? "me" : "workspace", personal }] }));
    if (customers && CUSTOMER_APPS.includes(service)) open(null);
    else go({ at: "source", id });
    say(`${label} is connected. Agents can read it now.`);
  };
  return <DialogContent dismissible={!waiting}>
    <DialogHeader><div className="mb-1"><Tile><ServiceIcon id={service} /></Tile></div><DialogTitle>{existing ? `${label} is connected` : `Connect ${label}`}</DialogTitle>
      <DialogDescription>{personal ? "Only for you. It never acts for anyone else, and nothing is copied." : synced ? "Nothing is copied when you connect. You choose what to sync next." : "Agents read it when a question needs it. Nothing is copied into the Brain."}</DialogDescription></DialogHeader>
    {waiting ? <div role="status" className="flex items-center gap-2 text-ui"><Spinner className="size-4" />Waiting for {label} in your browser…</div>
      : <p className="text-ui text-muted-foreground">You sign in with {label} in your browser. {personal ? "" : "It then works for everyone in the workspace. "}Disconnecting stops access at once.</p>}
    <div className="flex justify-end gap-2">
      {waiting ? <Button variant="ghost" onClick={() => { setWaiting(false); open(null); }}>Cancel</Button> : <Button variant="ghost" onClick={() => open(existing ? null : { kind: "add", customers })}>{existing ? "Close" : "Back"}</Button>}
      {existing && !waiting && <Button variant="outline" onClick={() => go({ at: "source", id: existing.id })}>Open</Button>}
      <Guarded allowed={owner || personal} reason="Owners connect apps for the workspace" disabled={waiting} onClick={() => { setWaiting(true); later(finish, 1400); }}>{existing ? "Sign in again" : "Continue in browser"}</Guarded>
    </div>
  </DialogContent>;
}

/// Everything, some folders or single documents, with the price in pages before anything starts.
export function ChooseScope({ service }: { service: string }) {
  const { sources, set, open, openSettings, go, say, record, left, total } = useBrain();
  const { label, follows, tree } = SYNCED[service];
  const existing = sources.find(s => s.service === service);
  const [everything, setEverything] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [opened, setOpened] = useState<string[]>([]);
  const all = tree.reduce((sum, f) => sum + f.pages, 0);
  const size = everything ? all : tree.reduce((sum, f) => sum + (picked.includes(f.name) ? f.pages : (f.children ?? []).filter(c => picked.includes(c.name)).reduce((n, c) => n + c.pages, 0)), 0);
  const room = left + (existing?.pages ?? 0);
  const over = size > room;
  const toggle = (name: string, children: string[] = []) => setPicked(list => list.includes(name) ? list.filter(n => n !== name) : [...list.filter(n => !children.includes(n)), name]);
  const start = () => {
    const id = existing?.id ?? `s-${service}`;
    const source: Source = { id, name: label, kind: "sync", service, detail: everything ? "Everything" : count(picked.length, "selection"), scope: everything ? "Everything" : picked.join(", "), pages: 0, target: size, status: "syncing", updated: "Now", feeds: ["playbooks", "customers"], visibility: follows ? "source" : "me" };
    set(s => ({ sources: existing ? s.sources.map(x => x.id === id ? source : x) : [source, ...s.sources] }));
    record(`started syncing ${label}`);
    go({ at: "source", id });
    say("The import runs in Carbon Cloud. Your Mac can sleep.");
  };
  const row = "flex min-h-9 items-center gap-2 px-3 text-ui";
  return <DialogContent className="flex max-h-[88dvh] max-w-lg flex-col">
    <DialogHeader><DialogTitle>Choose what to sync from {label}</DialogTitle><DialogDescription>{follows ? `People find only what they can open in ${label}.` : `${label} doesn’t say who can open a page, so only you see these until you share them.`}</DialogDescription></DialogHeader>
    <Segmented label="Scope" className="self-start" value={everything ? "all" : "some"} onPick={v => setEverything(v === "all")} options={[{ value: "some", label: "Choose" }, { value: "all", label: "Everything" }]} />
    <Card className={cn("min-h-0 overflow-y-auto py-1", everything && "opacity-50")} inert={everything || undefined}>
      {tree.map(folder => {
        const whole = everything || picked.includes(folder.name);
        const isOpen = opened.includes(folder.name);
        return <div key={folder.name}>
          <div className={row}>
            {folder.children ? <Button size="icon-xs" variant="ghost" aria-label={`${isOpen ? "Close" : "Open"} ${folder.name}`} aria-expanded={isOpen} onClick={() => setOpened(list => isOpen ? list.filter(n => n !== folder.name) : [...list, folder.name])}><ChevronRight className={cn("transition-transform", isOpen && "rotate-90")} /></Button> : <span className="w-6" />}
            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2"><input type="checkbox" className="size-3.5 accent-foreground" checked={whole} onChange={() => toggle(folder.name, folder.children?.map(c => c.name))} /><Folder aria-hidden className="size-4 text-muted-foreground" /><span className="truncate font-medium">{folder.name}</span></label>
            <span className="text-muted-foreground tabular-nums">{number(folder.pages)}</span></div>
          {isOpen && folder.children?.map(child => <div key={child.name} className={cn(row, "pl-14")}><label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2"><input type="checkbox" className="size-3.5 accent-foreground" disabled={whole} checked={whole || picked.includes(child.name)} onChange={() => toggle(child.name)} /><FileText aria-hidden className="size-4 text-muted-foreground" /><span className="truncate">{child.name}</span></label><span className="text-muted-foreground tabular-nums">{number(child.pages)}</span></div>)}
        </div>;
      })}
    </Card>
    <div className="grid gap-2 text-ui"><div className="flex justify-between gap-3 tabular-nums"><span>{size ? `About ${count(size, "page")}` : "Nothing chosen yet"}</span><span className="text-muted-foreground">{number(room)} left</span></div>
      <Meter limit value={total - room + size} max={total} label="Plan after this import" />
      {over && <p role="alert" className="text-destructive">That is {number(size - room)} more than the plan has left. Choose less, or make room first.</p>}
      {!over && size > 100_000 && <p className="text-muted-foreground">A first import this big can take a day or more. What is in can be found while the rest arrives.</p>}</div>
    <div className="flex justify-end gap-2">{over && <Button variant="outline" onClick={() => openSettings(BRAIN)}>See the plan</Button>}<Button variant="ghost" onClick={() => open(null)}>Cancel</Button><Button disabled={!size || over} onClick={start}>Start syncing</Button></div>
  </DialogContent>;
}
