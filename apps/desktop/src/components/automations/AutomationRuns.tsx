import { useTranslate } from "@/lib/i18n";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { openLink } from "@/lib/openLink";
import { stamp, type Run } from "./types";

const labels = {
  running: "Running",
  needs_approval: "Needs approval",
  succeeded: "Succeeded",
  failed: "Failed",
  skipped: "Skipped",
  interrupted: "Interrupted",
};
export function ResultLabel({ run }: { run?: Run }) {
  const tr = useTranslate();
  if (!run) return <span className="text-muted-foreground">{tr("No runs yet")}</span>;
  return (
    <span
      className={
        run.status === "failed"
          ? "text-destructive"
          : run.status === "needs_approval"
            ? "text-amber-600 dark:text-amber-400"
            : ""
      }
    >
      {labels[run.status]}
    </span>
  );
}

/// A run's Board message: who wrote it and where, with the way back to it.
function BoardSource({ run }: { run: Run }) {
  const tr = useTranslate();
  const b = run.board!;
  const web = /^https?:\/\//.test(b.link);
  return (
    <>
      <p className="text-muted-foreground">
        {b.task ? tr("Task") : tr("Message")} #{b.messageId} {tr("in")} {b.channel} · {b.author}
        {web && (
          <>
            {" · "}
            <button type="button" className="cursor-pointer underline" onClick={(e) => openLink(b.link, e)}>
              {tr("Open on Board")}
            </button>
          </>
        )}
      </p>
      {!web && b.link && <code className="block wrap-anywhere text-muted-foreground">{b.link}</code>}
      {b.note && <p className="break-words text-muted-foreground">{b.note}</p>}
    </>
  );
}

export function AutomationRuns({ runs, timezone, busy, onRetry, onSession }: {
  runs: Run[];
  timezone: string;
  busy: boolean;
  onRetry: (id: string) => void;
  onSession: (id: string) => void;
}) {
  const tr = useTranslate();
  return (
    <section className="grid min-w-0 gap-2">
      <h2>{tr("Runs")} <span>{timezone}</span></h2>
      <div className="auto-surface overflow-x-auto px-4">
        <table aria-label={tr("Runs")} className="auto-runs w-full text-left">
          <thead>
            <tr>
              <th scope="col">{tr("Status")}</th>
              <th scope="col">{tr("Trigger")}</th>
              <th scope="col">{tr("Time")}</th>
              <th scope="col"><span className="sr-only">{tr("Actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {!runs.length && (
              <tr><td colSpan={4} className="text-center text-muted-foreground">{tr("No runs yet")}</td></tr>
            )}
            {runs.map((run) => (
              <tr key={run.id}>
                <td className="w-full wrap-anywhere">
                  <ResultLabel run={run} />
                  {run.board && <BoardSource run={run} />}
                  {run.detail && <p className="text-muted-foreground">{run.detail}</p>}
                </td>
                <td>{run.board ? tr("Board") : run.scheduledFor ? tr("Scheduled") : tr("Manual")}</td>
                <td className="tabular-nums">{stamp(run.scheduledFor ?? run.at, timezone)}</td>
                <td>
                  <div className="flex flex-col items-end">
                    {run.board?.held && (
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => onRetry(run.id)}>
                        {tr("Retry task")}
                      </Button>
                    )}
                    {run.sessionId && (
                      <Button size="sm" variant="ghost" onClick={() => onSession(run.sessionId!)}>
                        {tr("Open thread")}
                        <ArrowUpRight />
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
