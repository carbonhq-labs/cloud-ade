import { useState } from "react";
import ComposerToolbar from "@/components/composer/ComposerToolbar";
import ModelSelector from "@/components/composer/ModelSelector";
import { LOCAL } from "@/lib/transport";
import { modelsFor, projects } from "./fixture";
import { threadIndex } from "./sessions";
import { Button } from "@/components/ui/button";
import { FileDiff } from "lucide-react";
import { HeaderIconButton } from "@/components/layout/IssueTabs";
import { Popover } from "radix-ui";
import { DotsOutline18 } from "@/components/icons/nucleo/DotsOutline18";
import { JobMark, ThreadMenu } from "./Panels";
import type { Job } from "./model";

const fixed = () => {};

export function ThreadControls({ item, update, picker }: { item: Job; update: (next: Job) => void; picker?: boolean }) {
  const entry = threadIndex(item);
  const props = {
    server: item.host === "This Mac" ? LOCAL : item.host, sessionId: entry.sessionId, harness: entry.harness, onHarnessChange: fixed,
    models: modelsFor(entry.harness), modelId: entry.model, effort: entry.effort, fast: false,
    onFastChange: fixed, fastNote: null, isNewSession: false, busy: item.state === "Running",
    onRefreshModels: fixed, onReloadModels: fixed, onSeedProvider: fixed, loadingModels: false,
  };
  const change = (model: string, effort: Job["effort"]) => update({ ...item, model, effort });
  if (picker) return <ModelSelector {...props} onChange={change}/>;
  return <ComposerToolbar {...props} onModelChange={change}
    permissionMode={entry.permissionMode} onPermissionModeChange={permission => update({ ...item, permission })}
    projects={projects} projectPath={entry.projectPath} onSelectProject={fixed} onAttachProject={fixed}
    branches={null} branch={entry.branch} onSelectBranch={fixed} onOpenBranches={fixed}
    pendingBranch={null} onConfirmBranchSwitch={fixed} onCancelBranchSwitch={fixed}
    useWorktree={!!entry.worktreeName} onToggleWorktree={fixed} contextUsage={null}
    conversation={{ branch: entry.branch, handoffLocked: true }}/>;
}

export function ThreadHeader({ item, offline, update, reassign, answer, changes }: {
  item: Job;
  offline: boolean;
  update: (item: Job) => void;
  reassign: () => void;
  answer: () => void;
  changes?: () => void;
}) {
  const [menu, setMenu] = useState(false);
  return (
    <div className="crew-header flex items-center gap-2 border-b border-hairline px-3 py-2">
      <JobMark item={item}/>
      <span className="min-w-0 flex-1 truncate text-ui">{item.name}</span>
      {changes && <HeaderIconButton label="Changes" onClick={changes}><FileDiff/></HeaderIconButton>}
      <Popover.Root open={menu} onOpenChange={setMenu}>
        <Popover.Trigger asChild>
          <Button size="icon-sm" variant="ghost" aria-label="Thread menu"><DotsOutline18/></Button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="end" sideOffset={4} collisionPadding={8} aria-label="Thread details and actions"
            className="z-50 max-h-(--radix-popover-content-available-height) w-80 max-w-(--radix-popover-content-available-width) overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 backdrop-blur-xl">
            <ThreadMenu picker={(job, change) => <ThreadControls item={job} update={change} picker/>} key={item.state + item.plan + item.host} item={item} offline={offline}
              update={next => { setMenu(false); update(next); }} answer={() => { setMenu(false); answer(); }}
              reassign={() => { setMenu(false); reassign(); }}/>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
