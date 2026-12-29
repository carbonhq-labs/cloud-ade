import { useState } from "react";

import ChatInput from "@/components/ChatInput";
import { NO_PLACE } from "@/components/canvases/CanvasComposer";
import ComposerToolbar, { AddContext } from "@/components/composer/ComposerToolbar";
import DictateControl from "@/components/composer/DictateControl";
import TaskControls from "@/components/composer/TaskControls";
import WorkspaceBar, { type DestinationProps } from "@/components/composer/WorkspaceBar";
import HomeCards from "@/components/home/HomeCards";
import WorkspaceBackdrop from "@/components/home/WorkspaceBackdrop";
import PageMentionPicker from "@/components/spaces/PageMentionPicker";
import { appendToDraft } from "@/hooks/useDraft";
import type { ExistingWorktree } from "@/hooks/useDrafts";
import { focusComposerEnd } from "@/lib/composerFocus";
import { pagePromptContext } from "@/lib/pages";
import type { TaskOptions } from "@/lib/taskOptions";
import { LOCAL } from "@/lib/transport";
import type { ApprovalPolicy, BranchList, Effort, Harness, McpMention } from "@/types/events";
import { models } from "../composerModels";
import { PROJECTS } from "./data";
import { asSession } from "./sessions";
import { useBrain } from "./store";

const COMMANDS = [["review", "Review the current changes"], ["compact", "Summarize this conversation"], ["plan", "Plan the implementation"]]
  .map(([name, description]) => ({ name, description, aliases: [], argumentHint: "" }));
const BRANCHES: BranchList = { current: "main", branches: ["main", "new-pricing"], worktreeBases: ["main", "new-pricing", "origin/main"], defaultBase: "origin/main", dirty: 0 };
const BRAIN: McpMention[] = [{ name: "brain", scope: "workspace" }];

type Picks = { harness: Harness; modelId: string; effort: Effort | null; fast: boolean; mode: ApprovalPolicy };
// A thread goes on with what the new thread page picked, and each Atom keeps its own.
const kept = new Map<string, Picks>();

/// What every composer here shares: the agent picker, `$brain`, Pages and dictation, with nothing behind them.
function useControls(key: string | null, slot: string) {
  const { say } = useBrain();
  const [picks, setPicks] = useState<Picks>(() => kept.get(slot) ?? { harness: "claude_code", modelId: models.claude_code[0].id, effort: models.claude_code[0].defaultEffort, fast: false, mode: "auto" });
  const [recording, setRecording] = useState(false);
  const [picking, setPicking] = useState(false);
  const change = (next: Partial<Picks>) => { const all = { ...picks, ...next }; kept.set(slot, all); setPicks(all); };
  const dictate = () => {
    if (recording) { appendToDraft(key, "What does Pro cost?"); focusComposerEnd(); }
    setRecording(!recording);
  };
  return {
    context: { onAttach: () => say("Attaching files isn’t part of this demo."), onMentionPage: () => setPicking(true) },
    input: {
      sessionId: key, commands: COMMANDS, dictating: recording, onStop: () => {},
      onCancelRecording: () => { setRecording(false); return recording; },
      dictation: <DictateControl state={recording ? "recording" : "idle"} level={0.4} savedAudio={null} onStart={dictate} onStop={dictate} onCancel={() => setRecording(false)} onRetry={dictate} onReveal={() => {}} />,
    },
    toolbar: {
      server: LOCAL, harness: picks.harness, models: models[picks.harness], modelId: picks.modelId, effort: picks.effort, fast: picks.fast, fastNote: null, loadingModels: false, busy: false,
      onHarnessChange: (harness: Harness) => change({ harness, modelId: models[harness][0].id, effort: models[harness][0].defaultEffort, fast: false }),
      onModelChange: (modelId: string, effort: Effort | null) => change({ modelId, effort }), onFastChange: (fast: boolean) => change({ fast }),
      onRefreshModels: () => {}, onReloadModels: () => {}, onSeedProvider: () => {},
      permissionMode: picks.mode, onPermissionModeChange: (mode: ApprovalPolicy) => change({ mode }),
    },
    pages: <PageMentionPicker open={picking} onOpenChange={setPicking} visibleProjects={null} onSelect={page => { appendToDraft(key, pagePromptContext(page, LOCAL)); focusComposerEnd(); }} />,
  };
}

/// The composer under a thread, or under an Atom's chat when it has a name.
export function ChatComposer({ id, atom, project, onSend }: { id: string; atom?: string; project?: string; onSend: (text: string) => void }) {
  const { brainOff } = useBrain();
  const older = !!atom || id === "renewal";
  const { context, input, toolbar, pages } = useControls(id, atom ? id : "threads");
  return <><ChatInput {...input} cwd={project ?? "/demo/atoms"} placeholder={atom && `Message ${atom}…`} mcpServers={project && brainOff.includes(project) ? [] : BRAIN} inlineContext={<AddContext {...context} />} onSend={onSend}
    toolbar={<ComposerToolbar {...NO_PLACE} {...toolbar} projectPath={project ?? null} conversation={{ branch: atom ? null : "main", tokens: older ? 98_000 : undefined }} contextUsage={older ? { used: 41_000, max: 200_000 } : null} isNewSession={false} sessionId={id} />} />{pages}</>;
}

/// The new thread page as the app draws it: where the task runs, the box, and Activity under it.
export function HomeComposer() {
  const { project, brainOff, threads, set, say, ask, go, openSettings } = useBrain();
  const { context, input, toolbar, pages } = useControls(null, "threads");
  const [branch, setBranch] = useState("main");
  const [base, setBase] = useState("origin/main");
  const [worktree, setWorktree] = useState(false);
  const [tree, setTree] = useState<ExistingWorktree | null>(null);
  const [options, setOptions] = useState<TaskOptions>({});
  const [activity, setActivity] = useState(false);
  const checkout = (create: boolean) => { setTree(null); setWorktree(create); };
  const place: DestinationProps = {
    projects: PROJECTS, projectPath: project, onSelectProject: path => { if (path) { set({ project: path }); setTree(null); } }, onAttachProject: () => say("Adding a project isn’t part of this demo."),
    branches: BRANCHES, branch: worktree ? base : branch, onSelectBranch: worktree ? setBase : setBranch, onOpenBranches: () => {},
    pendingBranch: null, onConfirmBranchSwitch: () => {}, onCancelBranchSwitch: () => {}, useWorktree: worktree,
  };
  return <div className="relative isolate flex min-h-0 flex-1 flex-col items-center overflow-y-auto"><WorkspaceBackdrop />
    <div className="my-auto w-full shrink-0 py-8">
      <ChatInput {...input} isNewTask workspace cwd={project} placeholder="Ask anything, / for commands, @ for context" mcpServers={brainOff.includes(project) ? [] : BRAIN} onSend={ask}
        heading={<WorkspaceBar {...place} draftKey={null} existingWorktree={tree} selectExistingWorktree={next => { setWorktree(false); setTree(next); }} setUseWorktree={checkout} />}
        activity={{ open: activity, toggle: () => setActivity(!activity) }}
        toolbar={<ComposerToolbar {...toolbar} {...place} {...context} destinationAbove modelLast isNewSession contextUsage={null} sessionId={null} onToggleWorktree={() => checkout(!worktree)} existingCheckout={tree ? tree.branch ?? "Detached HEAD" : undefined}
          extra={<TaskControls options={options} change={next => setOptions(now => ({ ...now, ...next }))} base={base} onBase={setBase} branches={worktree ? BRANCHES : null} onMcp={() => openSettings("mcp")} />} />} />
      <div id="new-task-activity" className="new-task-activity" data-open={activity} inert={!activity}><div className="min-h-0 overflow-clip">{activity && <div className="pt-12">
        <HomeCards sessions={threads.map(asSession)} statusBySession={{}} prFor={() => undefined} onOpenSession={id => go({ at: "thread", id })} inScope={() => true} /></div>}</div></div>
    </div>{pages}</div>;
}
