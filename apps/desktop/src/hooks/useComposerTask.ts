import { useComposerAccount } from "./useComposerAccount";
import { cloudScope, firstPrompt } from "@/lib/agentPreferences";
import { readLocalStorage } from "./useLocalStorage";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { invoke, LOCAL } from "@/lib/transport";
import { groupFor, machinesOf, remoteOf, type MachineProject } from "@/lib/projectMachines";
import { canPublish, cloudDialog, openCloudSettings, loadOverview, request } from "@/lib/workspaceCloud";
import { canLaunchOnSize, cloudBranches, organize, publishTask, sharedLabels, sizeAllowed, useTranscriptSync, type TaskOptions } from "@/lib/taskOptions";
import type { BranchList, GithubRepo, Project } from "@/types/events";
import type { Draft } from "./useDrafts";
import type { PrivateDispatch } from "@/components/cloud/WorkerComposer";
import type { LaunchSetup } from "@/components/cloud/MachineSetupLaunch";
import { uniqueProject, useSetupReview } from "@/components/cloud/SetupReview";

function checkoutRepo(projects: MachineProject[], path: string | null) {
  const group = groupFor(projects, path);
  const remote = group && machinesOf(group).find(p => p.path === path)?.remote;
  const repo = remote?.match(/^github\.com\/([a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9._-]*)$/i)?.[1];
  return repo && repo.length <= 180 ? repo : undefined;
}

export function useComposerTask({ projects, path, branches, draft, update, local, error, onStarted, harness }: {
  harness?: string; onStarted?: (id: string) => void; projects: MachineProject[]; path: string | null; branches: BranchList | null; draft?: Draft;
  update: (id: string, value: Partial<Draft>) => void; local: boolean; error: (message: string) => void;
}) {
  const { w, overview, plan, ready, privateCloud, projectsInScope } = useComposerAccount();
  const dispatch = useRef<PrivateDispatch | null>(null);
  useTranscriptSync(overview);
  const [fresh, setFresh] = useState<TaskOptions>({});
  const options = draft ? draft.taskOptions ?? {} : fresh;
  const sending = useRef(false);
  const setup = useRef<LaunchSetup>(null);
  const [pending, setPending] = useState(false);
  const team = plan && (options.cloud || (!privateCloud && local)) ? w : undefined;
  const group = groupFor(projects, path);
  const remote = group && remoteOf(group);
  const [setupIntent, setSetupIntent] = useState<string>();
  const [setupBusy, setSetupBusy] = useState(false);
  const [adding, setAdding] = useState<{ scope: string; repo: string }>();
  const repo = privateCloud ? checkoutRepo(projects, path) : remote?.startsWith("github.com/") ? remote.slice(11) : undefined;
  const linked = !privateCloud && local && path && w && overview ? readLocalStorage("cloud.project." + overview.user.id + "." + w.id + "." + path, "") : "";
  const chosen = options.project || linked;
  const project = chosen ? projectsInScope.find(p => p.id === chosen) : uniqueProject(projectsInScope, repo);
  const privateTask = privateCloud && !!options.cloud;
  const pushed = !privateCloud && path && project?.repo ? cloudBranches(branches) : null;
  const mismatch = !!options.workspace && (options.workspace !== team?.id || options.user !== overview?.user.id);
  const available = options.cloud && team && overview ? overview.sizes.filter(s => sizeAllowed(team, s)) : [];
  const preferred = privateTask ? available.find(s => s.id === project?.size)?.id : project?.size;
  const size = options.size ?? preferred ?? available.find(s => s.id === "large")?.id ?? available[0]?.id;
  const review = useSetupReview(team, !privateCloud && !mismatch && options.cloud && team && overview?.projectSetup ? project : undefined, overview?.user.id, draft?.id);
  const launch = !privateCloud && !mismatch && options.cloud && team && project && overview?.projectSetup ? {
    ref: setup, setup: review, w: team, project: project.id, weight: available.find(s => s.id === size)?.weight,
    simulated: overview.local || overview.demo,
  } : undefined;
  const primary = privateTask && !mismatch && project?.repo && project.branch ? { repo: project.repo, branch: project.branch } : undefined;
  const checkouts = primary && options.checkouts?.[0]?.repo === primary.repo ? options.checkouts : undefined;
  const scope = setupKey(path, primary?.repo);
  const extra = primary && adding?.scope === scope ? adding.repo : undefined;
  const connected = uniqueProject(projectsInScope, extra);
  const canAdd = primary && overview?.hosted?.setup && overview.versions?.github && !extra;
  const validCheckouts = !options.checkouts || !!checkouts && checkouts.every(c => projectsInScope.some(p => p.repo === c.repo));
  const repositories = primary ? {
    loadBranches: (slug: string) => invoke<string[]>("github_branches", { slug }, LOCAL),
    discover: canAdd ? async () => {
      const repos = await invoke<GithubRepo[]>("github_repos", {}, LOCAL);
      return repos.map(r => r.slug);
    } : undefined,
    connect: canAdd ? (repo: string) => {
      if (checkouts && checkouts.length >= 5) return error("Choose up to five repositories.");
      setAdding({ scope, repo });
    } : undefined,
    items: [project!, ...projectsInScope.filter(p => p !== project && p.repo && p.branch)].map(p => {
      const current = checkouts?.find(c => c.repo === p.repo);
      const branch = current?.branch ?? p.branch!;
      const pushed = p === project && repo?.toLowerCase() === p.repo.toLowerCase() ? cloudBranches(branches)?.branches : [];
      return { repo: p.repo, branch, defaultBranch: p.branch!, selected: p === project || !!current,
        branches: [...new Set([p.branch!, ...pushed ?? [], branch])] };
    }),
    onChange: (repo: string, branch: string | null) => {
      const next = [...checkouts ?? [primary]];
      const index = next.findIndex(item => item.repo === repo);
      if (branch === null) {
        if (index <= 0) return;
        next.splice(index, 1);
      } else if (index >= 0) next[index] = { repo, branch };
      else if (next.length < 5) next.push({ repo, branch });
      else return error("Choose up to five repositories.");
      change({ checkouts: next.length === 1 && next[0].branch === primary.branch ? undefined : next });
    },
  } : undefined;
  const includeConnected = useEffectEvent((repo: string, branch: string) => {
    setAdding(undefined);
    repositories?.onChange(repo, branch);
  });
  useEffect(() => {
    if (connected?.branch) includeConnected(connected.repo, connected.branch);
    else if (adding && !extra) setAdding(undefined);
  }, [adding, extra, connected?.repo, connected?.branch]);
  function change(patch: Partial<TaskOptions>) {
    const next = { ...options, ...patch };
    if (mismatch && patch.audience && options.cloud && patch.cloud !== false) return error("Reset the Cloud destination before choosing access.");
    if (patch.cloud !== undefined || patch.project !== undefined) {
      setAdding(undefined);
      next.checkouts = undefined;
    }
    if (patch.audience || patch.cloud !== undefined) {
      const scoped = next.cloud || (next.audience && next.audience !== "private");
      next.workspace = scoped ? w?.id : undefined;
      next.user = scoped ? overview?.user.id : undefined;
    }
    if (draft) update(draft.id, { taskOptions: next });
    else setFresh(next);
  }
  function setupKey(path: string | null, repo?: string) {
    return JSON.stringify([overview?.user.id, w?.id, draft?.id, path, repo]);
  }
  function select(active: boolean, nextPath?: string, attached?: Project) {
    if (active && !plan) return;
    if (active && privateCloud) {
      const checkout = nextPath ?? path;
      const selectedRepo = checkoutRepo(attached ? [attached] : projects, checkout);
      const target = checkout ? uniqueProject(projectsInScope, selectedRepo) :
        project ?? (projectsInScope.length === 1 ? projectsInScope[0] : undefined);
      setSetupIntent(!target && selectedRepo ? setupKey(checkout, selectedRepo) : undefined);
      change({ cloud: true, project: target?.id, branch: undefined, size: undefined, audience: "private", users: [] });
      return;
    }
    const providers = active && harness && overview?.agents[harness];
    if (active && (!ready || (providers && !providers.some(id => overview?.connections.includes(id))))) {
      return openCloudSettings.emit("accounts");
    }
    if (active && path && !project) {
      return openCloudSettings.emit(local ? { projects: true, name: group?.name, localPath: path, repo } : "workspaceProjects");
    }
    if (active && w && project && (project.audience === "private" || (project.repo && overview && canPublish(overview)))) {
      change({ cloud: true, project: project.id, branch: undefined, size: undefined, audience: "private", users: [] });
      return;
    }
    const audience = active && w && (w.mySharing === "workspace" || w.mySharing === "inherit" && w.defaultSharing === "workspace") ? "workspace" : "private";
    change({ cloud: active, project: active ? project?.id : undefined, branch: undefined, size: undefined, audience, users: [] });
  }
  const privateSetup = privateTask && !mismatch && team && overview && (!project || extra) ? {
    workspace: team.id, overview, repo: extra ?? (chosen ? undefined : repo), path, onBusy: setSetupBusy,
    auto: !!extra || setupIntent === setupKey(path, repo), cancel: () => extra ? setAdding(undefined) : select(false),
  } : undefined;
  const configuring = setupBusy && privateSetup?.repo
    ? { repo: privateSetup.repo, cancel: privateSetup.cancel } : undefined;
  const problem = options.cloud && !ready ? "This destination is unavailable. Choose a local machine to continue." :
    mismatch ? "Switch back to this task’s workspace or reset its destination." :
    privateTask && !project ? repo ? "Finish Cloud setup before sending." : "Choose a GitHub project." :
    extra ? "Finish adding the repository before sending." :
    privateTask && !validCheckouts ? "Repository access changed. Reset the Cloud destination." :
    privateTask && checkouts && !overview?.privateCheckouts ? "This Cloud service needs an update to run the selected repositories and branches." :
    privateTask && options.audience !== "private" ? "Reset the Cloud destination to start a private task." :
    options.audience === "specific" && !options.users?.length ? "Choose members under Access." :
    options.cloud && (!team || !overview || (privateTask ? !canLaunchOnSize(overview, available.find(s => s.id === size)) : overview.compute === false)) ? "Cloud compute is unavailable. Choose a local machine." :
    options.cloud && (path || options.project) && !project ? "Choose a workspace project." :
    launch && review.expectedSetup === undefined ? "Review the project setup before sending." : null;

  async function sentLocal(sessionId: string, message: string) {
    organize(sessionId, options);
    if (!draft) setFresh(current => current === options ? {} : current);
    if (!local || !options.workspace || options.audience === "private") return;
    try {
      await publishTask(sessionId, message, options);
      await loadOverview();
    } catch (e) { error("Couldn’t sync this local task. " + (e as Error).message); }
  }

  async function sendCloud(name: string, harness: string, settings: object) {
    if (sending.current || !ready || !team || !overview || problem) return false;
    if (privateTask) {
      if (!dispatch.current || !project) return false;
      sending.current = true;
      setPending(true);
      try {
        const selected = "model" in settings && typeof settings.model === "string" ? settings.model : undefined;
        const model = harness === "codex" && selected === "gpt6_astra" ? "gpt-6-astra" : selected;
        const effort = "effort" in settings && typeof settings.effort === "string" ? settings.effort : undefined;
        const prompt = firstPrompt(name, overview.user.id, cloudScope(team.id, project.id));
        if (prompt.length > 16000) {
          error("Shorten the message or your instructions to fit the 16,000-character Cloud limit.");
          return false;
        }
        const sent = await dispatch.current(prompt, {
          ...(overview.privateModels && model && { model, effort }), checkouts, labels: options,
        });
        if (sent && !draft) setFresh(current => current === options ? {} : current);
        return sent;
      } finally { sending.current = false; setPending(false); }
    }
    const providers = overview.agents[harness];
    if (!providers) { error("Choose an agent supported by this Cloud workspace."); return false; }
    const modelProvider = providers.find(p => overview.connections.includes(p));
    if (!modelProvider) { openCloudSettings.emit("accounts"); return false; }
    if (!available.some(s => s.id === size)) { error("Choose an available machine size."); return false; }
    const extras = launch && setup.current?.();
    if (launch && !extras) return false;
    sending.current = true;
    setPending(true);
    try {
      const { id } = await request<{ id: string }>("create", {
        workspace: team.id, kind: "task", name, harness, modelProvider, size, project: project?.id,
        branch: project?.repo ? options.branch?.trim() ?? project.branch ?? pushed?.defaultBase : undefined, audience: options.audience, users: options.users ?? [],
        labels: sharedLabels(options), ...settings, ...extras,
      });
      organize(id, options);
      if (!draft) setFresh(current => current === options ? {} : current);
      await loadOverview().catch(() => error("Task started. Refresh Cloud machines to open it."));
      if (onStarted) onStarted(id); else cloudDialog.emit({ machine: id });
      return true;
    } catch (e) { error((e as Error).message); return false; }
    finally { sending.current = false; setPending(false); }
  }
  const picked = ready && options.cloud && !(privateTask && path) ? project : undefined;
  return { options, overview, team, project, pushed,
    privateSetup,
    privateLaunch: privateTask && !mismatch && team && overview && project ? {
      dispatch, workspace: team.id, overview, project: project.id, size, harness,
    } : undefined, change, sentLocal, sendCloud, launch, reset: () => setFresh({}),
    held: pending ? "Starting Cloud task…" : problem, destination: { active: ready && !!options.cloud, select,
      privateTask, repositories, configuring,
      cloudReady: !!primary && !extra && !!overview?.versions?.github && validCheckouts,
      fixedBranch: privateTask ? checkouts?.[0]?.branch ?? project?.branch : undefined,
      projectId: picked?.id, projectName: picked?.name || picked?.repo,
      repo: !privateCloud && ready && options.cloud && options.audience === "private" && project?.repo && overview && canPublish(overview) ? project.repo : undefined,
      pick: (id: string) => change({ cloud: true, project: id, branch: undefined, size: undefined, audience: "private", users: [] }) } };
}
