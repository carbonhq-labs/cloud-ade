import type { ReactNode } from "react";
import { ChevronRight, ChevronUp, Cloud, MonitorSmartphone, X } from "lucide-react";
import { ClaudeGlyph } from "@/components/ClaudeGlyph";
import { FxGlyph } from "@/components/FxGlyph";
import { GreptileGlyph } from "@/components/GreptileGlyph";
import { OpenAIGlyph } from "@/components/OpenAIGlyph";
import { PiGlyph } from "@/components/PiGlyph";
import { AssistantText, Composer, ToolGroup, Transcript, Turn, UserBubble } from "@/components/app/Chat";
import Orb from "@/components/app/Orb";
import Panel, {
  CheckPassed, CheckRow, CommentRow, PrMergedGlyph, PrOpenGlyph, PrRow, Readiness, Section, VercelMark,
} from "@/components/app/Panel";
import Sidebar, { GroupBreak, ProjectRow, SessionRow } from "@/components/app/Sidebar";
import { AddTab, ChatIcon, ItemTab } from "@/components/app/Tabs";
import Window from "@/components/app/Window";
import { ChangesGlyph, GlobeGlyph, TerminalGlyph } from "@/components/app/glyphs";
import { ScaledWindow } from "@/components/illustrations/ScaledWindow";

const PANEL = 344;

/// The app as the site draws it, at a laptop's size. Inert: a focused control
/// would take the arrow keys the deck turns slides with.
function Frame({ label, width, children }: { label: string; width: number; children: ReactNode }) {
  return (
    <div role="img" aria-label={label}>
      <div inert>
        <ScaledWindow width={width} height={Math.round((width * 710) / 944)}>{children}</ScaledWindow>
      </div>
    </div>
  );
}

function Tool({ children }: { children: ReactNode }) {
  return <span className="grid size-7 place-items-center text-muted-foreground">{children}</span>;
}

/// A thread's row, titled by its agent's mark.
const Thread = (props: Parameters<typeof SessionRow>[0]) => <SessionRow nested {...props} />;

export function WorkspaceWindow() {
  return (
    <Frame label="The Carbon app: threads on the left, a conversation with an agent, and its pull request on the right" width={1130}>
      <Window
        className="h-full w-full"
        sidebar={
          <Sidebar>
            <ProjectRow name="carbon" />
            <Thread title="Stuck turn" pr={<PrOpenGlyph />} trailing="now" active />
            <Thread title="Tag open issues" pr={<ClaudeGlyph className="size-3.5" />} trailing={<Orb />} />
            <Thread title="Fix PR comments" pr={<OpenAIGlyph className="size-3.5" />} trailing={<Orb />} />
            <Thread title="Theme picker" pr={<PrOpenGlyph />} trailing="18h" />
            <Thread title="Clamp bubbles" pr={<PrMergedGlyph />} trailing="3d" />
            <GroupBreak tight />
            <ProjectRow name="carbonhq.sh" />
            <Thread title="Add a speedrun" pr={<PiGlyph className="size-3.5" />} unread="add" trailing="5m" />
            <Thread title="Tags as chips" pr={<PrMergedGlyph />} trailing="2d" />
            <GroupBreak tight />
            <ProjectRow name="launch-video" />
            <Thread title="Cut the teaser" pr={<FxGlyph className="size-3.5" />} unread="command" trailing="12m" />
          </Sidebar>
        }
        tabs={<><ItemTab icon={<ChatIcon />} label="Stuck turn" active /><AddTab /></>}
        headerEnd={<><Tool><ChangesGlyph /></Tool><Tool><TerminalGlyph /></Tool><Tool><GlobeGlyph /></Tool></>}
        main={
          <>
            <Transcript>
              <Turn>
                <UserBubble>why does the turn stay open?</UserBubble>
                <ToolGroup label="11 tool calls · 4 files changed" />
                <AssistantText>
                  Two background tasks never reported back, so the turn waited on them forever. Both are stopped when
                  the result lands now, and the panel reads what is still running from the live list.
                </AssistantText>
              </Turn>
              <Turn>
                <UserBubble>push it and open a PR</UserBubble>
                <ToolGroup label="4 tool calls · 1 message" />
                <AssistantText>
                  Pushed to PR #44. Greptile left one comment: a task that ends by itself was counted twice.
                </AssistantText>
              </Turn>
              <Turn>
                <UserBubble>fix it, and add a test</UserBubble>
                <ToolGroup label="6 tool calls · 2 files changed" />
                <AssistantText>Fixed, with a test that fails without the change. All three checks pass, so the merge is yours.</AssistantText>
              </Turn>
            </Transcript>
            <Composer placeholder="Follow-up. @files. /skills. &tasks." mic agent={<ClaudeGlyph className="size-3.5" />}
              model="Opus 5.5" effort="High" mode="Auto" context={0.31} />
          </>
        }
        panelWidth={PANEL}
        panelBar={
          <>
            <ItemTab icon={<PrOpenGlyph />} label="#44" active fixed />
            <ItemTab icon={<ChangesGlyph className="size-3.5 shrink-0" />} label="Changes" fixed />
            <AddTab />
            <span className="flex-1" />
            <Tool><X className="size-4" /></Tool>
          </>
        }
        panel={
          <Panel width={PANEL}>
            <PrRow number={44} title="Stop stuck tasks" added={275} removed={70} glyph={<PrOpenGlyph />} />
            <div className="flex flex-col gap-4 pb-3">
              <Readiness tone="ready" ready base="main" label="Ready to merge" />
              <Section title="Checks" count="3 passed">
                <CheckRow name="Greptile Review" avatar={<GreptileGlyph className="size-2.5" />} state={<CheckPassed />} />
                <CheckRow name="Vercel" avatar={<VercelMark />} state={<CheckPassed />} />
                <CheckRow name="Vercel Preview Comments" avatar={<VercelMark />} state={<CheckPassed />} />
              </Section>
              <Section title="Comments" count={2}>
                <div className="flex flex-col gap-2">
                  <CommentRow avatar={<VercelMark />} author="vercel" preview="The latest updates on your projects." age="46m" />
                  <CommentRow avatar={<GreptileGlyph className="size-2.5" />} author="greptile-apps" preview="Greptile Summary" age="42m" />
                </div>
              </Section>
            </div>
          </Panel>
        }
      />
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
    <div className="absolute right-4 bottom-13 z-10 w-72 rounded-xl border border-border bg-popover text-ui text-foreground shadow-lg">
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
    <Frame label="A thread running on Carbon Cloud, with its machine's CPU, memory and disk" width={1010}>
      <Window
        className="h-full w-full"
        sidebar={
          <Sidebar>
            <ProjectRow name="carbon" />
            <Thread title="Usage billing" pr={<ClaudeGlyph className="size-3.5" />} trailing={<Orb />} active />
            <Thread title="Hunt flaky tests" pr={<OpenAIGlyph className="size-3.5" />} trailing={<Orb />} />
            <Thread title="Postgres upgrade" pr={<ClaudeGlyph className="size-3.5" />} trailing={<Orb />} />
            <Thread title="Faster search" pr={<PrOpenGlyph />} unread="add" trailing="8m" />
            <Thread title="French invoices" pr={<PrMergedGlyph />} trailing="2h" />
            <GroupBreak tight />
            <ProjectRow name="carbonhq.sh" />
            <Thread title="Pricing copy" pr={<PrOpenGlyph />} trailing="1d" />
          </Sidebar>
        }
        tabs={<><ItemTab icon={<ChatIcon />} label="Usage billing" active /><AddTab /></>}
        headerEnd={<><Tool><ChangesGlyph /></Tool><Tool><TerminalGlyph /></Tool><Tool><GlobeGlyph /></Tool></>}
        main={
          <>
            <Transcript>
              <Turn>
                <UserBubble>move billing from seats to usage, with a migration</UserBubble>
                <ToolGroup label="9 tool calls · 3 files changed" />
                <AssistantText>The new tables and the meter are in. The backfill is next, and it will take a while to run.</AssistantText>
              </Turn>
              <div className="grid gap-3 py-2">
                <div className="flex items-center gap-3 text-xs font-medium text-muted-foreground/75 before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
                  <span className="flex items-center gap-2"><Cloud className="size-3.5" />Cloud handoff</span>
                </div>
                <div className="flex items-center justify-center gap-2 text-xs text-muted-foreground"><CheckPassed />Cloud machine ready</div>
              </div>
              <Turn>
                <UserBubble>run the backfill, fix what breaks, then open a PR. closing my laptop</UserBubble>
                <ToolGroup label="23 tool calls · 6 files changed" />
                <AssistantText>
                  The backfill is done: every account matches its old invoice. Two tests expected seats, so I moved them to
                  usage. Running the full suite before I open the pull request.
                </AssistantText>
                <div className="flex h-6 items-center"><Orb /></div>
              </Turn>
            </Transcript>
            <div className="relative mx-auto w-full max-w-3xl">
              <MachineMenu />
              <Composer placeholder="Follow-up. @files. /skills. &tasks." mic agent={<ClaudeGlyph className="size-3.5" />}
                model="Opus 5.5" effort="High" mode="Auto"
                trailing={
                  <span className="flex h-7 items-center gap-1.5 rounded-lg bg-muted px-1.5 text-ui font-medium text-foreground">
                    <Cloud className="size-3.5" />Cloud<span className="size-1.5 rounded-full bg-accent-add" /><ChevronUp className="size-3 opacity-60" />
                  </span>
                } />
            </div>
          </>
        }
      />
    </Frame>
  );
}
