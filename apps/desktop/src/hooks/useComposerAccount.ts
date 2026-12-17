import { useCloudAccount } from "@/lib/workspaceCloud";

export function useComposerAccount() {
  const account = useCloudAccount("tasks");
  const { overview, w, plan } = account;
  const privateCloud = !!(overview?.hosted && overview.privateTasks && overview.macLogins && w?.owner && plan);
  if (!privateCloud && (overview?.hosted || overview?.sandbox)) {
    return { ...account, privateCloud, w: undefined, plan: undefined, ready: false, projectsInScope: [] };
  }
  const projectsInScope = w?.projects.filter(p => !p.archived && (!privateCloud ||
    (p.audience === "private" && p.creator === overview?.user.id))) ?? [];
  return { ...account, privateCloud, projectsInScope, ready: privateCloud || account.ready };
}
