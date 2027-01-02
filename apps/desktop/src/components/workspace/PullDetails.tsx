import { ThreadIcon } from "@/components/icons/ThreadIcon";
import { useTranslate } from "@/lib/i18n";
import { hiddenFile, useHiddenFiles } from "@/lib/viewPreferences";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronRight, CircleCheck, CircleDashed, GitBranch, GitCommitHorizontal, GitMerge, GitPullRequest, Settings, X } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { openCloudSettings, useCloudAccount, hasPrivateWorkflows, request } from "@/lib/workspaceCloud";
import { readWorkflow } from "../cloud/PrivateWorkflow";
import { mergeReadiness, summarizeChecks } from "@/lib/pr";
import { openIssue } from "@/lib/issue";
import { relativeTime } from "@/lib/format";
import type { PullRequest, PrComment } from "@/types/events";
import Avatar from "../Avatar";
import { Markdown } from "../chat/Markdown";
import { ReviewForm, type Guide } from "../settings/Reviews";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { ThreadActivity } from "./ThreadActivity";
import { PreviewNavigation, useWorkspacePreview } from "../WorkspacePreview";
import { WorkspaceData } from "./data";
import type { PullInfo } from "./PullControls";

export function PullHeading({ pr, info }: { pr: PullRequest; info?: PullInfo }) {
  const repo = pr.url.split("/pull/")[0].split("/").at(-1);
  return <>
    <h2>{pr.title}</h2>
    <div className="pull-by">
      <Avatar src={info?.author?.avatarUrl ?? null} name={pr.author} className="size-4 shrink-0"/>
      <b className="truncate font-normal">{pr.author}</b>
      <button onClick={() => void openUrl(pr.url)}><span>{repo}#{pr.number}</span></button>
      <span className="shrink-0">{relativeTime(info?.createdAt ?? pr.updatedAt)}</span>
    </div>
  </>;
}

export function checkLabel(pr: PullRequest) {
  const { passed, failed, pending, total } = summarizeChecks(pr.checks);
  return [failed && failed + " failing", pending && pending + " running", passed && passed + " passed",
    ...(["skipped","neutral","cancelled"] as const).map(state => {
      const count = pr.checks.filter(c => c.state === state).length;
      return count && count + " " + state;
    })].filter(Boolean).join(", ") || (total ? total + " checks" : "No checks yet");
}

function BranchStats({ pr, files, onDiff }: { pr: PullRequest; files?: PullInfo["files"]; onDiff: () => void }) {
  const tr = useTranslate();
  const [selected] = useHiddenFiles();
  const hidden = files?.nodes.filter(f => hiddenFile(f.path, selected)) ?? [];
  const added = hidden.reduce((n, f) => n + f.additions, 0);
  const removed = hidden.reduce((n, f) => n + f.deletions, 0);
  return <Tooltip>
    <TooltipTrigger asChild>
      <button className="pull-stats" aria-label={(tr("View diff for") + " ") + pr.changedFiles + (" " + tr("files"))} onClick={onDiff}>
        <span>+{pr.additions - added}</span><span>−{pr.deletions - removed}</span>
      </button>
    </TooltipTrigger>
    <TooltipContent side="bottom" className="grid grid-cols-[1fr_auto_auto] gap-x-3 gap-y-1 text-xs">
      {files && files.nodes.length === files.totalCount && files.totalCount === pr.changedFiles ? <>
        <span>{tr("Code")}</span><span className="text-accent-add">+{pr.additions - added}</span><span className="text-destructive">−{pr.deletions - removed}</span>
        <span>{tr("Hidden ·")} {hidden.length} {tr("files")}</span><span>+{added}</span><span>−{removed}</span>
      </> : <span>{pr.changedFiles} {tr("files changed")}</span>}
    </TooltipContent>
  </Tooltip>;
}

export function PullOverview({ pr, info, children, copy, onChecks, onDiff, status }: {
  pr: PullRequest; info?: PullInfo; children: ReactNode; copy: (value: string) => void;
  onChecks: () => void; onDiff: () => void; status: ReactNode;
}) {
  const tr = useTranslate();
  const data = useContext(WorkspaceData);
  const open = useContext(PreviewNavigation);
  const Machine = useWorkspacePreview()?.Machine;
  const thread = data?.items.find(t => t.sessionId === data.pullOwner);
  const [expanded, setExpanded] = useState(false);
  const readiness = mergeReadiness(pr);
  const checks = summarizeChecks(pr.checks);
  const issues = info?.closingIssuesReferences?.nodes ?? [];
  const linked = thread?.issues.filter(t => !issues.some(issue => issue.url === t.url)) ?? [];
  const body = info?.body?.trim();
  return <>
    <PullHeading pr={pr} info={info}/>
    <div className="pull-grid">
      <span><GitPullRequest/>{tr("Status")}</span>
      <div>{status}</div>
      <span><CircleCheck/>{tr("Checks")}</span>
      <div>{checks.total ? <button onClick={onChecks}>
        {checks.failed ? <X className="text-destructive"/> : checks.pending ? <CircleDashed className="animate-spin"/> :
          checks.passed === checks.total ? <Check className="text-accent-add"/> : <CircleDashed/>}
        {checkLabel(pr)}
      </button> : <span className="pull-secondary">{tr("No checks yet")}</span>}</div>
      <span><GitBranch/>{tr("Branch")}</span>
      <div><button aria-label={tr("Copy branch name")} className="min-w-0" onClick={() => copy(pr.headRefName)}><span className="truncate">{pr.headRefName}</span></button>
        <ChevronRight className="pull-secondary"/><span className="truncate">{pr.baseRefName}</span>
        <BranchStats pr={pr} files={info?.files} onDiff={onDiff}/>
      </div>
      {children}
      {thread && <><span><ThreadIcon/>{tr("Thread")}</span><div>
        <button className="min-w-0" onClick={() => open(thread.sessionId)}>
          {Machine && <Machine sessionId={thread.sessionId} display="icon"/>}
          <span className="truncate">{thread.title || thread.branch}</span>
          {(data?.status[thread.sessionId] ?? thread.status) === "in_progress" && <ThreadActivity sessionId={thread.sessionId}/>}
        </button>
      </div></>}
      <span><CircleDashed/>{tr("Issue")}</span>
      <div className="pull-secondary flex-wrap">
        {issues.map(i => <button key={i.url} aria-label={i.title} onClick={() => void openUrl(i.url)}>#{i.number}</button>)}
        {linked.map(i => <button key={i.id} onClick={e => openIssue(i,e)}>{i.identifier}</button>)}
        {!issues.length && !linked.length && (info?.closingIssuesReferences ? tr("No issues") : tr("Unavailable"))}
      </div>
    </div>
    {pr.state === "OPEN" && readiness.detail && <p className="pull-secondary mb-4">{readiness.detail}</p>}
    {body && <div className="pull-description">
      <div className={expanded || body.length < 700 ? "" : "max-h-56 overflow-hidden mask-b-from-75%"}>
        <Markdown>{body}</Markdown>
      </div>
      {body.length >= 700 && <button className="pull-secondary mt-2" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? tr("Show less") : tr("Show more")}<ChevronDown className={expanded ? "rotate-180" : ""}/>
      </button>}
    </div>}
  </>;
}

/// The Cloud project Carbon reviews this pull request's repository under, when the reader owns one.
function useReviewProject(pr: PullRequest) {
  const { w, overview, ready } = useCloudAccount();
  const repo = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/\d+\/?$/.exec(pr.url)?.[1];
  const project = ready && w && overview?.codeReviews && repo && !overview.preview && !overview.local && !overview.demo &&
    (!overview.hosted || hasPrivateWorkflows(overview)) && w.projects.find(p =>
      p.repo.toLowerCase() === repo.toLowerCase() && p.creator === overview.user.id && !p.archived &&
      (!overview.hosted || p.audience === "private")) || undefined;
  return { w, overview, project };
}

/// The guide Carbon's last review wrote for this pull request: `undefined` while reading, `null` for none.
export function useReviewGuide(pr: PullRequest, active: boolean) {
  const { w, overview, project } = useReviewProject(pr);
  const key = w && project ? `${w.id}/${project.id}/${pr.number}` : "";
  const hosted = !!overview?.hosted;
  const [read, setRead] = useState<{ key: string; guide: Guide | null }>();
  useEffect(() => {
    if (!active || !key) return;
    const [workspace, id] = key.split("/");
    const data = { project: id, guide: pr.number };
    let live = true;
    (hosted ? readWorkflow<{ guide?: Guide | null }>(workspace, "reviewSettings", data, () => live)
      : request<{ guide?: Guide | null }>("reviewSettings", { workspace, ...data }))
      .then(result => { if (live) setRead({ key, guide: result.guide ?? null }); })
      .catch(() => { if (live) setRead({ key, guide: null }); });
    return () => { live = false; };
  }, [key, active, hosted, pr.number, pr.updatedAt]);
  if (!key) return null;
  return read?.key === key ? read.guide : undefined;
}

export function PullReview({ pr }: { pr: PullRequest }) {
  const tr = useTranslate();
  const { w, overview, project } = useReviewProject(pr);
  return <details className="pull-section" open>
    <summary>Carbon Review <ChevronDown/></summary>
    {project && w && overview && pr.state === "OPEN"
      ? <ReviewForm key={w.id + "/" + project.id} w={w} overview={overview} project={project} pull={pr.number}/>
      : <div className="pull-review">
        <span>{tr("Carbon review unavailable for this")} {pr.state === "OPEN" ? tr("repository") : tr("pull request")}.</span>
        <button className="pull-blue" onClick={() => openCloudSettings.emit("workspaceReviews")}><Settings/>{tr("Review settings")}</button>
      </div>}
  </details>;
}

export function PullActivity({ pr, info, filter, setFilter, render }: {
  pr: PullRequest; info?: PullInfo; filter: string; setFilter: (value: string) => void; render: (comment: PrComment) => ReactNode;
}) {
  const tr = useTranslate();
  const rows: { date: string; id: string; content: ReactNode }[] = [];
  function event(date: string, icon: ReactNode, body: ReactNode, id: string) {
    rows.push({ date, id, content: <div className="pull-event">{icon}<span>{body} <span>· {relativeTime(date)}</span></span></div> });
  }
  if (filter === "All") {
    if (info?.createdAt) event(info.createdAt, <GitPullRequest/>, pr.author + " opened this pull request", "opened");
    for (const { commit } of info?.commits?.nodes ?? []) {
      const url = pr.url + "/commits/" + commit.oid;
      event(commit.committedDate, <GitCommitHorizontal/>, <>
        {commit.author?.user?.login || commit.author?.name} {tr("committed")} {commit.messageHeadline}{" "}
        <button className="pull-blue" onClick={() => void openUrl(url)}>{commit.oid.slice(0,7)}</button>
      </>, commit.oid);
    }
    if (info?.mergedAt) event(info.mergedAt, <GitMerge/>, "Merged into " + pr.baseRefName, "merged");
    else if (info?.closedAt) event(info.closedAt, <X/>, "Closed the pull request", "closed");
  }
  for (const c of pr.comments) {
    const bot = /\[bot\]$|^(carbon|codex|copilot|github-actions)(-bot)?$/i.test(c.author);
    if (filter === "Agents & bots" && !bot || filter === "Comments" && bot) continue;
    rows.push({ date: c.createdAt, id: c.url, content: render(c) });
  }
  rows.sort((a,b) => Date.parse(a.date) - Date.parse(b.date));
  return <section className="pull-section">
    <div className="pull-filters"><span>{tr("Activity")}</span>
      {["All","Comments","Agents & bots"].map(f => <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</button>)}
    </div>
    {rows.map(row => <div key={row.id}>{row.content}</div>)}
    {!rows.length && <p className="py-4 text-center">{filter === "Agents & bots" ? tr("No agent activity yet") : tr("No comments yet")}</p>}
  </section>;
}
