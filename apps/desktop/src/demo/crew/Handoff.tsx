import { FileDiff, FileText } from "lucide-react";
import { Dialog as Primitive } from "radix-ui";
import { DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Markdown } from "@/components/chat/Markdown";
import { Button } from "@/components/ui/button";
import diagram from "./handoff/summarize.svg";
import guide from "./handoff/summarize.md?raw";
import ChangesView from "@/components/changes/ChangesView";
import Counts from "@/components/changes/Counts";
import { changes, origin } from "./handoff/changes";

import type { Output } from "./outputs";

const alt = "The script reads task.json, counts messages and prints a JSON summary.";

export function Diagram() {
  return <Primitive.Root>
    <Primitive.Trigger asChild>
      <button className="cursor-zoom-in overflow-hidden rounded-[15px]" aria-label="Preview summarize.svg">
        <img src={diagram} alt={alt} width={720} height={260}/>
      </button>
    </Primitive.Trigger>
    <DialogContent aria-describedby={undefined} className="sm:max-w-5xl">
      <DialogTitle>summarize.svg</DialogTitle>
      <img className="max-h-[75vh] w-full object-contain" src={diagram} alt={alt}/>
    </DialogContent>
  </Primitive.Root>;
}

export function HandoffFiles({ open }: { open: (file: Output) => void }) {
  return <div className="mt-1 flex max-w-lg flex-col items-start gap-2">
    <Diagram/>
    <div className="flex flex-wrap gap-1">
      <Button variant="outline" size="sm" onClick={() => open("guide")}>
        <FileText/>summarize.md
      </Button>
      <Button variant="outline" size="sm" onClick={() => open("changes")}>
        <FileDiff/>Changes<Counts added={changes.added} removed={changes.removed}/>
      </Button>
    </div>
  </div>;
}

export function HandoffChanges({ host }: { host: HTMLElement }) {
  return <ChangesView key={origin.sessionId} cwd={origin.cwd} active sideHost={host} busy={false}
    revision={origin.modified} writeRevision={origin.modified} summaryDiff={null}
    latestRange={{ baseline: changes.base, head: changes.head }}/>;
}

export function HandoffGuide() {
  const [intro, body] = guide.split(/^!\[.*\]\(summarize\.svg\)$/m);
  return <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4">
    <Markdown className="assistant-prose">{intro}</Markdown>
    <Diagram/>
    <Markdown className="assistant-prose">{body}</Markdown>
  </div>;
}
