import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { invoke, LOCAL } from "@/lib/transport";
import { currentTransferScope, openCloudTask, transferThread, type Overview } from "@/lib/workspaceCloud";
import { WorkerComposer } from "./WorkerComposer";

export function HostedMove({ scope, sessionId, overview, workspace, project, repo, harness, close, automatic }: {
  scope: string; sessionId: string; overview: Overview; workspace: string; project: string; repo: string;
  harness: string; close: () => void; automatic: boolean;
}) {
  const [version, set] = useState("");
  const [error, fail] = useState("");
  useEffect(() => openCloudTask.subscribe(close), [close]);
  useEffect(() => {
    let live = true;
    async function prepare() {
      const checkpoint = await invoke("managed_capture", { sessionId }, LOCAL);
      if (!live || scope !== currentTransferScope()) return;
      const result = await transferThread<{version:string}>(scope,{ method:"save", id:sessionId, repo, checkpoint });
      if (live) set(result.version);
    }
    void prepare().catch(e => { if (live) fail(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  },[sessionId,scope,repo]);
  return <Dialog open onOpenChange={v => { if (!v) close(); }}>
    <DialogContent className="max-w-xl text-ui">
      <DialogTitle>Continue in Cloud</DialogTitle>
      <DialogDescription>{automatic && "Your local agent is unavailable. "}
        {error || (version ? "Your checkpoint is in Cloud. Send the next message to start a private machine for " + repo + "." : "Preparing a Cloud checkpoint…")}
      </DialogDescription>
      {version && <WorkerComposer overview={overview} workspace={workspace} continuation={{ project, harness, source:{ id:sessionId, version } }} />}
    </DialogContent>
  </Dialog>;
}
