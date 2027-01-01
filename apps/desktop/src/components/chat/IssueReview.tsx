import { useTranslate } from "@/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { Check, ExternalLink, LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "@/components/ui/select-field";
import { forgetIssues } from "@/hooks/useIssues";
import { openIssue } from "@/lib/issue";
import { adoptIssueProposal, editIssueReview, flushIssueReview, readIssueReview, refreshIssueReview, rememberIssueReview, type IssueCreationOptions, type IssueProposal, type IssueReview as Review } from "@/lib/issueDraft";
import { invoke, serverOfSession } from "@/lib/transport";

const field = "w-full rounded-lg border border-input bg-transparent px-3 py-2 text-ui text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-50";

export default function IssueReview({ sessionId, proposal, review, error: saveError, saving, busy }: {
  sessionId: string;
  proposal: IssueProposal;
  review: Review;
  error: string | null;
  saving: boolean;
  busy: boolean;
}) {
  const tr = useTranslate();
  const [options, setOptions] = useState<IssueCreationOptions | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryOpen, setRetryOpen] = useState(false);
  const inFlight = useRef(false);
  const draft = review.draft;
  const locked = busy || creating || !!review.submitted;
  const edit = (patch: Partial<Review["draft"]>) => editIssueReview(sessionId, { ...draft, ...patch });

  useEffect(() => {
    if (draft.sourceKey !== proposal.sourceKey && !review.submitted && !review.created) {
      const next = adoptIssueProposal(draft, proposal);
      if (next !== draft) editIssueReview(sessionId, next);
    }
  }, [sessionId, proposal.sourceKey, draft.sourceKey, review.submitted, review.created]);

  useEffect(() => {
    if (review.created) return;
    let live = true;
    setOptions(null);
    setOptionsError(null);
    invoke<IssueCreationOptions>("issue_creation_options", { tracker: draft.tracker }, serverOfSession(sessionId)).then((next) => {
      if (live) setOptions(next);
    }).catch((e) => { if (live) setOptionsError(String(e)); });
    return () => { live = false; };
  }, [sessionId, draft.tracker, generation, review.created]);

  useEffect(() => {
    if (!options || review.submitted || review.created) return;
    const project = options.projects.find((p) => p.id === draft.projectId);
    const destination = options.destinations.some((d) => d.id === draft.destination) ? draft.destination
      : project?.teamIds.length === 1 ? project.teamIds[0]
      : options.destinations.length === 1 ? options.destinations[0].id : "";
    const projectId = project?.teamIds.includes(destination) ? project.id : null;
    if (destination !== draft.destination || projectId !== draft.projectId) editIssueReview(sessionId, { ...draft, destination, projectId });
  }, [options, sessionId, draft, review.submitted, review.created]);

  const create = async () => {
    if (inFlight.current || busy) return;
    inFlight.current = true;
    setCreating(true);
    setError(null);
    try {
      await flushIssueReview(sessionId);
      const expectedRevision = readIssueReview(sessionId)?.revision ?? 0;
      const next = await invoke<Review>("create_conversation_issue", { sessionId, expectedRevision }, serverOfSession(sessionId));
      rememberIssueReview(sessionId, next);
      forgetIssues();
    } catch (e) {
      const failure = e && typeof e === "object" ? e as { message?: string } : null;
      setError(failure?.message ?? String(e));
      void refreshIssueReview(sessionId);
    } finally { inFlight.current = false; setCreating(false); }
  };
  const reopen = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const next = await invoke<Review>("reopen_issue_review", { sessionId }, serverOfSession(sessionId));
      rememberIssueReview(sessionId, next);
      setRetryOpen(false);
      setError(null);
    } catch (e) { setError(String(e)); }
    finally { inFlight.current = false; }
  };
  const projects = options?.projects.filter((p) => p.teamIds.includes(draft.destination)) ?? [];

  if (review.created) return (
    <div className="flex items-start gap-3 rounded-xl bg-card p-4 shadow-(--shadow-card)">
      <Check className="mt-0.5 size-4 shrink-0 text-accent-add" />
      <div className="min-w-0 flex-1"><p className="text-ui font-medium">{tr("Issue created")}</p>
        <button type="button" onClick={() => openIssue(review.created!)} className="mt-1 flex max-w-full items-center gap-1.5 text-sm text-accent-issue hover:underline">
          <span className="truncate">{review.created.identifier} {review.created.title}</span><ExternalLink className="size-3 shrink-0" />
        </button>
        {!review.linked && <div className="mt-3 flex flex-col items-start gap-2">
          <p className="text-ui text-muted-foreground">{tr("The issue is created. Retry to finish linking it to this conversation.")}</p>
          {(error || saveError) && <p role="alert" className="text-ui text-destructive">{error || saveError}</p>}
          <Button size="sm" disabled={creating || busy} onClick={() => void create()}>{creating ? tr("Linking…") : tr("Retry session link")}</Button>
        </div>}
      </div>
    </div>
  );

  return (
    <section aria-label={tr("Review issue")} className="flex min-w-0 flex-col gap-4 rounded-xl bg-card p-4 shadow-(--shadow-card)">
      <div><h2 className="text-sm font-medium">{tr("Review issue")}</h2><p className="mt-1 text-ui text-muted-foreground">{tr("Edit the draft here or ask for changes in chat.")}</p></div>
      <div className="flex flex-wrap gap-3">
        <label className="flex min-w-32 flex-1 flex-col gap-1.5 text-ui text-muted-foreground">{tr("Tracker")}
          <SelectField
            label={tr("Issue tracker")}
            disabled={locked}
            value={draft.tracker}
            options={[{ value: "linear", label: "Linear" }, { value: "github", label: "GitHub" }]}
            onChange={(tracker) => edit({ tracker, destination: "", projectId: null })}
          />
        </label>
        <label className="flex min-w-40 flex-[2] flex-col gap-1.5 text-ui text-muted-foreground">{draft.tracker === "linear" ? tr("Team") : tr("Repository")}
          <SelectField
            label={tr("Issue destination")}
            disabled={locked || !options}
            value={draft.destination}
            options={[
              { value: "", label: options ? tr("Choose…") : tr("Loading…") },
              ...(options?.destinations ?? []).map((d) => ({ value: d.id, label: d.name })),
            ]}
            onChange={(destination) => edit({ destination, projectId: null })}
          />
        </label>
      </div>
      {draft.tracker === "linear" && projects.length > 0 && <label className="flex flex-col gap-1.5 text-ui text-muted-foreground">{tr("Project")}
        <SelectField
          label={tr("Issue project")}
          disabled={locked}
          value={draft.projectId ?? ""}
          options={[{ value: "", label: tr("No project") }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
          onChange={(projectId) => edit({ projectId: projectId || null })}
        />
      </label>}
      {optionsError && <div role="alert" className="text-ui text-destructive"><p>{optionsError}</p><p>{tr("Connect this tracker on the Issues page.")}</p><Button variant="ghost" size="sm" onClick={() => setGeneration((n) => n + 1)}>{tr("Retry destinations")}</Button></div>}
      {options && !options.destinations.length && <p className="text-ui text-muted-foreground">{draft.tracker === "github" ? tr("Attach a project with a GitHub remote to choose its repository.") : tr("No teams are available for this Linear connection.")}</p>}
      <label className="flex flex-col gap-1.5 text-ui text-muted-foreground">{tr("Title")}
        <Input data-dictation-field="text" aria-label={tr("Issue title")} maxLength={256} disabled={locked} value={draft.title} onChange={(e) => edit({ title: e.target.value })} />
      </label>
      <label className="flex flex-col gap-1.5 text-ui text-muted-foreground">{tr("Description")}
        <textarea data-dictation-field="text" aria-label={tr("Issue description")} maxLength={60_000} disabled={locked} rows={8} className={`${field} min-h-40 resize-y`} value={draft.description} onChange={(e) => edit({ description: e.target.value })} />
      </label>
      {(error || saveError) && <div role="alert" className="text-ui text-destructive">{error || saveError}</div>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-ui text-muted-foreground">{review.submitted ? tr("Check the original creation without sending another issue.") : saving ? tr("Saving draft…") : tr("Creates in {{0}} when you confirm.", draft.tracker === "linear" ? "Linear" : "GitHub")}</p>
        <div className="flex gap-2">
          {review.submitted && <Button variant="ghost" size="sm" disabled={creating} onClick={() => setRetryOpen(true)}>{tr("Keep editing")}</Button>}
          <Button disabled={busy || creating || !draft.title.trim() || !draft.destination || (!review.submitted && (!options || !!optionsError))} onClick={() => void create()}>
            {creating && <LoaderCircle className="animate-spin motion-reduce:animate-none" />}{creating ? tr("Creating…") : review.submitted ? tr("Check creation") : tr("Create issue")}
          </Button>
        </div>
      </div>
      <Dialog open={retryOpen} onOpenChange={setRetryOpen}><DialogContent><DialogHeader><DialogTitle>{tr("Check the tracker first")}</DialogTitle>
        <DialogDescription>{tr("The tracker may have created the issue even though Carbon did not receive its reply. If you have checked the tracker and the issue is missing, you can keep editing and submit it again.")}</DialogDescription></DialogHeader>
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setRetryOpen(false)}>{tr("Go back")}</Button><Button onClick={() => void reopen()}>{tr("I checked, keep editing")}</Button></div>
      </DialogContent></Dialog>
    </section>
  );
}
