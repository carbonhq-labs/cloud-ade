import { useState, type ReactNode } from "react";
import { ArrowUpRight, ChevronRight, Play, RotateCcw, Square, CircleAlert, CircleCheck, CirclePause, Clock3, Laptop, Monitor, Server } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import AgentIcon from "@/components/AgentIcon";
import { ThreadActivity } from "@/components/workspace/ThreadActivity";
import { available, harness, hosts, plans, totals, type Host, type Job, type Plan, type Settings } from "./model";

export function Pick<T extends string | number>({ label, value, options, set }: {
  label: string; value: T; options: readonly T[]; set: (v: T) => void;
}) {
  return <SelectField size="sm" label={label} value={value} onChange={set}
    options={options.map(value => ({ value, label: String(value) }))} />;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex flex-wrap items-center justify-between gap-2 py-2 text-ui"><span>{label}</span>{children}</div>;
}

export function Routing({ settings: s, update }: { settings: Settings; update: (p: Partial<Settings>) => void }) {
  const options = s.host === "Automatic" ? plans : available[s.host];
  return <>
    <Field label="Machine"><Pick label="Machine" value={s.host} options={["Automatic", ...hosts]} set={host =>
      update({ host, plan: host !== "Automatic" && s.plan !== "Automatic" && !available[host].includes(s.plan) ? "Automatic" : s.plan })} /></Field>
    <Field label="Subscription"><Pick label="Subscription" value={s.plan} options={["Automatic", ...options]} set={plan => update({ plan })} /></Field>
    <Field label="Concurrent threads"><Pick label="Concurrent threads" value={s.limit} options={[1, 2, 4, 6, 8, 12, 16, 24]} set={limit => update({ limit })} /></Field>
    <Field label="At a limit"><Pick label="At a limit" value={s.fallback} options={["Ask me", "Wait for reset", "Use Work"]} set={fallback => update({ fallback })} /></Field>
    <Field label="Allow paid API keys"><Switch aria-label="Allow paid API keys" checked={s.paid} onCheckedChange={paid => update({ paid })} /></Field>
  </>;
}

export function Device({ host }: { host: Host }) {
  const Glyph = host === hosts[0] ? Laptop : host === hosts[1] ? Monitor : Server;
  return <Glyph size={14} className="shrink-0" />;
}

export function Machines({ jobs, filter, reset, offline, toggle }: { offline: boolean; toggle: () => void; jobs: Job[]; filter: (host?: Host, plan?: Plan) => void; reset: boolean }) {
  return <>
    <h3>Machines</h3>
    {hosts.map(host => {
      const group = jobs.filter(j => j.host === host);
      const n = totals(group);
      return <button key={host} className="crew-line" onClick={() => filter(host)}>
        <Device host={host} /><span className="grow">{host}<small>{host === hosts[2] && offline ? "Offline · Last seen 3 min ago" : host === "Mac mini" ? "macOS · Simulator" : host === "This Mac" ? "macOS · Local" : "Linux · Remote"}</small></span>
        <span className="sub">{n.running} running · {group.length} total</span><ChevronRight size={13} />
      </button>;
    })}
    <Button size="sm" variant="outline" className="mt-2" onClick={toggle}>{offline ? "Reconnect build server" : "Simulate build server offline"}</Button>
    {offline && <p className="sub mt-2">Running threads show their last known state. Queued work can move to another machine.</p>}
    <h3>Subscriptions</h3>
    {plans.map((plan, i) => {
      const n = totals(jobs.filter(j => j.plan === plan));
      const percent = [reset ? 100 : 0, 76, 48, 63][i];
      return <button key={plan} className="crew-line" onClick={() => filter(undefined, plan)}>
        <AgentIcon className="size-4 shrink-0" harness={harness(plan)} /><span className="grow">{plan}<small>{!percent ? "Resets at 14:30" : n.running + " running"}</small></span>
        <span className="w-24 text-right text-xs">{percent}% left<progress className="mt-1" max={100} value={percent} /></span>
        <ChevronRight size={13} />
      </button>;
    })}
  </>;
}

export function JobMark({ item }: { item: Job }) {
  if (item.state === "Running") return <ThreadActivity state="working" size={14} label="Running" />;
  if (item.state === "Needs you") return <CircleAlert size={14} className="text-accent-command"/>;
  if (item.state === "Queued") return <Clock3 size={14} />;
  if (item.state === "Stopped") return <CirclePause size={14} />;
  if (item.result === "Inconclusive") return <CircleAlert size={14} className="text-accent-command"/>;
  return <CircleCheck size={14} className="text-accent-add" />;
}

function reason(item: Job) {
  if (item.hold === "question") return "Simulator quit";
  if (item.hold === "limit") return "Plan limit";
  if (item.hold === "reset") return "Resumes at 14:30";
  return item.result ?? item.state;
}

export function ThreadMenu({ item, answer, update, reassign, offline, picker }: {
  picker: (job: Job, change: (job: Job) => void) => ReactNode;
  offline: boolean;
  item: Job; answer: () => void; update: (j: Job) => void; reassign: () => void;
}) {
  const [draft, setDraft] = useState(item);
  const { host, plan } = draft;
  const pick = (next: Plan, machine = host) => setDraft({ ...draft, host: machine, plan: next,
    ...(next !== plan && { model: undefined, effort: undefined }) });
  const editable = !item.hold && (item.state === "Queued" || item.state === "Stopped");
  return <>
    <div className="space-y-1 px-2 py-1 text-ui">
      <div className="flex items-center gap-2 font-medium"><JobMark item={item}/>{reason(item)}</div>
      {offline && <p className="sub">Build server offline · Last confirmed 3 min ago</p>}
      <div className="mt-2 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 text-xs [&>:nth-child(odd)]:text-muted-foreground [&>:nth-child(even)]:justify-self-end">
        <span>Machine</span>{editable ? <Pick label="Thread machine" value={host} options={hosts} set={v => pick(available[v][0], v)}/> :
          <span className="flex items-center gap-1"><Device host={item.host}/>{item.host}</span>}
        <span>Subscription</span>{editable ? <Pick label="Thread subscription" value={plan} options={available[host]} set={value => pick(value)} /> : <span>{item.plan}</span>}
        <span>Model</span>{picker(draft, next => {
          if (host === item.host && plan === item.plan) update(next);
          else setDraft(next);
        })}
        {item.pr && <><span>Pull request</span><span>carbonhq/desktop #{item.pr}</span></>}
      </div>
      {item.instructions && <div className="mt-3 border-t border-hairline pt-2 text-xs">
        <p className="text-muted-foreground">Instructions at launch</p>
        <p className="mt-1 leading-relaxed whitespace-pre-wrap wrap-anywhere">{item.instructions}</p>
      </div>}
    </div>
    <div className="mt-1 flex flex-col border-t border-hairline pt-1 empty:hidden [&>button]:justify-start">
      {item.state === "Needs you" && <Button size="sm" variant="ghost" onClick={answer}><CircleAlert/>Review decision</Button>}
      {editable && <Button size="sm" variant="ghost" onClick={() => update({ ...draft, state: "Queued" })}><Play/>{item.state === "Queued" ? "Save routing" : "Resume thread"}</Button>}
      {item.state === "Finished" && <Button size="sm" variant="ghost" onClick={() => update({ ...item, state: "Queued", result: undefined })}><RotateCcw/>Run again</Button>}
      {!item.hold && !(offline && item.state === "Running") && <Button size="sm" variant="ghost" onClick={reassign}><ArrowUpRight/>{item.owner ? "Hand off" : "Assign thread…"}</Button>}
      {item.state === "Running" && !offline && <Button size="sm" variant="ghost" onClick={() => update({ ...item, state: "Stopped" })}><Square/>Stop thread</Button>}
    </div>
  </>;
}
