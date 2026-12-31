import type { ReactNode } from "react";
import {
  ArrowUpRight, Check, ChevronDown, ChevronRight, ChevronUp, CircleCheck, CircleDashed, Cloud, Ellipsis, Files, GitBranch,
  GitCommitHorizontal, GitPullRequest, Laptop, Maximize2, MessageSquare, MonitorSmartphone, RefreshCw, SquareTerminal, X,
} from "lucide-react";
import { AddTab, ChatIcon, ItemTab } from "@/components/app/Tabs";
import { ScaledWindow } from "@/components/illustrations/ScaledWindow";
import { useCopy, type Text } from "./copy";
import { AppWindow, AtomRow, Composer, Dots, Pull, Stance, ThreadRow, Tool, Transcript, Turn, Worked, appStyles as a } from "./AppWindow";

const PANEL = 344;

/// The app at a laptop's size, in English on both editions as the app itself is. Inert: a focused control would take the arrow
/// keys the deck turns slides with.
export function Frame({ label, width, height = Math.round((width * 710) / 944), children }: { label: Text; width: number; height?: number; children: ReactNode }) {
  const { t } = useCopy();
  return (
    <div role="img" aria-label={t(...label)}>
      <div inert>
        <ScaledWindow width={width} height={height}>{children}</ScaledWindow>
      </div>
    </div>
  );
}

function PullPanel() {
  return (
    <div className={a.pull}>
      <div className={a.pullBar}>
        <span className={a.control} data-on>Overview</span>
        <span className={a.control}>Diff</span>
        <span className="flex-1" />
        <span className={a.control}><GitPullRequest /><ChevronDown className="ml-1 size-3!" /></span>
        <span><Ellipsis /></span>
      </div>
      <div className={a.pullBody}>
        <h2>Stop stuck tasks</h2>
        <div className={a.by}><span>matthieu</span><span>carbon#44</span><span>12m</span></div>
        <div className={a.grid}>
          <span><GitPullRequest />Status</span>
          <div><GitPullRequest className="text-accent-add" />Ready to merge<ChevronDown className="size-2.5! text-(--pr-muted)" /></div>
          <span><CircleCheck />Checks</span>
          <div><Check className="text-accent-add" />3 passed</div>
          <span><GitBranch />Branch</span>
          <div>
            <span className="truncate">stuck-turn</span><ChevronRight className="text-(--pr-muted)" />main
            <span className="tabular-nums"><span className="text-accent-add">+275</span> <span className="text-destructive">−70</span></span>
          </div>
          <span><MessageSquare />Thread</span>
          <div><Laptop className="text-(--pr-muted)" />Stuck turn</div>
          <span><CircleDashed />Issue</span>
          <div>#41</div>
        </div>
        <p className={a.pullText}>A turn no longer waits on a background task that never reports back. Both are stopped when the result lands.</p>
        <div className={a.section}>
          <div className={a.sectionHead}>Checks <ChevronDown /><span className="ml-auto">3 passed</span></div>
          {["Greptile Review", "Vercel", "Tests"].map((name) => (
            <div key={name} className={a.check}><Check className="text-accent-add" />{name}<ArrowUpRight /></div>
          ))}
        </div>
        <div className={a.section}>
          <div className={a.filters}><span>Activity</span><span data-on>All</span><span>Comments</span><span>Agents &amp; bots</span></div>
          <div className={a.event}><GitPullRequest /><span>matthieu opened this pull request · 12m</span></div>
          <div className={a.event}><GitCommitHorizontal /><span>matthieu committed Count a finished task once <b>9f3c1ae</b> · 4m</span></div>
        </div>
      </div>
    </div>
  );
}

export function WorkspaceWindow() {
  return (
    <Frame label={["The Carbon app: Atoms and threads on the left, a conversation with an agent, and its pull request on the right", "L’app Carbon : Atoms et threads à gauche, une conversation avec un agent et sa pull request à droite"]} width={1130}>
      <AppWindow
        tabs={<><ItemTab icon={<ChatIcon />} label="Stuck turn" active /><AddTab /></>}
        atoms={
          <>
            <AtomRow look="tripod" tint="blue" name="Scout" agent="claude" preview="Two new issues came in overnight" activity="reading" />
            <AtomRow look="halo" tint="orange" name="Archie" agent="codex" preview="The docs match the last release" age="2h" />
          </>
        }
        threads={
          <>
            <ThreadRow title="Stuck turn" project="carbon" agent="claude" age="now" pull={<Pull number={44} />} active />
            <ThreadRow title="Tag open issues" project="carbon" agent="codex" activity="running" />
            <ThreadRow title="Fix PR comments" project="carbon" agent="claude" machine="cloud" activity="editing" pull={<Pull number={42} state="running" />} />
            <ThreadRow title="Add a speedrun" project="carbonhq.sh" agent="pi" age="5m" mark="unread" />
            <ThreadRow title="Cut the teaser" project="launch-video" agent="fx" age="12m" mark="asking" />
            <ThreadRow title="Theme picker" project="carbon" agent="grok" machine="server" age="18h" pull={<Pull number={39} />} />
            <ThreadRow title="Tags as chips" project="carbonhq.sh" agent="claude" age="2d" pull={<Pull number={17} state="merged" />} />
            <ThreadRow title="Clamp bubbles" project="carbon" agent="codex" age="3d" pull={<Pull number={36} state="merged" />} />
          </>
        }
        panelWidth={PANEL}
        panelBar={
          <>
            <ItemTab icon={<GitPullRequest className="size-3.5 shrink-0 text-accent-add" />} label="#44" active fixed />
            <AddTab />
            <span className="flex-1" />
            <Tool><RefreshCw className="size-3" /></Tool>
            <Tool><Maximize2 className="size-4" /></Tool>
            <Tool><X className="size-4" /></Tool>
          </>
        }
        panel={<PullPanel />}
      >
        <Transcript>
          <Turn prompt="why does the turn stay open?">
            <Worked time="2m 14s" />
            <p>
              Two background tasks never reported back, so the turn waited on them forever. Both are stopped when the
              result lands now, and the panel reads what is still running from the live list.
            </p>
          </Turn>
          <Turn prompt="push it and open a PR">
            <Worked time="48s" />
            <p>Pushed to PR #44. Greptile left one comment: a task that ends by itself was counted twice.</p>
          </Turn>
          <Turn prompt="fix it, and add a test">
            <Worked time="1m 32s" />
            <p>Fixed, with a test that fails without the change. All three checks pass, so the merge is yours.</p>
          </Turn>
        </Transcript>
        <Composer agent="claude" model="Opus 5.5" effort="High" usage={{ full: 31, tokens: "98K", cost: "$0.39" }}>
          <span className="flex h-7 items-center gap-1.5 px-1.5">
            <Laptop className="size-3.5" /><span className="size-1.5 rounded-full bg-accent-add" /><ChevronUp className="size-3 opacity-60" />
          </span>
          <Stance />
        </Composer>
      </AppWindow>
    </Frame>
  );
}

const CPU = [12, 14, 13, 22, 48, 71, 64, 58, 77, 83, 69, 74, 61, 42, 55, 79, 86, 72, 66, 70, 58, 63];
const MEMORY = [31, 31, 32, 34, 37, 41, 43, 44, 47, 49, 50, 52, 52, 51, 53, 55, 56, 56, 57, 57, 58, 58];

function Usage({ label, detail, points }: { label: string; detail: string; points: number[] }) {
  return (
    <div>
      <div className="flex justify-between"><span>{label}</span><span>{detail}</span></div>
      <svg aria-hidden className="block h-7 w-full" preserveAspectRatio="none" viewBox="0 0 260 32">
        <polyline fill="none" stroke="#4869f6" strokeWidth="1.5"
          points={points.map((v, i) => `${Math.round((2600 * i) / (points.length - 1)) / 10},${Math.round(310 - 3 * v) / 10}`).join(" ")} />
      </svg>
    </div>
  );
}

/// The composer's machine menu, open on a Cloud thread as the app draws it.
function MachineMenu() {
  return (
    <div className="absolute bottom-[52px] left-[138px] z-10 w-72 rounded-xl border border-border bg-popover text-ui text-foreground shadow-lg">
      <div className="flex items-center gap-1.5 px-3 py-2">
        <span className="mr-auto font-medium">Cloud</span>
        <span className="size-1.5 rounded-full bg-accent-add" /><span className="text-muted-foreground">Awake</span>
      </div>
      <div className="grid gap-1.5 pb-3 text-xs tabular-nums text-muted-foreground [&>*]:px-3">
        <p className="-mt-2 pb-0.5">4 vCPU · 8 GB · 40 GB disk</p>
        <div className="flex justify-between border-y border-border py-2"><span>Refresh</span><span>1s</span></div>
        <Usage label="CPU" detail="63%" points={CPU} />
        <Usage label="Memory" detail="4.6 of 8 GB" points={MEMORY} />
        <div className="flex justify-between"><span>Disk</span><span>11.2 of 40 GB</span></div>
        <div className="mx-3 h-1.5 overflow-hidden rounded-full bg-foreground/10 px-0!"><div className="h-full w-[28%] bg-[#4869f6]" /></div>
      </div>
      <div className="border-t border-border p-1">
        <div className="flex min-h-7 items-center gap-2 px-2"><MonitorSmartphone className="size-3.5 text-muted-foreground" />Move to a device<ChevronRight className="ml-auto size-3 opacity-60" /></div>
      </div>
    </div>
  );
}

export function CloudWindow() {
  return (
    <Frame label={["A thread running on Carbon Cloud, with its machine's CPU, memory and disk", "Un thread sur Carbon Cloud, avec le processeur, la mémoire et le disque de sa machine"]} width={1010}>
      <AppWindow
        tabs={<><ItemTab icon={<ChatIcon />} label="Usage billing" active /><AddTab /></>}
        atoms={
          <>
            <AtomRow look="tripod" tint="blue" name="Scout" agent="claude" preview="Two new issues came in overnight" age="1h" />
            <AtomRow look="halo" tint="orange" name="Archie" agent="codex" preview="Updating the billing guide" activity="editing" />
          </>
        }
        threads={
          <>
            <ThreadRow title="Usage billing" project="carbon" agent="claude" machine="cloud" activity="running" active />
            <ThreadRow title="Hunt flaky tests" project="carbon" agent="codex" machine="cloud" activity="reading" />
            <ThreadRow title="Postgres upgrade" project="carbon" agent="claude" machine="cloud" activity="editing" />
            <ThreadRow title="Faster search" project="carbon" agent="grok" machine="cloud" age="8m" mark="unread" pull={<Pull number={51} />} />
            <ThreadRow title="French invoices" project="carbon" agent="claude" machine="cloud" age="2h" pull={<Pull number={48} state="merged" />} />
            <ThreadRow title="Pricing copy" project="carbonhq.sh" agent="pi" age="1d" pull={<Pull number={19} />} />
          </>
        }
      >
        <Transcript>
          <Turn>
            <p>The new tables and the meter are in. The backfill is next, and it will take a while to run.</p>
          </Turn>
          <div className="grid gap-3">
            <div className={a.move}><span><Cloud size={13} />Cloud handoff</span></div>
            <div className="flex items-center justify-center gap-2 text-xs text-muted-foreground"><Check className="size-3.5" />Cloud machine ready</div>
          </div>
          <Turn prompt="run the backfill, fix what breaks, then open a PR. closing my laptop">
            <div>
              <div className="flex items-center gap-[7px]"><span className={a.shine}>Working for 41m 8s</span><Dots state="running" /></div>
              <div className="pt-[5px]">
                <div className={a.line}><SquareTerminal />Ran the backfill on 1,204 accounts</div>
                <div className={a.line}><Files />Read 3 files</div>
                <div className={a.line}><GitBranch />Edited 2 files<span className="text-accent-add">+38</span><span className="text-destructive">−21</span></div>
                <div className={a.line}><SquareTerminal /><span className={a.shine}>Running command</span></div>
              </div>
            </div>
          </Turn>
        </Transcript>
        <div className="relative">
          <MachineMenu />
          <Composer running agent="claude" model="Opus 5.5" effort="High" usage={{ full: 46, tokens: "1.2M", cost: "$4.10" }}>
            <span className="flex h-7 items-center gap-1.5 rounded-full bg-muted px-1.5 text-foreground">
              <Cloud className="size-3.5" />Cloud<span className="size-1.5 rounded-full bg-accent-add" /><ChevronUp className="size-3 opacity-60" />
            </span>
            <Stance />
          </Composer>
        </div>
      </AppWindow>
    </Frame>
  );
}
