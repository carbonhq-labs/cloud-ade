import { translate, useTranslate } from "@/lib/i18n";
import { useEffect, useState, type FormEvent } from "react";
import { PlusOutline12, TrashOutline12 } from "@/components/icons/nucleo";
import { readWorkflow, usePrivateWorkflow } from "@/components/cloud/PrivateWorkflow";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { request, type Overview, type Project, type Workspace } from "@/lib/workspaceCloud";

type Field = "label" | "author" | "base" | "head" | "title";
type Op = "any" | "none" | "contains";
type Condition = { field: Field; op: Op; values: string[] };
type Kind = "filter" | "ignore" | "instruction";
export type Rule = {
  id: string; kind: Kind; project: string | null; repo: string | null; enabled: boolean;
  author: string | null; editable: boolean; conditions?: Condition[]; patterns?: string[]; text?: string;
};
type Rules = { rules: Rule[]; workspaceRules: boolean };

const FIELDS: { value: Field; label: string }[] = [
  { value: "label", get label() { return translate("Label"); } }, { value: "author", get label() { return translate("Author"); } }, { value: "base", get label() { return translate("Base branch"); } },
  { value: "head", get label() { return translate("Head branch"); } }, { value: "title", get label() { return translate("Title"); } },
];
const OPS: Record<Field, { value: Op; label: string }[]> = {
  label: [{ value: "any", label: "is any of" }, { value: "none", label: "is none of" }],
  author: [{ value: "any", label: "is any of" }, { value: "none", label: "is none of" }],
  base: [{ value: "any", label: "matches any of" }, { value: "none", label: "matches none of" }],
  head: [{ value: "any", label: "matches any of" }, { value: "none", label: "matches none of" }],
  title: [{ value: "contains", label: "contains any of" }],
};
const PLACEHOLDER: Record<Field, string> = {
  label: "skip-review, wip", author: "dependabot, renovate", base: "release/*", head: "dependabot/*", title: "[skip review], WIP",
};
const ALL = "*";

const split = (text: string) => [...new Set(text.split(",").map(value => value.trim()).filter(Boolean))];

/// One condition as a sentence, the way the dialog built it: "Label is any of wip, draft".
function describe({ field, op, values }: Condition) {
  const name = FIELDS.find(f => f.value === field)?.label ?? field;
  const verb = OPS[field]?.find(o => o.value === op)?.label ?? op;
  return `${name} ${verb} ${values.join(", ")}`;
}

/// Reads and changes the workspace's review rules, straight from the service or through the
/// private worker's queue on hosted Cloud, where every read is a queued job too.
function useReviewRules(w: Workspace, overview: Overview) {
  const hosted = !!overview.hosted;
  const [state, setState] = useState<Rules>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const workflow = usePrivateWorkflow<Rules>(overview, w.id, "reviewRules", result => { if (result) setState(result); });
  useEffect(() => {
    let live = true;
    (hosted ? readWorkflow<Rules>(w.id, "reviewRules", {}, () => live) : request<Rules>("reviewRules", { workspace: w.id }))
      .then(result => { if (live) setState(result); })
      .catch(e => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, [w.id, hosted]);
  async function change(data: object) {
    setError("");
    if (hosted) return void workflow.send("reviewRules", data);
    setSaving(true);
    try { setState(await request<Rules>("reviewRules", { workspace: w.id, ...data })); }
    catch (e) { setError(String(e)); throw e; }
    finally { setSaving(false); }
  }
  return { state, error, busy: saving || workflow.pending, notice: workflow.notice, change };
}

function scopeLabel(rule: Rule) {
  return rule.project ? rule.repo ?? "Removed repository" : "All repositories";
}

function RuleTable({ kind, rules, columns, busy, onAdd, onRemove, onEnable, cells, empty, label }: {
  kind: Kind; rules: Rule[]; columns: string[]; busy: boolean; empty: string; label: string;
  onAdd?: () => void; onRemove: (rule: Rule) => void; onEnable?: (rule: Rule, on: boolean) => void;
  cells: (rule: Rule) => React.ReactNode[];
}) {
  const tr = useTranslate();
  return <div className="settings-card rule-table" data-kind={kind}>
    <table>
      <thead><tr>
        {columns.map(column => <th key={column} scope="col">{column}</th>)}
        {onEnable && <th scope="col" className="rule-on">{tr("On")}</th>}
        <th className="rule-action">
          {onAdd && <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-xs" aria-label={label} disabled={busy} onClick={onAdd}><PlusOutline12 className="size-3" /></Button>
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
          </Tooltip>}
        </th>
      </tr></thead>
      <tbody>
        {!rules.length && <tr><td colSpan={columns.length + (onEnable ? 2 : 1)} className="rule-empty">{empty}</td></tr>}
        {rules.map(rule => <tr key={rule.id} data-off={!rule.enabled || undefined}>
          {cells(rule).map((cell, i) => <td key={i}>{cell}</td>)}
          {onEnable && <td className="rule-on">
            <Switch aria-label={tr("Use “{{0}}”", rule.text)} checked={rule.enabled} disabled={busy || !rule.editable} onCheckedChange={on => onEnable(rule, on)} />
          </td>}
          <td className="rule-action">
            {rule.editable && <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon-xs" aria-label={tr("Remove rule")} disabled={busy} onClick={() => onRemove(rule)}><TrashOutline12 className="size-3" /></Button>
              </TooltipTrigger>
              <TooltipContent>{tr("Remove")}</TooltipContent>
            </Tooltip>}
          </td>
        </tr>)}
      </tbody>
    </table>
  </div>;
}

const TITLES: Record<Kind, [string, string]> = {
  filter: ["Add rule", "Add rule"], ignore: ["Add ignore paths", "Add paths"], instruction: ["Add instruction", "Add instruction"],
};

/// The Add rule dialog for all three tables: a scope, then conditions, patterns or text.
function RuleDialog({ kind, projects, workspaceRules, onClose, onAdd }: {
  kind: Kind; projects: Project[]; workspaceRules: boolean; onClose: () => void; onAdd: (data: object) => Promise<void>;
}) {
  const tr = useTranslate();
  const scopes = [...workspaceRules ? [{ value: ALL, label: tr("All repositories") }] : [], ...projects.map(p => ({ value: p.id, label: p.repo }))];
  const [scope, setScope] = useState(scopes[0]?.value ?? ALL);
  const [conditions, setConditions] = useState<{ field: Field; op: Op; text: string }[]>([{ field: "label", op: "any", text: "" }]);
  const [patterns, setPatterns] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const ready = kind === "filter" ? conditions.every(c => split(c.text).length) : kind === "ignore" ? split(patterns).length > 0 : !!text.trim();
  const patch = (i: number, value: Partial<(typeof conditions)[number]>) =>
    setConditions(list => list.map((c, j) => j === i ? { ...c, ...value } : c));
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || saving) return;
    const project = scope === ALL ? null : scope;
    const body = kind === "filter" ? { conditions: conditions.map(c => ({ field: c.field, op: c.op, values: split(c.text) })) }
      : kind === "ignore" ? { patterns: split(patterns) } : { text: text.trim() };
    setSaving(true);
    setError("");
    try {
      await onAdd({ add: { kind, project, ...body } });
      onClose();
    } catch (e) { setError(String(e).replace(/^Error: /, "")); }
    finally { setSaving(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-w-xl rule-dialog">
      <DialogHeader><DialogTitle>{TITLES[kind][0]}</DialogTitle></DialogHeader>
      <form onSubmit={submit} className="rule-form">
        <span className="rule-label">{tr("In")}</span>
        <SelectField label={tr("Scope")} size="sm" className="w-64 max-w-full" value={scope} onChange={setScope} options={scopes} />
        {kind === "filter" && <>
          <span className="rule-label">{tr("When")}</span>
          <div className="grid gap-2">
            {conditions.map((c, i) => <div key={i} className="grid gap-2" role="group" aria-label={tr("Condition {{0}}", i + 1)}>
              <div className="flex gap-2">
                <SelectField label={tr("Field")} size="sm" className="w-40" value={c.field} options={FIELDS}
                  onChange={field => patch(i, { field, op: OPS[field][0].value })} />
                <SelectField label={tr("Match")} size="sm" className="min-w-0 flex-1" value={c.op} options={OPS[c.field]} onChange={op => patch(i, { op })} />
              </div>
              <div className="flex items-center gap-2">
                <Input aria-label={tr("Values")} placeholder={PLACEHOLDER[c.field]} value={c.text} autoFocus={i === conditions.length - 1}
                  onChange={e => patch(i, { text: e.target.value })} />
                <Button type="button" variant="ghost" size="icon-sm" aria-label={tr("Remove condition")} disabled={conditions.length === 1}
                  onClick={() => setConditions(list => list.filter((_, j) => j !== i))}><TrashOutline12 className="size-3" /></Button>
              </div>
            </div>)}
            {conditions.length < 5 && <Button type="button" variant="ghost" size="sm" className="justify-self-start"
              onClick={() => setConditions(list => [...list, { field: "label", op: "any", text: "" }])}>
              <PlusOutline12 className="size-3" />{tr("Add condition")}
            </Button>}
            {conditions.length > 1 && <p className="text-muted-foreground">{tr("Skips a pull request when every condition matches.")}</p>}
          </div>
        </>}
        {kind === "ignore" && <>
          <label className="rule-label" htmlFor="rule-patterns">{tr("Patterns")}</label>
          <div className="grid gap-1">
            <Input id="rule-patterns" placeholder={tr("docs/**, *.lock, vendor/")} value={patterns} autoFocus onChange={e => setPatterns(e.target.value)} />
            <p className="text-muted-foreground">{tr("Comma separated.")} <code>**</code> {tr("crosses folders,")} <code>*</code> {tr("stays inside one.")}</p>
          </div>
        </>}
        {kind === "instruction" && <>
          <label className="rule-label" htmlFor="rule-text">{tr("Follow")}</label>
          <textarea id="rule-text" rows={4} maxLength={1600} autoFocus value={text} onChange={e => setText(e.target.value)}
            placeholder={tr("Flag money handled as floating point.")}
            className="min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-2 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30" />
        </>}
        {error && <p role="alert" className="col-span-full text-destructive">{error}</p>}
        <div className="col-span-full flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>{tr("Cancel")}</Button>
          <Button size="sm" disabled={!ready || saving}>{TITLES[kind][1]}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

/// Agent config's three rule tables: PR filters, ignore paths and custom instructions.
export default function ReviewRules({ w, overview, projects }: { w: Workspace; overview: Overview; projects: Project[] }) {
  const tr = useTranslate();
  const { state, error, busy, notice, change } = useReviewRules(w, overview);
  const [adding, setAdding] = useState<Kind>();
  const rules = state?.rules ?? [];
  const canAdd = !!state && (state.workspaceRules || projects.length > 0);
  const remove = (rule: Rule) => change({ remove: rule.id }).catch(() => {});
  const common = { busy, onRemove: remove };
  const section = (kind: Kind, title: string, description: string, table: React.ReactNode) =>
    <section className="settings-section" data-setting={title} key={kind}>
      <header><h2>{title}</h2><p className="text-muted-foreground">{description}</p></header>
      {state ? table : <p role="status" className="px-(--settings-inset) text-muted-foreground">{error || tr("Loading rules…")}</p>}
    </section>;
  return <>
    {section("filter", "PR filters", "Pull requests that match a rule are not reviewed",
      <RuleTable {...common} kind="filter" label={tr("Add rule")} empty={tr("No rules")} columns={["Rule", "Scope", "Source"]}
        rules={rules.filter(r => r.kind === "filter")} onAdd={canAdd ? () => setAdding("filter") : undefined}
        cells={rule => [rule.conditions?.map(describe).join(" and "), scopeLabel(rule), rule.author ?? "Former member"]} />)}
    {section("ignore", "Ignore paths", "Files matching these patterns are not reviewed; a pull request that only touches them is skipped",
      <RuleTable {...common} kind="ignore" label={tr("Add ignore paths")} empty={tr("No ignore paths")} columns={["Scope", "Patterns", "Source"]}
        rules={rules.filter(r => r.kind === "ignore")} onAdd={canAdd ? () => setAdding("ignore") : undefined}
        cells={rule => [scopeLabel(rule), <span className="rule-patterns">{rule.patterns?.map(p => <code key={p}>{p}</code>)}</span>,
          rule.author ?? "Former member"]} />)}
    {section("instruction", "Custom instructions", "Rules Carbon follows on every review",
      <RuleTable {...common} kind="instruction" label={tr("Add instruction")} empty={tr("No instructions")} columns={["Instruction", "Scope", "Source"]}
        rules={rules.filter(r => r.kind === "instruction")} onAdd={canAdd ? () => setAdding("instruction") : undefined}
        onEnable={(rule, enabled) => change({ enable: rule.id, enabled }).catch(() => {})}
        cells={rule => [<span className="rule-text">{rule.text}</span>, scopeLabel(rule), rule.author ?? "Former member"]} />)}
    {state && error && <p role="alert" className="px-(--settings-inset) wrap-anywhere text-destructive">{error}</p>}
    {notice}
    {adding && state && <RuleDialog kind={adding} projects={projects} workspaceRules={state.workspaceRules}
      onClose={() => setAdding(undefined)} onAdd={change} />}
  </>;
}
