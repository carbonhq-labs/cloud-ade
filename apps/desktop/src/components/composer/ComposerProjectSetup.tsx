import { translate as tr, useLanguage } from "@/lib/i18n";
import { useEffect, useEffectEvent, useState } from "react";
import { CircleAlert, Cloud, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { canProvision, loadOverview, openCloudSettings, request, type Overview } from "@/lib/workspaceCloud";

type Props = {
  overview: Overview;
  workspace: string;
  repo?: string;
  path: string | null;
  auto: boolean;
  cancel: () => void;
  onBusy: (busy: boolean) => void;
};

export function ComposerProjectSetup({ overview, workspace, repo, path, auto, cancel, onBusy }: Props) {
  useLanguage();
  const [attempt, retry] = useState(0);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const github = overview.versions.github;
  const enabled = overview.hosted?.setup;
  const start = !!(repo && enabled && github && (auto || attempt || saved));
  const provision = useEffectEvent(async (repo: string, active: () => boolean) => {
    const changed = "Setup changed. Check the project and try again.";
    try {
      if (!canProvision(overview, workspace, repo)) throw new Error(changed);
      const { ticket } = await request<{ ticket: string }>("onboarding/setup", { workspace });
      if (!active()) return;
      if (!canProvision(overview, workspace, repo) || typeof ticket !== "string" || !ticket.trim()) {
        throw new Error(changed);
      }
      await request("provision", { repo, branch: "", initialize: "", variables: {}, useAccounts: true }, ticket);
      if (active()) setSaved(true);
      else await loadOverview().catch(() => {});
    } catch (e) {
      if (!active()) return;
      await loadOverview().catch(() => {});
      const status = (e as { status?: number })?.status;
      if (active()) setError(e instanceof Error && (e.message === changed || status === 400 || status === 409 || status === 429)
        ? e.message : tr("Couldn’t set up this project. Check your GitHub access and try again."));
    }
  });
  useEffect(() => {
    if (!start || !repo) return;
    let active = true;
    setError("");
    queueMicrotask(async () => {
      if (!active) return;
      if (!saved) return provision(repo, () => active);
      await loadOverview().catch(() => {});
      if (active) setError(tr("Waiting for your project to appear. Refresh to check again."));
    });
    return () => { active = false; };
  }, [start, repo, workspace, github, attempt, saved]);

  const busy = start && !error;
  useEffect(() => {
    onBusy(busy);
    return () => onBusy(false);
  }, [busy, onBusy]);
  if (busy) return <span role="status" className="sr-only">{tr("Setting up")} {repo}…</span>;
  const message = !repo ? path ? tr("Choose a project with a GitHub remote.") : tr("Choose a GitHub project.") :
    !enabled ? tr("Cloud project setup is unavailable.") : !github ? tr("Connect GitHub to set up this project.") :
    !start ? tr("Set up {{0}} on Cloud.", repo) : error || tr("Setting up {{0}}…", repo);
  return <div className="mb-2 flex items-center gap-2 px-1 text-ui">
    {error ? <CircleAlert className="size-4 shrink-0 text-destructive" /> :
      start ? <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" /> : <Cloud className="size-4 shrink-0" />}
    <span role={error ? "alert" : "status"} className="min-w-0 flex-1 break-words">{message}</span>
    {repo && enabled && !github && <Button type="button" size="sm" onClick={() => openCloudSettings.emit("models")}>{tr("Connect GitHub")}</Button>}
    {repo && enabled && github && (!start || error) && <Button type="button" size="sm"
      onClick={() => retry(n => n + 1)}>{saved ? tr("Refresh") : error ? tr("Retry") : tr("Set up")}</Button>}
    <Button type="button" size="sm" variant="ghost" onClick={cancel}>{tr("Cancel")}</Button>
  </div>;
}
