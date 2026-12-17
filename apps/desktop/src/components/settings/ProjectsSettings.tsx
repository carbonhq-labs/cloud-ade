import { useState } from "react";
import { GitBranch, Plus, Search } from "lucide-react";
import GitHubIcon from "@/components/GitHubIcon";
import { ManageLogins } from "@/components/cloud/HostedLogins";
import { PrivateProjectSetup } from "@/components/cloud/PrivateProjectSetup";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { nativeMac, openCloudSettings, useCloudAccount, type Overview, type ProjectSetup, type Workspace } from "@/lib/workspaceCloud";
import { drawer } from "./ConnectionCard";

export default function ProjectsSettings({ projectSetup }: { projectSetup?: ProjectSetup }) {
  const { overview, w } = useCloudAccount(true);
  if (!overview?.hosted || !overview.privateTasks || !w?.owner || !w.plan) {
    return <Button variant="outline" onClick={() => openCloudSettings.emit("cloudAccount")}>Open Cloud account</Button>;
  }
  return <Projects key={JSON.stringify([overview.user.id, w.id, projectSetup?.localPath])}
    overview={overview} w={w} projectSetup={projectSetup} />;
}

function Projects({ overview, w, projectSetup }: { overview: Overview; w: Workspace; projectSetup?: ProjectSetup }) {
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(!!projectSetup);
  const [created, setCreated] = useState("");
  const canCreate = !!(nativeMac && overview.macLogins && overview.hosted?.setup);
  const projects = w.projects.filter(p => p.audience === "private" && p.creator === overview.user.id && !p.archived)
    .sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
  const visible = projects.filter(p => [p.repo, p.name, p.branch].some(value => value?.toLowerCase().includes(search.trim().toLowerCase())));
  return <div className="settings-stack text-ui">
    <section className="settings-section" data-setting="Projects">
      <header><h2>Projects</h2><p className="text-muted-foreground">Private repositories in {w.name}.</p></header>
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-8" aria-label="Search projects" placeholder="Search projects" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <Button size="sm" disabled={!canCreate} onClick={() => { setCreated(""); setOpen(true); }}><Plus />New project</Button>
      </div>
      {created && <p role="status">{created} added to {w.name}.</p>}
      <div className="settings-card settings-rows">
        {visible.length ? visible.map(p => <div key={p.id} className="flex flex-wrap items-center gap-3">
          <GitHubIcon className="size-5" />
          <div className="mr-auto min-w-0 break-all">{p.name || p.repo}
            <p className="flex items-center gap-1 text-muted-foreground">
              {p.name && p.name !== p.repo && p.repo}<GitBranch className="size-3 shrink-0" />{p.branch || "Default branch"}
            </p>
          </div>
          {p.setupVersion != null && <span className="text-muted-foreground">Setup v{p.setupVersion}</span>}
          {!!p.updated && <span className="text-muted-foreground">Updated {new Date(p.updated * 1000).toLocaleDateString()}</span>}
        </div>) : <div className="text-muted-foreground">{projects.length ? "No projects match your search." : "No projects yet."}</div>}
      </div>
    </section>
    <section className="settings-section" data-setting="Setup">
      <header><h2>Setup</h2></header>
      <div className="settings-card settings-rows">
        <div className="flex items-center justify-between gap-2">
          <div>GitHub<p className="text-muted-foreground">{overview.versions.github ? "Connected for private checkouts." : "Connect GitHub to add a repository."}</p></div>
          {canCreate && <ManageLogins overview={overview} workspace={w.id} />}
        </div>
      </div>
    </section>
    <Dialog open={canCreate && open} onOpenChange={setOpen}>
      <DialogContent className={`${drawer} content-start`}>
        <DialogTitle>New project</DialogTitle>
        <DialogDescription>Set up a private repository in {w.name}.</DialogDescription>
        {open && <PrivateProjectSetup overview={overview} workspace={w.id} initialRepo={projectSetup?.repo}
          onCreated={repo => { setSearch(""); setCreated(repo); setOpen(false); }} />}
      </DialogContent>
    </Dialog>
  </div>;
}
