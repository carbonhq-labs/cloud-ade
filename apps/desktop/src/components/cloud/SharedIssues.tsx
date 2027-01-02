import { useTranslate } from "@/lib/i18n";
import { TrackerIssues } from "./TrackerSources";
import { useCallback, useEffect, useRef, useState } from "react";
import { Cloud, FileText, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { openSharedIssue, useAskedIssue } from "@/lib/sharedIssue";
import { hasIssues, request, useCloudAccount, type Workspace } from "@/lib/workspaceCloud";

type Item = { labels?: string[]; number?: number; id: string; kind: string; title: string; revision: number; creator: string; state: string; assignee: string | null };
type Draft = Partial<Item> & { body?: string };
const styles = "text-ui [&_button]:rounded-full [&_button]:transition-colors [&_button:active]:scale-none! [&_button:active]:translate-none!";

/// The issues a workspace keeps on Carbon Cloud.
export function SharedIssues({ inline = false, search = "" }: { inline?: boolean; search?: string }) {
  const tr = useTranslate();
  const { w, overview } = useCloudAccount(true);
  const [open, setOpen] = useState(false);
  const asked = useAskedIssue();
  useEffect(() => { if (asked) setOpen(true); }, [asked]);
  if (!w?.plan || !overview || !hasIssues(overview)) return null;
  const content = <Library key={w.id} w={w} user={overview.user.id} search={search} />;
  if (inline) return <section className={`my-3 rounded-xl border border-border p-3 ${styles}`}>
    <h2 className="mb-2 truncate font-medium">{w.name} · {tr("All issues")}</h2>{content}
  </section>;
  return <Dialog open={open} onOpenChange={setOpen}>
    <Button size="sm" variant="outline" className="rounded-full transition-colors active:translate-none!" onClick={() => setOpen(true)}>
      <Cloud />{tr("All issues")}
    </Button>
    <DialogContent aria-describedby={undefined} className={`flex max-h-[92dvh] w-[94vw] max-w-3xl flex-col overflow-y-auto ${styles}`}>
      <DialogTitle className="mr-7 truncate">{w.name} · {tr("All issues")}</DialogTitle>
      {content}
    </DialogContent>
  </Dialog>;
}

function Library({ w, user, search }: { w: Workspace; user: string; search: string }) {
  const tr = useTranslate();
  const [items, setItems] = useState<Item[]>([]);
  const [draft, setDraft] = useState<Draft>();
  const [deleting, setDeleting] = useState<Item>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const workspace = w.id;
  const refresh = useCallback(async () => {
    const n = ++generation.current;
    const rows = await request<Item[]>("sharedList", { workspace });
    if (n === generation.current) setItems(rows);
  }, [workspace]);
  useEffect(() => {
    const reload = () => { void refresh().catch(e => setError(String(e))); };
    reload();
    const timer = setInterval(reload, 4000);
    const turns = generation;
    return () => { clearInterval(timer); turns.current++; };
  }, [refresh]);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try { await fn(); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  const issueKey = (row: Item) => row.number ? (w.workflow?.prefix ?? "ISS") + "-" + row.number : "";
  const rows = items.filter(row => row.kind === "issue" && [row.title, issueKey(row), ...row.labels ?? []].join(" ").toLowerCase().includes(search.toLowerCase()));
  const edit = (id: string) => run(async () => setDraft(await request<Draft>("sharedRead", { workspace, id })));
  const asked = useAskedIssue();
  useEffect(() => {
    if (asked?.workspace !== workspace) return;
    openSharedIssue(null);
    void edit(asked.id);
    // Taken once; `edit` is new on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, workspace]);
  return <>
    {error && <p role="alert" className="my-2 text-destructive">{error}</p>}
    {deleting && <Dialog open onOpenChange={open => { if (!open) setDeleting(undefined); }}>
      <DialogContent className={styles} aria-describedby={undefined}>
        <DialogTitle>{tr("Delete")} {deleting.title} {tr("for everyone?")}</DialogTitle>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setDeleting(undefined)}>{tr("Cancel")}</Button>
          <Button variant="destructive" onClick={() => {
            setDeleting(undefined);
            void run(async () => {
              await request("sharedDelete", { workspace, id: deleting.id, revision: deleting.revision });
              await refresh();
            });
          }}>{tr("Delete")}</Button>
        </div>
      </DialogContent>
    </Dialog>}
    <fieldset disabled={busy} className="min-w-0">
      {draft ? <form key={draft.id} className="grid gap-3" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const values = Object.fromEntries(form);
        void run(async () => {
          await request("sharedWrite", { ...draft, ...values, labels: form.getAll("labels"), workspace });
          setDraft(undefined);
          await refresh();
        });
      }}>
        <Input autoFocus required maxLength={200} aria-label={tr("Title")} name="title" defaultValue={draft.title} placeholder={tr("Issue name")} />
        <textarea name="body" aria-label={tr("Content")} className="min-h-44 rounded-lg border border-border bg-background p-3 select-text"
          defaultValue={draft.body} placeholder={tr("Description")} />
        <div className="flex flex-wrap gap-3">
          <select className="rounded-full border border-border bg-background px-3 py-1" name="state" aria-label={tr("Status")} defaultValue={draft.state}>
            {(w.workflow?.states ?? ["Open", "In progress", "Done"]).map(state => <option key={state}>{state}</option>)}
          </select>
          <select className="rounded-full border border-border bg-background px-3 py-1" name="assignee" aria-label={tr("Assignee")} defaultValue={draft.assignee ?? ""}>
            <option value="">{tr("Unassigned")}</option>{w.members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          {w.workflow?.labels.map(label => <label key={label} className="flex items-center gap-1">
            <input type="checkbox" name="labels" value={label} defaultChecked={draft.labels?.includes(label)} />{label}
          </label>)}
        </div>
        <p className="text-muted-foreground">{tr("Everyone in")} {w.name} {tr("can view and edit this issue.")}</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => { setDraft(undefined); setError(""); }}>{tr("Cancel")}</Button>
          <Button>{draft.id ? tr("Save changes") : tr("Create issue")}</Button>
        </div>
      </form> : <>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="mr-auto text-xs text-muted-foreground">{tr("Shared with everyone in")} {w.name}</span>
          <Button size="sm" onClick={() => { setError(""); setDraft({ kind: "issue" }); }}><Plus />{tr("New issue")}</Button>
        </div>
        <div className="max-h-[48dvh] divide-y divide-border overflow-y-auto">
          {!rows.length && <p className="py-4 text-center text-muted-foreground">{tr("No shared issues here.")}</p>}
          {rows.map(row => <div key={row.id} className="flex items-center gap-2 py-1">
            <Button className="min-w-0 flex-1 justify-start font-normal" variant="ghost" onClick={() => edit(row.id)}>
              <FileText />
              <span className="truncate">{row.title}</span>
            </Button>
            {row.state && <span className="text-xs text-muted-foreground">{[issueKey(row), ...row.labels ?? [], row.state].filter(Boolean).join(" · ")} · {w.members.find(m => m.id === row.assignee)?.name ?? tr("Unassigned")}</span>}
            {(w.owner || row.creator === user) && <Button aria-label={(tr("Delete") + " ") + row.title} variant="ghost" size="icon-xs" onClick={() => setDeleting(row)}><Trash2 /></Button>}
          </div>)}
        </div>
        {w.sources?.map(source => <TrackerIssues key={source.tracker + source.id} source={source} search={search} />)}
      </>}
    </fieldset>
  </>;
}
