import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Plus, RotateCcw, X } from "lucide-react";
import { Button, ButtonBase } from "@/components/ui/button";
import { Tabs, TabsList, TabsTab } from "@/components/ui/tabs";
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
import { readWorkflow } from "@/components/cloud/PrivateWorkflow";
import SettingRow from "./SettingRow";

const AUTHORS: { value: Author; label: string; description: string }[] = [
  { value: "coauthor", label: "You, Carbon co-author", description: "Your Git identity authors, Carbon credited as co-author" },
  { value: "me", label: "You", description: "Your Git identity authors, no co-author" },
  { value: "carbon-coauthor", label: "Carbon, you co-author", description: "Carbon authors, you credited as co-author" },
  { value: "carbon", label: "Carbon", description: "Carbon authors, no co-author" },
];

type Choice = { value: string; label: string };
const PULL: Choice[] = [{ value: "ready", label: "Ready for review" }, { value: "draft", label: "Draft" }];
const SHOWN: Choice[] = [{ value: "on", label: "Shown" }, { value: "off", label: "Hidden" }];
const REACT: Choice[] = [{ value: "on", label: "React" }, { value: "off", label: "Ignore" }];

/// How one pull request row reads and writes its value as a select option.
type Row = { key: Exclude<keyof PrDefaults, "conflictMaxDays" | "botList">; choices: Choice[] };
const flag = (value: boolean) => value ? "on" : "off";
const asText = (row: Row, pr: PrDefaults) => row.key === "pull" ? pr.pull : flag(pr[row.key]);
const fromText = (row: Row, text: string): Partial<PrDefaults> =>
  row.key === "pull" ? { pull: text as PrDefaults["pull"] } : { [row.key]: text === "on" };

const PR_ROWS: (Row & { id: string; label: string; description: string })[] = [
  { key: "pull", choices: PULL, id: "pull-request-mode", label: "Open pull requests as",
    description: "Drafts stay unpublished until you ask for a ready pull request" },
  { key: "openLink", choices: SHOWN, id: "open-link", label: "Open in Carbon link",
    description: "Adds an Open in Carbon link to pull requests the agent opens" },
  { key: "human", choices: REACT, id: "human-feedback", label: "Human feedback", description: "Reviews and comments from people" },
  { key: "ci", choices: REACT, id: "ci-results", label: "CI results",
    description: "When checks fail, pass or never report on a pull request the agent watches" },
  { key: "conflict", choices: REACT, id: "conflict-response", label: "Conflict response",
    description: "When an open pull request becomes conflicted" },
];
const BOT_ROW = { key: "bots", choices: REACT, id: "bot-feedback", label: "Review bot feedback",
  description: "Reviews and comments from listed bots" } as const;

/// A select on the You tab: a value of its own, or the workspace's with a quiet mark saying so.
function PrSelect({ row, own, base, mark, onChange }: {
  row: Row & { id: string; label: string };
  own: Partial<PrDefaults>;
  base: PrDefaults;
  /// `Org` under a workspace, `Default` without one, or `null` on the Org tab itself.
  mark: string | null;
  onChange: (patch: Partial<PrDefaults>) => void;
}) {
  const inherits = mark !== null && own[row.key] === undefined;
  const value = inherits ? "inherit" : asText(row, { ...base, ...own });
  const shown = row.choices.find(c => c.value === asText(row, { ...base, ...own }))?.label;
  const options = mark === null ? row.choices : [
    { value: "inherit", label: `${mark} default`, description: row.choices.find(c => c.value === asText(row, base))?.label },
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
      <Button type="button" variant="ghost" size="icon-sm" aria-label={mark ? `Use ${mark} default` : "Reset to 3 days"}
        onClick={() => onChange(mark ? undefined : PR_DEFAULTS.conflictMaxDays)}>
        <RotateCcw className="size-3.5" />
      </Button>}
  </div>;
}

/// The bots whose feedback can wake a thread, with when this Mac's watches last saw each.
function BotList({ bots, editable, onChange }: { bots: string[]; editable: boolean; onChange: (bots: string[]) => void }) {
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
      <span>Bot</span><span>Seen</span>
      {editable && <Button type="button" variant="ghost" size="icon-sm" aria-label="Add bot" onClick={() => setAdding("")}>
        <Plus className="size-3.5" />
      </Button>}
    </div>
    {bots.map(bot => <div key={bot} className="grid grid-cols-[1fr_8rem_2rem] items-center px-3 py-2">
      <span className="truncate">{bot}</span>
      <span className="text-muted-foreground">{seen[bot] ? relativeTime(seen[bot]) : "Not yet"}</span>
      {editable && <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${bot}`}
        onClick={() => onChange(bots.filter(b => b !== bot))}><X className="size-3.5" /></Button>}
    </div>)}
    {adding !== null && <div className="grid gap-1 px-3 py-2">
      <div className="flex items-center gap-2">
        <Input autoFocus aria-label="Bot name" placeholder="coderabbitai" value={adding} aria-invalid={!!problem}
          onChange={e => setAdding(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter") { e.preventDefault(); add(); }
            if (e.key === "Escape") { e.preventDefault(); setAdding(null); }
          }} />
        <Button type="button" size="sm" disabled={!name || !!problem} onClick={add}>Add</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(null)}>Cancel</Button>
      </div>
      {problem && <p className="text-destructive">{problem}</p>}
      {!problem && unlisted.length > 0 && <p className="text-muted-foreground">
        Seen here: {unlisted.map((b, i) => <span key={b}>{i > 0 && ", "}
          <ButtonBase type="button" className="text-foreground underline-offset-2 hover:underline" onClick={() => setAdding(b)}>{b}</ButtonBase>
        </span>)}
      </p>}
    </div>}
    {!bots.length && adding === null && <p className="px-3 py-2 text-muted-foreground">No review bots</p>}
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
  const ownBots = mark !== null && own.botList !== undefined;
  return <>
    <Section title="Pull requests" description={mark === "Org" ? "Personal overrides for threads you start. Org default inherits the organization setting."
      : mark ? "For threads you start." : "Organization default for all members. Personal overrides win."}>
      <fieldset disabled={!editable} className="settings-card settings-rows">
        {PR_ROWS.map(row => <SettingRow key={row.id} id={row.id} asGroup label={row.label} description={row.description}>
          <PrSelect row={row} own={own} base={base} mark={mark} onChange={onChange} />
        </SettingRow>)}
        <SettingRow id="conflict-max-age" label="Merge-conflict max thread age" description="Conflict updates wake threads active within this many days">
          <MaxAge own={mark === null ? base.conflictMaxDays : own.conflictMaxDays} base={base.conflictMaxDays} mark={mark}
            onChange={conflictMaxDays => onChange({ conflictMaxDays })} />
        </SettingRow>
      </fieldset>
    </Section>
    <Section title="Review bots">
      <fieldset disabled={!editable} className="settings-card settings-rows">
        <SettingRow id={BOT_ROW.id} asGroup label={BOT_ROW.label} description={BOT_ROW.description}>
          <PrSelect row={BOT_ROW} own={own} base={base} mark={mark} onChange={onChange} />
        </SettingRow>
      </fieldset>
    </Section>
    <Section title="Bot list" description="Only these GitHub bots can leave feedback Carbon acts on"
      action={mark !== null && <SelectField label="Bot list source" size="sm" variant="ghost" disabled={!editable}
        value={ownBots ? "own" : "inherit"}
        options={[{ value: "inherit", label: `${mark} default` }, { value: "own", label: "Your list" }]}
        onChange={v => onChange({ botList: v === "own" ? [...base.botList] : undefined })} />}>
      <BotList bots={mark === null || ownBots ? (own.botList ?? base.botList) : base.botList}
        editable={editable && (mark === null || ownBots)} onChange={botList => onChange({ botList })} />
    </Section>
  </>;
}

type Editor = { value: AgentPreferences; change: (patch: Partial<AgentPreferences>) => void };

/// The You tab: Git identity and the reader's own pull request overrides.
export function GitYou({ value, change, org }: Editor & { org: PrDefaults | null }) {
  return <>
    <Section title="Git" description="Commit identity, signatures and branch names. Your Git configuration stays unchanged.">
      <div className="settings-card settings-rows">
        <SettingRow id="commit-author" asGroup label="Commit author" description="Who authors and co-authors the agent’s commits">
          <SelectField label="Commit author" size="sm" value={value.author} options={AUTHORS}
            onChange={author => change({ author })} />
        </SettingRow>
        <SettingRow id="commit-email" label="Commit email" description={validEmail(value.email)
          ? "Used instead of your Git configuration’s email. Leave empty to keep it."
          : "Enter an email address, like you@company.com."}>
          <Input id="commit-email" type="email" className="w-56" placeholder="you@company.com" maxLength={254}
            value={value.email} aria-invalid={!validEmail(value.email)} onChange={e => change({ email: e.target.value.trim() })} />
        </SettingRow>
        <SettingRow id="signed-commits" label="Signed commits" description="Sign with your existing Git key. The agent stops if signing fails.">
          <Switch id="signed-commits" checked={value.sign} onCheckedChange={sign => change({ sign })} />
        </SettingRow>
        <SettingRow id="branch-prefix" label="Branch prefix" description={validPrefix(value.prefix)
          ? "Prefix for branches the agent creates. Carbon’s worktree names stay unchanged."
          : "Use lowercase letters, numbers and interior hyphens."}>
          <div className="flex items-center gap-1">
            <Input id="branch-prefix" className="w-36" value={value.prefix} placeholder="No prefix" maxLength={48}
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
      // Hosted Cloud writes settings only through its worker's queue.
      if (hosted) await readWorkflow(w.id, "gitDefaults", { settings: value }, () => true);
      else await request("gitDefaults", { workspace: w.id, settings: value });
      await loadOverview();
      prFeedbackChanged();
      setStatus(`Saved for everyone in ${w.name}.`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Couldn’t save the defaults. Try again.");
    } finally { setBusy(false); }
  }}>
    <PullRequests own={value} base={value} mark={null} editable={editable}
      onChange={patch => { setStatus(""); setValue(prev => ({ ...prev, ...patch })); }} />
    <div className="flex items-center justify-end gap-2">
      <p className="mr-auto text-muted-foreground" role="status">{editable ? status : "Only workspace admins can change these defaults."}</p>
      {dirty && <Button size="sm" variant="ghost" type="button" onClick={() => { setValue(saved); setStatus(""); }}>Cancel</Button>}
      {editable && <Button size="sm" type="submit" disabled={!dirty || busy}>Save changes</Button>}
    </div>
  </form>;
}

/// You and Org, above the Git page when a workspace is selected.
export function ScopeTabs({ scope, onScope }: { scope: "you" | "org"; onScope: (scope: "you" | "org") => void }) {
  return <Tabs value={scope} onValueChange={onScope}><TabsList aria-label="Settings scope" className="flex gap-1">
    {(["you", "org"] as const).map(id => <TabsTab key={id} value={id}
      render={<Button size="sm" variant="ghost" className="aria-selected:bg-accent aria-selected:text-foreground text-muted-foreground" />}>
      {id === "you" ? "You" : "Org"}</TabsTab>)}
  </TabsList></Tabs>;
}
