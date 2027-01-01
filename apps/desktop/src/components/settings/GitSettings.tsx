import { translate, useTranslate } from "@/lib/i18n";
import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Plus, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import {
  botName, PR_DEFAULTS, validBot, validDays, validEmail, validPrefix,
  type AgentPreferences, type Author, type PrDefaults,
} from "@/lib/agentPreferences";
import { relativeTime } from "@/lib/format";
import { botsSeen, orgDefaults, prFeedbackChanged } from "@/lib/prFeedback";
import { loadOverview, request, type Workspace } from "@/lib/workspaceCloud";
import { saveSetting } from "@/components/cloud/PrivateWorkflow";
import SettingRow from "./SettingRow";

const AUTHORS: { value: Author; label: string; description: string }[] = [
  { value: "coauthor", get label() { return translate("You, Carbon co-author"); }, get description() { return translate("Your Git identity authors, Carbon credited as co-author"); } },
  { value: "me", get label() { return translate("You"); }, get description() { return translate("Your Git identity authors, no co-author"); } },
  { value: "carbon-coauthor", get label() { return translate("Carbon, you co-author"); }, get description() { return translate("Carbon authors, you credited as co-author"); } },
  { value: "carbon", label: "Carbon", get description() { return translate("Carbon authors, no co-author"); } },
];

type Choice = { value: string; label: string };
const PULL: Choice[] = [{ value: "ready", get label() { return translate("Ready for review"); } }, { value: "draft", get label() { return translate("Draft"); } }];
const SHOWN: Choice[] = [{ value: "on", get label() { return translate("Shown"); } }, { value: "off", get label() { return translate("Hidden"); } }];
const REACT: Choice[] = [{ value: "on", get label() { return translate("React"); } }, { value: "off", get label() { return translate("Ignore"); } }];

/// How one pull request row reads and writes its value as a select option.
type Row = { key: Exclude<keyof PrDefaults, "conflictMaxDays" | "botList">; choices: Choice[] };
const flag = (value: boolean) => value ? "on" : "off";
const asText = (row: Row, pr: PrDefaults) => row.key === "pull" ? pr.pull : flag(pr[row.key]);
const fromText = (row: Row, text: string): Partial<PrDefaults> =>
  row.key === "pull" ? { pull: text as PrDefaults["pull"] } : { [row.key]: text === "on" };

const PR_ROWS: (Row & { id: string; label: string; description: string })[] = [
  { key: "pull", choices: PULL, id: "pull-request-mode", get label() { return translate("Open pull requests as"); },
    get description() { return translate("Drafts stay unpublished until you ask for a ready pull request"); } },
  { key: "openLink", choices: SHOWN, id: "open-link", get label() { return translate("Open in Carbon link"); },
    get description() { return translate("Adds an Open in Carbon link to pull requests the agent opens"); } },
  { key: "human", choices: REACT, id: "human-feedback", get label() { return translate("Human feedback"); }, get description() { return translate("Reviews and comments from people"); } },
  { key: "ci", choices: REACT, id: "ci-results", get label() { return translate("CI results"); },
    get description() { return translate("When checks fail, pass or never report on a pull request the agent watches"); } },
  { key: "conflict", choices: REACT, id: "conflict-response", get label() { return translate("Conflict response"); },
    get description() { return translate("When an open pull request becomes conflicted"); } },
];
const BOT_ROW = { key: "bots", choices: REACT, id: "bot-feedback", get label() { return translate("Review bot feedback"); },
  get description() { return translate("Reviews and comments from listed bots"); } } as const;

/// A select on the You tab: a value of its own, or the workspace's with a quiet mark saying so.
function PrSelect({ row, own, base, mark, onChange }: {
  row: Row & { id: string; label: string };
  own: Partial<PrDefaults>;
  base: PrDefaults;
  /// `Org` under a workspace, `Default` without one, or `null` on the Org tab itself.
  mark: string | null;
  onChange: (patch: Partial<PrDefaults>) => void;
}) {
  const tr = useTranslate();
  const inherits = mark !== null && own[row.key] === undefined;
  const value = inherits ? "inherit" : asText(row, { ...base, ...own });
  const shown = row.choices.find(c => c.value === asText(row, { ...base, ...own }))?.label;
  const options = mark === null ? row.choices : [
    { value: "inherit", label: tr("{{0}} default", mark), description: row.choices.find(c => c.value === asText(row, base))?.label },
    ...row.choices,
  ];
  return <SelectField label={row.label} size="sm" value={value} options={options}
    triggerContent={<span className="flex items-center gap-1.5" aria-hidden>
      <span>{shown}</span>
      {inherits && <span className="text-muted-foreground">{mark}</span>}
      <ChevronDown className="size-3.5 text-muted-foreground" strokeWidth={1.5} />
    </span>}
    onChange={text => onChange(text === "inherit" ? { [row.key]: undefined } : fromText(row, text))} />;
}

/// Days a conflict may wake a thread after it last ran.
function MaxAge({ own, base, mark, onChange }: {
  own: number | undefined; base: number; mark: string | null; onChange: (days: number | undefined) => void;
}) {
  const tr = useTranslate();
  const [text, setText] = useState(String(own ?? base));
  useEffect(() => setText(String(own ?? base)), [own, base]);
  const inherits = mark !== null && own === undefined;
  return <div className="flex items-center gap-1.5">
    <Input id="conflict-max-age" className="w-16 text-right" inputMode="numeric" value={text}
      aria-invalid={!validDays(Number(text))} onBlur={() => setText(String(own ?? base))}
      onChange={e => {
        setText(e.target.value);
        const days = Number(e.target.value);
        if (validDays(days)) onChange(mark !== null && days === base && own === undefined ? undefined : days);
      }} />
    {inherits ? <span className="w-7 text-muted-foreground">{mark}</span> :
      <Button type="button" variant="ghost" size="icon-sm" aria-label={mark ? tr("Use {{0}} default", mark) : tr("Reset to 3 days")}
        onClick={() => onChange(mark ? undefined : PR_DEFAULTS.conflictMaxDays)}>
        <RotateCcw className="size-3.5" />
      </Button>}
  </div>;
}

/// The bots whose feedback can wake a thread, with when this Mac's watches last saw each.
function BotList({ bots, editable, onChange }: { bots: string[]; editable: boolean; onChange: (bots: string[]) => void }) {
  const tr = useTranslate();
  const [seen, setSeen] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState<string | null>(null);
  useEffect(() => {
    // An older server answers `unknown command`: the column then reads "Not yet".
    botsSeen().then(answer => setSeen(answer && typeof answer === "object" && !Array.isArray(answer) ? answer : {}), () => {});
  }, []);
  const name = botName(adding ?? "");
  const problem = !name ? "" : !validBot(name) ? "Use a GitHub bot name, like coderabbitai." :
    bots.includes(name) ? "That bot is already listed." : "";
  const add = () => {
    if (!name || problem) return;
    onChange([...bots, name]);
    setAdding(null);
  };
  const unlisted = Object.keys(seen).filter(b => !bots.includes(b));
  return <div data-setting="Bot list" className="settings-card text-ui">
    <div className="grid grid-cols-[1fr_8rem_2rem] items-center rounded-lg bg-accent/60 px-3 py-1.5 text-muted-foreground">
      <span>{tr("Bot")}</span><span>{tr("Seen")}</span>
      {editable && <Button type="button" variant="ghost" size="icon-sm" aria-label={tr("Add bot")} onClick={() => setAdding("")}>
        <Plus className="size-3.5" />
      </Button>}
    </div>
    {bots.map(bot => <div key={bot} className="grid grid-cols-[1fr_8rem_2rem] items-center px-3 py-2">
      <span className="truncate">{bot}</span>
      <span className="text-muted-foreground">{seen[bot] ? relativeTime(seen[bot]) : tr("Not yet")}</span>
      {editable && <Button type="button" variant="ghost" size="icon-sm" aria-label={tr("Remove {{0}}", bot)}
        onClick={() => onChange(bots.filter(b => b !== bot))}><X className="size-3.5" /></Button>}
    </div>)}
    {adding !== null && <div className="grid gap-1 px-3 py-2">
      <div className="flex items-center gap-2">
        <Input autoFocus aria-label={tr("Bot name")} placeholder={tr("coderabbitai")} value={adding} aria-invalid={!!problem}
          onChange={e => setAdding(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter") { e.preventDefault(); add(); }
            if (e.key === "Escape") { e.preventDefault(); setAdding(null); }
          }} />
        <Button type="button" size="sm" disabled={!name || !!problem} onClick={add}>{tr("Add")}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(null)}>{tr("Cancel")}</Button>
      </div>
      {problem && <p className="text-destructive">{problem}</p>}
      {!problem && unlisted.length > 0 && <p className="text-muted-foreground">
        {tr("Seen here:")} {unlisted.map((b, i) => <span key={b}>{i > 0 && ", "}
          <button type="button" className="text-foreground underline-offset-2 hover:underline" onClick={() => setAdding(b)}>{b}</button>
        </span>)}
      </p>}
    </div>}
    {!bots.length && adding === null && <p className="px-3 py-2 text-muted-foreground">{tr("No review bots")}</p>}
  </div>;
}

function Section({ title, description, action, children }: {
  title: string; description?: string; action?: ReactNode; children: ReactNode;
}) {
  return <section className="settings-section">
    <header className="flex items-end justify-between gap-4">
      <div><h2>{title}</h2>{description && <p className="text-ui text-muted-foreground">{description}</p>}</div>
      {action}
    </header>
    {children}
  </section>;
}

/// The pull request and bot sections, shared by both tabs. `mark` is `null` on the Org tab.
function PullRequests({ own, base, mark, editable, onChange }: {
  own: Partial<PrDefaults>; base: PrDefaults; mark: string | null; editable: boolean;
  onChange: (patch: Partial<PrDefaults>) => void;
}) {
  const tr = useTranslate();
  const ownBots = mark !== null && own.botList !== undefined;
  return <>
    <Section title={tr("Pull requests")} description={mark === "Org" ? tr("Personal overrides for threads you start. Org default inherits the organization setting.")
      : mark ? tr("For threads you start.") : tr("Organization default for all members. Personal overrides win.")}>
      <fieldset disabled={!editable} className="settings-card settings-rows">
        {PR_ROWS.map(row => <SettingRow key={row.id} id={row.id} asGroup label={row.label} description={row.description}>
          <PrSelect row={row} own={own} base={base} mark={mark} onChange={onChange} />
        </SettingRow>)}
        <SettingRow id="conflict-max-age" label="Merge-conflict max thread age" description={tr("Conflict updates wake threads active within this many days")}>
          <MaxAge own={mark === null ? base.conflictMaxDays : own.conflictMaxDays} base={base.conflictMaxDays} mark={mark}
            onChange={conflictMaxDays => onChange({ conflictMaxDays })} />
        </SettingRow>
      </fieldset>
    </Section>
    <Section title={tr("Review bots")}>
      <fieldset disabled={!editable} className="settings-card settings-rows">
        <SettingRow id={BOT_ROW.id} asGroup label={BOT_ROW.label} description={BOT_ROW.description}>
          <PrSelect row={BOT_ROW} own={own} base={base} mark={mark} onChange={onChange} />
        </SettingRow>
      </fieldset>
    </Section>
    <Section title={tr("Bot list")} description={tr("Only these GitHub bots can leave feedback Carbon acts on")}
      action={mark !== null && <SelectField label={tr("Bot list source")} size="sm" variant="ghost" disabled={!editable}
        value={ownBots ? "own" : "inherit"}
        options={[{ value: "inherit", label: tr("{{0}} default", mark) }, { value: "own", label: tr("Your list") }]}
        onChange={v => onChange({ botList: v === "own" ? [...base.botList] : undefined })} />}>
      <BotList bots={mark === null || ownBots ? (own.botList ?? base.botList) : base.botList}
        editable={editable && (mark === null || ownBots)} onChange={botList => onChange({ botList })} />
    </Section>
  </>;
}

type Editor = { value: AgentPreferences; change: (patch: Partial<AgentPreferences>) => void };

/// The You tab: Git identity and the reader's own pull request overrides.
export function GitYou({ value, change, org }: Editor & { org: PrDefaults | null }) {
  const tr = useTranslate();
  return <>
    <Section title="Git" description={tr("Commit identity, signatures and branch names. Your Git configuration stays unchanged.")}>
      <div className="settings-card settings-rows">
        <SettingRow id="commit-author" asGroup label="Commit author" description={tr("Who authors and co-authors the agent’s commits")}>
          <SelectField label={tr("Commit author")} size="sm" value={value.author} options={AUTHORS}
            onChange={author => change({ author })} />
        </SettingRow>
        <SettingRow id="commit-email" label="Commit email" description={validEmail(value.email)
          ? tr("Used instead of your Git configuration’s email. Leave empty to keep it.")
          : "Enter an email address, like you@company.com."}>
          <Input id="commit-email" type="email" className="w-56" placeholder="you@company.com" maxLength={254}
            value={value.email} aria-invalid={!validEmail(value.email)} onChange={e => change({ email: e.target.value.trim() })} />
        </SettingRow>
        <SettingRow id="signed-commits" label="Signed commits" description={tr("Sign with your existing Git key. The agent stops if signing fails.")}>
          <Switch id="signed-commits" checked={value.sign} onCheckedChange={sign => change({ sign })} />
        </SettingRow>
        <SettingRow id="branch-prefix" label="Branch prefix" description={validPrefix(value.prefix)
          ? tr("Prefix for branches the agent creates. Carbon’s worktree names stay unchanged.")
          : tr("Use lowercase letters, numbers and interior hyphens.")}>
          <div className="flex items-center gap-1">
            <Input id="branch-prefix" className="w-36" value={value.prefix} placeholder={tr("No prefix")} maxLength={48}
              aria-invalid={!validPrefix(value.prefix)} onChange={e => change({ prefix: e.target.value })} />
            <span className="text-muted-foreground">/</span>
          </div>
        </SettingRow>
      </div>
    </Section>
    <PullRequests own={value.pr} base={{ ...PR_DEFAULTS, ...org }} mark={org ? "Org" : "Default"} editable
      onChange={patch => change({ pr: Object.fromEntries(Object.entries({ ...value.pr, ...patch }).filter(([, v]) => v !== undefined)) })} />
  </>;
}

/// The Org tab: the workspace's defaults, saved to Carbon Cloud. Read-only for members.
export function GitOrg({ w, hosted = false }: { w: Workspace; hosted?: boolean }) {
  const tr = useTranslate();
  const saved = orgDefaults(w) ?? PR_DEFAULTS;
  const [value, setValue] = useState(saved);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(value) !== JSON.stringify(saved);
  const editable = !!w.admin || w.owner;
  return <form className="settings-stack text-ui" onSubmit={async event => {
    event.preventDefault();
    setBusy(true);
    try {
      if (hosted) await saveSetting(w.id, "gitDefaults", { settings: value });
      else await request("gitDefaults", { workspace: w.id, settings: value });
      await loadOverview();
      prFeedbackChanged();
      setStatus(translate("Saved for everyone in {{0}}.", w.name));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Couldn’t save the defaults. Try again.");
    } finally { setBusy(false); }
  }}>
    <PullRequests own={value} base={value} mark={null} editable={editable}
      onChange={patch => { setStatus(""); setValue(prev => ({ ...prev, ...patch })); }} />
    <div className="flex items-center justify-end gap-2">
      <p className="mr-auto text-muted-foreground" role="status">{editable ? status : tr("Only workspace admins can change these defaults.")}</p>
      {dirty && <Button size="sm" variant="ghost" type="button" onClick={() => { setValue(saved); setStatus(""); }}>{tr("Cancel")}</Button>}
      {editable && <Button size="sm" type="submit" disabled={!dirty || busy}>{tr("Save changes")}</Button>}
    </div>
  </form>;
}

/// You and Org, above the Git page when a workspace is selected.
export function ScopeTabs({ scope, onScope }: { scope: "you" | "org"; onScope: (scope: "you" | "org") => void }) {
  const tr = useTranslate();
  return <div role="tablist" aria-label={tr("Settings scope")} className="flex gap-1">
    {(["you", "org"] as const).map(id => <Button key={id} type="button" role="tab" size="sm" variant="ghost"
      aria-selected={scope === id} className="aria-selected:bg-accent aria-selected:text-foreground text-muted-foreground"
      onClick={() => onScope(id)}>{id === "you" ? tr("You") : tr("Org")}</Button>)}
  </div>;
}
