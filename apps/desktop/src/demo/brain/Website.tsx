import { useState } from "react";

import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import Segmented from "@/components/Segmented";
import { SelectField } from "@/components/ui/select-field";
import { count, number, type Visibility } from "./data";
import { Field, VisibilityField } from "./parts";
import { useBrain } from "./store";

const PRIVATE = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|\[)|\.(local|internal)$/;

/// The host and path of an address, or why it can't be read. Empty while there is nothing to judge.
export function readAddress(text: string): { url?: URL; problem?: string } {
  const typed = text.trim();
  if (!typed) return {};
  let url: URL;
  try { url = new URL(/^https?:\/\//.test(typed) ? typed : `https://${typed}`); } catch { return { problem: "That isn’t a web address." }; }
  if (PRIVATE.test(url.hostname)) return { problem: "That address is on a private network. Only public pages can be read." };
  if (!/\.[a-z]{2,}$/i.test(url.hostname)) return typed.includes(".") ? { problem: "That isn’t a web address." } : {};
  return { url };
}

const SITE = 120;
type Refresh = "Every day" | "Every week" | "Only when I ask";

export default function Website({ initial = "" }: { initial?: string }) {
  const { set, open, say, go, record, left } = useBrain();
  const [address, setAddress] = useState(initial);
  const [whole, setWhole] = useState(true);
  const [refresh, setRefresh] = useState<Refresh>("Every day");
  const [visibility, setVisibility] = useState<Visibility>("workspace");
  const { url, problem } = readAddress(address);
  const size = whole ? SITE : 3;
  const over = size > left;
  const add = () => {
    if (!url || over) return;
    const id = `s-${crypto.randomUUID()}`;
    set(s => ({ sources: [{ id, name: whole ? url.hostname : url.hostname + url.pathname, kind: "website", detail: whole ? "Whole site" : "One page", pages: 0, target: size, status: "syncing", updated: "Now", feeds: ["business"], visibility, refresh }, ...s.sources] }));
    record(`added ${url.hostname}`);
    go({ at: "source", id });
    say("Reading the site. Finished pages can be found right away.");
  };
  return <DialogContent>
    <DialogHeader><DialogTitle>Add a website</DialogTitle><DialogDescription>The Brain reads its public pages and keeps them current.</DialogDescription></DialogHeader>
    <form className="grid gap-4" onSubmit={e => { e.preventDefault(); add(); }}>
      <Field label="Address">{id => <Input id={id} autoFocus inputMode="url" placeholder="carbonhq.sh" value={address} aria-invalid={!!problem} aria-describedby={`${id}-problem`} onChange={e => setAddress(e.target.value)} />}</Field>
      {problem && <p role="alert" className="-mt-2 text-ui text-destructive">{problem}</p>}
      <div className="flex items-center justify-between gap-3"><span className="text-ui font-medium">Read</span><Segmented label="Read" value={whole ? "site" : "page"} onPick={v => setWhole(v === "site")} options={[{ value: "site", label: "Whole site" }, { value: "page", label: "This page" }]} /></div>
      <div className="flex items-center justify-between gap-3"><span className="text-ui font-medium">Read again</span><SelectField<Refresh> label="Read again" size="sm" value={refresh} onChange={setRefresh} options={(["Every day", "Every week", "Only when I ask"] as const).map(value => ({ value, label: value }))} /></div>
      <VisibilityField value={visibility} onChange={setVisibility} />
      <p className={over ? "text-ui text-destructive" : "text-ui text-muted-foreground"} role={over ? "alert" : undefined}>
        {over ? `This needs about ${count(size, "page")} and the plan has ${number(left)} left.` : `Uses about ${count(size, "page")}. ${number(left)} left in the plan.`}</p>
      <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => open({ kind: "add" })}>Back</Button><Button type="submit" disabled={!url || over}>Add website</Button></div>
    </form>
  </DialogContent>;
}
