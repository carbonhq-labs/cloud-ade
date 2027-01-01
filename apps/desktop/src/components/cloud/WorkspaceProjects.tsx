import { useTranslate } from "@/lib/i18n";
import { useRef, useState } from "react";
import { Folder, FolderGit2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { request, type Workspace, type Project, type Launch, type Overview, type Resource } from "@/lib/workspaceCloud";
import { sizeAllowed } from "@/lib/taskOptions";
import { writeLocalStorage } from "@/hooks/useLocalStorage";
import { panels, type Panel } from "./ProjectEnvironment";
import type { Run } from "./WorkspaceDialog";

type Props = {
  w: Workspace; overview: Overview; refresh: () => Promise<void>; run: Run; launch: Launch;
  share: (p: Resource) => React.ReactNode; configure: (panel: { id: string; panel: Panel }) => void;
};

export function WorkspaceProjects({ w, overview, refresh, run, launch, share, configure }: Props) {
  const tr = useTranslate();
  const [name, setName] = useState(launch.projects ? launch.name ?? "" : "");
  const [repo, setRepo] = useState(launch.repo ?? "");
  const [audience, setAudience] = useState<string>(w.mySharing === "inherit" ? w.defaultSharing : w.mySharing);
  const [selected, setSelected] = useState("");
  const [query, setQuery] = useState("");
  const [archived, setArchived] = useState("active");
  const [members, setMembers] = useState<string[]>([]);
  const slug = repo.trim().replace(/^https:\/\/github\.com\//i, "").replace(/\.git$/, "");
  const valid = (slug ? /^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9._-]*$/i.test(slug) : !!name.trim()) && (audience !== "specific" || members.length > 0);
  const projects = w.projects.filter(p => !!p.archived === (archived === "archived") && [p.name, p.repo].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const user = overview.user.id;
  const [linked, setLinked] = useState(false);
  return <div className="grid gap-3">
    <form className="grid gap-2" data-setting="GitHub repository" onSubmit={e => {
      e.preventDefault();
      if (!valid) return;
      run(async () => {
        const { id } = await request<{ id: string }>("project", { workspace: w.id, repo: slug, name: name.trim() || slug, audience, users: members });
        if (launch.localPath && !linked) {
          writeLocalStorage("cloud.project." + user + "." + w.id + "." + launch.localPath, id);
          setLinked(true);
        }
        setName(""); setRepo(""); setSelected(id); setArchived("active"); setQuery(""); setMembers([]); setAudience("private");
        await refresh();
      });
    }}>
      {!launch.onboarding && <h2 className="font-medium">{tr("Add a project")}</h2>}
      <Input value={name} onChange={e => setName(e.target.value)} aria-label={tr("Project name")} maxLength={180} placeholder={tr("Project name")} />
      <div className="flex flex-wrap items-center gap-2">
        <Input name="repo" value={repo} onChange={e => setRepo(e.target.value)} aria-label={tr("GitHub repository")} placeholder={tr("owner/repository (optional)")} className="flex-[1_1_12rem]" />
        <SelectField label={tr("Project access")} roundedMenu value={audience} onChange={setAudience} className="w-36 rounded-full" options={[
          { value: "private", label: tr("Only me") }, { value: "specific", label: tr("Specific people") }, { value: "workspace", label: tr("Everyone") }]} />
        <Button type="submit" disabled={!valid}>{tr("Add project")}</Button>
      </div>
      {audience === "specific" && <div className="grid gap-1">
        {w.members.length < 2 && <p>{tr("Invite a teammate first.")}</p>}
        {w.members.filter(m => m.id !== user).map(m => <label key={m.id} className="flex items-center gap-2">
          <input type="checkbox" checked={members.includes(m.id)} onChange={e => setMembers(e.target.checked ? [...members, m.id] : members.filter(id => id !== m.id))} />{m.name} · {m.email}
        </label>)}
      </div>}
      <p className="text-xs text-muted-foreground">{slug ? tr("Each machine gets its own GitHub checkout. Local changes stay on this device.") :
        tr("Leave the repository blank to start empty. You can upload a folder after creating the project.")}</p>
    </form>
    <div className="mt-2 flex gap-2">
      <Input type="search" aria-label={tr("Find a project")} placeholder={tr("Find a project")} value={query} onChange={e => setQuery(e.target.value)} />
      <SelectField label={tr("Show projects")} roundedMenu value={archived} onChange={setArchived} options={[{ value: "active", label: tr("Active") }, { value: "archived", label: tr("Archived") }]} />
    </div>
    {!projects.length && <p className="py-2 text-muted-foreground">{tr("No matching projects.")}</p>}
    {projects.map(p => {
      const mine = p.creator === user;
      const save = (data: object) => run(async () => {
        await request("projectSettings", { workspace: w.id, id: p.id, ...data });
        await refresh();
        setSelected("");
      });
      return <section key={p.id} className="grid gap-3 border-t border-border pt-3">
        <div className="flex flex-wrap items-center gap-2">
          {p.repo ? <FolderGit2 className="size-4" /> : <Folder className="size-4" />}
          <div className="mr-auto min-w-0 flex-1"><p className="truncate">{p.name || p.repo}</p>
            <p className="truncate text-xs text-muted-foreground">{p.repo ? p.name && p.name !== p.repo ? p.repo : "GitHub" : (p.fileCount ? p.fileCount + (" " + tr("uploaded files")) : tr("Empty project"))}</p></div>
          {share(p)}
          <Button size="xs" variant="outline" aria-expanded={selected === p.id} onClick={() => setSelected(selected === p.id ? "" : p.id)}>{selected === p.id ? tr("Close") : tr("Settings")}</Button>
        </div>
        {selected === p.id && <>
          <form onSubmit={e => { e.preventDefault(); save(Object.fromEntries(new FormData(e.currentTarget))); }}>
            <fieldset disabled={!mine || !!p.archived} className="grid gap-3">
              <label className="grid gap-1">{tr("Name")}<Input name="name" required maxLength={180} defaultValue={p.name || p.repo} /></label>
              {p.repo && ("setupVersion" in p && p.setupVersion ? <p className="text-muted-foreground">{tr("Manage branches in Setup and snapshots.")}</p> :
                <label className="grid gap-1">{tr("Base branch")}<Input name="branch" placeholder={tr("Repository default")} defaultValue={p.branch ?? ""} /></label>)}
              <MachineDefault w={w} overview={overview} p={p} />
              <label className="grid gap-1">{tr("Instructions for every Cloud task in this project")}
                <textarea className="rounded-xl border border-border bg-background p-3" name="instructions" maxLength={8000} defaultValue={p.instructions} rows={3} /></label>
              {mine && !p.archived && <Button className="justify-self-end" size="sm">{tr("Save settings")}</Button>}
            </fieldset>
          </form>
          {!p.archived && <div className="flex flex-wrap gap-1">
            {(Object.keys(panels) as Panel[]).map(panel => {
              const { icon: Icon, label } = panels[panel];
              return <Button key={panel} size="xs" variant="outline" onClick={() => configure({ id: p.id, panel })}><Icon />{label}</Button>;
            })}
          </div>}
          {mine && !p.repo && !p.archived && <FolderUpload p={p} w={w} refresh={refresh} run={run} />}
          {mine && <Button variant="ghost" size="sm" className="justify-self-start" onClick={() => save({ archived: !p.archived })}>{p.archived ? tr("Restore project") : tr("Archive project")}</Button>}
        </>}
      </section>;
    })}
  </div>;
}

function MachineDefault({ w, overview, p }: { w: Workspace; overview: Overview; p: Project }) {
  const tr = useTranslate();
  const [size, setSize] = useState(p.size ?? "");
  return <div className="flex items-center justify-between gap-2">{tr("Machine size")}
    <input type="hidden" name="size" value={size} />
    <SelectField label={tr("Default machine size")} roundedMenu value={size} onChange={setSize} options={[{ value: "", label: tr("Default") },
      ...overview.sizes.filter(s => sizeAllowed(w, s)).map(s => ({ value: s.id, label: s.cpu + " CPU / " + s.ram + " GB" }))]} />
  </div>;
}

function FolderUpload({ p, w, run, refresh }: { p: Project; w: Workspace; run: Run; refresh: () => Promise<void> }) {
  const tr = useTranslate();
  const picker = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [skipped, setSkipped] = useState(0);
  const [remove, setRemove] = useState(false);
  const bytes = files.reduce((total, file) => total + file.size, 0);
  const path = (f: File) => (f.webkitRelativePath ?? "").split("/").slice(1).join("/") || f.name;
  const upload = () => run(async () => {
    if (!remove && (files.length > 2000 || bytes > 12 * 1048576)) throw new Error(tr("Choose a smaller folder."));
    const data = await Promise.all(files.map(async file => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let string = "";
      for (let i = 0; i < bytes.length; i += 8192) string += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return { path: path(file), content: btoa(string) };
    }));
    await request("projectFiles", { workspace: w.id, project: p.id, confirm: true, remove, files: data });
    setRemove(false); setFiles([]); setSkipped(0);
    await refresh();
  });
  return <div className="grid gap-2 rounded-xl bg-muted/40 p-3">
    <h3>{tr("Folder copy")}</h3>
    <p className="text-xs text-muted-foreground">{tr("New Cloud tasks use this copy.")} {p.audience === "workspace" ? (tr("Everyone in") + " ") + w.name + (" " + tr("can read it.")) : p.audience === "specific" ? tr("You and the selected project members can read it.") : tr("Only you have project access.")} {tr("Existing machines keep their files. Snapshots are disabled for uploaded copies.")}</p>
    <input type="file" multiple hidden ref={node => { picker.current = node; node?.setAttribute("webkitdirectory", ""); }} onChange={e => {
      const list = Array.from(e.target.files ?? []);
      const safe = list.filter(f => !/(^|\/)(\.|(?:node_modules|target|dist|build|credentials|id_rsa|id_ed25519)(\/|$))|\.(pem|key|p12|pfx|env)$/i.test(path(f)));
      setSkipped(list.length - safe.length);
      setFiles(safe);
      setRemove(false);
      e.target.value = "";
    }} />
    <div className="flex gap-2"><Button variant="outline" size="sm" onClick={() => picker.current?.click()}><Upload />{tr("Choose folder")}</Button>
      {!!p.fileCount && <Button variant="ghost" size="sm" onClick={() => { setFiles([]); setRemove(true); }}>{tr("Remove copy")}</Button>}</div>
    {!!skipped && <p>{skipped} {tr("hidden, build or sensitive files excluded.")}</p>}
    {!!files.length && <>
      <p>{files.length} {tr("files ·")} {(bytes / 1048576).toFixed(2)} {tr("MB. Check for secrets before uploading. Limit 2,000 files and 12 MB.")}</p>
      <div className="max-h-48 overflow-auto">{files.slice(0, 2000).map(f => <label key={path(f)} className="flex gap-2 text-xs">
        <input type="checkbox" checked onChange={() => setFiles(files.filter(other => other !== f))} />{path(f)}</label>)}</div>
    </>}
    {(!!files.length || remove) && <div className="flex flex-wrap justify-end gap-2">
      <Button variant="ghost" size="sm" onClick={() => { setFiles([]); setRemove(false); setSkipped(0); }}>{tr("Cancel")}</Button>
      <Button size="sm" disabled={files.length > 2000 || bytes > 12 * 1048576} onClick={upload}>{remove ? tr("Confirm removal") : p.fileCount ? tr("Confirm replacement") : tr("Confirm upload")}</Button>
    </div>}
  </div>;
}
