import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronDown, Ellipsis, Pencil, Plus, Trash2 } from "lucide-react";
import CarbonIcon from "@/components/CarbonIcon";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { ratesFor } from "@/lib/apiCost";
import { EFFORT_LABELS } from "@/lib/model";
import type { Model } from "@/types/events";
import { CancelOrConfirm } from "./InRowConfirm";
import ModelConnectionDrawer, { ProviderIcon } from "./ModelConnectionDrawer";
import type { Action, Connection, Draft, ModelState } from "./modelConnections";
import SettingRow from "./SettingRow";

type Props = {
  state: ModelState;
  change: (action: Action) => Promise<void>;
  check: (draft: Draft, id?: string) => Promise<string[]>;
  catalog: string[];
  details?: Model[];
};
type Scope = "personal" | "organization";
type Edit = { scope: Scope; initial?: Connection };
type Policy = Extract<Action, { op: "policy" }>["patch"];

const fallbackOptions = [
  { value: "next", label: "Try next connection" },
  { value: "stop", label: "Stop" },
] as const;

function Section({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return <section className="settings-section" data-setting={title}>
    <header>
      <h2>{title}</h2>
      <p className="text-muted-foreground">{note}</p>
    </header>
    <div className="settings-card settings-rows">{children}</div>
  </section>;
}

function ConnectionRow({ connection, editable, personal, first, last, edit, run }: {
  connection: Connection;
  editable: boolean;
  personal: boolean;
  first: boolean;
  last: boolean;
  edit: () => void;
  run: (action: Action) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const { id, name, provider, models, enabled } = connection;
  return <div>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
        className="flex min-w-32 flex-1 cursor-pointer items-center gap-3 text-left">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted"><ProviderIcon provider={provider} /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium" title={name}>{name}</span>
          <span className="text-muted-foreground">{enabled && (!personal || editable) ? "" : "Off · "}{models.length} {models.length === 1 ? "model" : "models"}</span>
        </span>
        <ChevronDown className={`size-3.5 text-muted-foreground ${expanded ? "rotate-180" : ""}`} />
      </button>
      {(editable || personal) && (confirm
        ? <CancelOrConfirm verb="Remove" autoFocus onCancel={() => setConfirm(false)} onConfirm={() => run({ op: "remove", id })}>
            <span className="text-muted-foreground">Remove connection?</span>
          </CancelOrConfirm>
        : !editable
          ? <Button variant="ghost" size="icon-sm" aria-label={`Remove ${name}`} onClick={() => setConfirm(true)}><Trash2 /></Button>
          : <>
          <Switch aria-label={`Use ${name}`} checked={enabled} onCheckedChange={() => run({ op: "toggle", id })} />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={`Manage ${name}`}><Ellipsis /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={edit}><Pencil />Edit connection</DropdownMenuItem>
              <DropdownMenuItem disabled={first} onSelect={() => run({ op: "move", id, direction: -1 })}><ArrowUp />Move up</DropdownMenuItem>
              <DropdownMenuItem disabled={last} onSelect={() => run({ op: "move", id, direction: 1 })}><ArrowDown />Move down</DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={() => setConfirm(true)}><Trash2 />Remove connection</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>)}
    </div>
    {expanded && <ul className="mt-2 max-h-44 overflow-y-auto pl-11 text-muted-foreground">
      {models.map(model => <li key={model} className="py-1">{model}</li>)}
    </ul>}
  </div>;
}

function ModelTable({ state, catalog, details, patch }: Pick<Props, "state" | "catalog" | "details"> & {
  patch: (policy: Policy) => void;
}) {
  const [query, setQuery] = useState("");
  const connections = [...(state.allowPersonal ? state.personal : []), ...state.organization];
  const models = [...new Set([...catalog, ...connections.flatMap(c => c.models), ...state.disabled])];
  const info = new Map(details?.flatMap(model => [model.id, model.arg].map(id => [id, model] as const)));
  const disabled = new Set(state.disabled);
  const servedBy = new Map<string, string[]>();
  for (const connection of connections) {
    if (!connection.enabled) continue;
    for (const id of connection.models) {
      const row = servedBy.get(id);
      if (row) row.push(connection.name);
      else servedBy.set(id, [connection.name]);
    }
  }
  const term = query.trim().toLowerCase();
  const matches = term ? models.filter(id => [id, info.get(id)?.label, ...(servedBy.get(id) ?? [])]
    .some(field => field?.toLowerCase().includes(term))) : models;
  const count = matches.filter(id => !disabled.has(id)).length;

  function setMatches(enabled: boolean) {
    const next = new Set(disabled);
    for (const id of matches) {
      if (enabled) next.delete(id);
      else next.add(id);
    }
    patch({ disabled: [...next] });
  }
  if (!models.length) return <p className="text-muted-foreground">Connect a provider to list its models.</p>;
  return <>
    <div><Input type="search" aria-label="Search models" placeholder="Search models or connections"
      value={query} onChange={event => setQuery(event.target.value)} /></div>
    {!matches.length ? <p className="text-muted-foreground">No matching models</p> :
    <div className="max-h-96 overflow-auto">
      <table className="w-full text-left text-ui tabular-nums">
        <thead>
          <tr className="whitespace-nowrap text-muted-foreground [&>th]:pr-4 [&>th]:pb-3 [&>th]:font-normal">
            <th><input type="checkbox" aria-label={term ? "Enable matching models" : "Enable all models"} disabled={!state.admin}
              checked={count === matches.length} ref={el => { if (el) el.indeterminate = count > 0 && count < matches.length; }}
              onChange={e => setMatches(e.target.checked)} /></th>
            <th>Model</th><th>Served by</th><th>Input $</th><th>Output $</th><th>Reasoning</th>
          </tr>
        </thead>
        <tbody>
          {matches.map(id => {
            const model = info.get(id);
            const rates = ratesFor(id);
            const label = model?.label ?? id;
            return <tr key={id} className="border-t border-hairline [&>td]:py-2.5 [&>td]:pr-4">
              <td><input type="checkbox" aria-label={`Enable ${label}`} disabled={!state.admin} checked={!disabled.has(id)}
                onChange={e => patch({ disabled: e.target.checked ? state.disabled.filter(other => other !== id) : [...state.disabled, id] })} /></td>
              <td className="min-w-32">{label}</td>
              <td className="min-w-24 text-muted-foreground">{disabled.has(id) ? "Off" : servedBy.get(id)?.join(", ") || "—"}</td>
              <td>{rates?.[0] ?? "—"}</td><td>{rates?.[1] ?? "—"}</td>
              <td className="min-w-28 text-muted-foreground">{model?.efforts.map(level => EFFORT_LABELS[level]).join(", ") || "—"}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>}
  </>;
}

export default function OrganizationModels({ state, change, check, catalog, details }: Props) {
  const [editing, setEditing] = useState<Edit>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { admin, allowOverride, allowPersonal } = state;
  async function run(action: Action) {
    setError("");
    setBusy(true);
    try { await change(action); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn’t update model settings. Try again."); }
    finally { setBusy(false); }
  }
  const patch = (patch: Policy) => void run({ op: "policy", patch });
  function list(scope: Scope) {
    const rows = state[scope];
    const editable = scope === "personal" ? allowPersonal : admin;
    return <>
      <div className="flex min-h-14 items-center justify-between gap-2">
        {rows.length ? rows.length === 1 ? "1 connection" : `${rows.length} connections` : "No connections"}
        <Button size="icon-sm" variant="ghost" aria-label={`Add ${scope} connection`}
          disabled={!editable} onClick={() => setEditing({ scope })}><Plus /></Button>
      </div>
      {rows.map((connection, index) => <ConnectionRow key={connection.id} connection={connection}
        first={index === 0} last={index === rows.length - 1} run={run} editable={editable} personal={scope === "personal"}
        edit={() => setEditing({ scope, initial: connection })} />)}
    </>;
  }
  return <fieldset disabled={busy} className="settings-stack min-w-0 text-ui wrap-anywhere">
    {error && <p role="alert" className="sticky top-1 z-10 rounded-lg bg-background px-4 py-2 text-destructive">{error}</p>}
    <Section title="Personal connections" note={allowPersonal
      ? "Your threads use your coding plans and API keys first."
      : "Your organization has turned off personal connections."}>
      {list("personal")}
      <SettingRow label="Spread usage across my subscriptions" id="spread-usage"
        description="Spread threads across your connections for the same model. Each thread starts with the same connection for each request.">
        <Switch id="spread-usage" disabled={!allowPersonal} checked={allowPersonal && state.spread}
          onCheckedChange={spread => patch({ spread })} />
      </SettingRow>
    </Section>
    <Section title="Organization connections" note={allowPersonal
      ? "Threads try these in order after the member’s own connections."
      : "Every member’s threads use these connections in order."}>
      {list("organization")}
      <div className="flex items-center gap-3 opacity-50" aria-disabled="true">
        <span className="grid size-8 place-items-center rounded-lg bg-muted"><CarbonIcon /></span>
        <div><p className="font-medium">Carbon credits</p>
          <p className="text-muted-foreground">Model billing is unavailable in this beta.</p>
        </div>
      </div>
    </Section>
    <Section title="Members" note={admin ? "Choose what members can do with their connections." : "Only workspace admins can change organization settings."}>
      <SettingRow label="Members can connect their own subscriptions and keys" id="members-personal"
        description={allowPersonal ? "Members’ own connections take priority in their threads." : "Threads use only organization connections."}>
        <Switch id="members-personal" disabled={!admin} checked={allowPersonal} onCheckedChange={allowPersonal => patch({ allowPersonal })} />
      </SettingRow>
      <SettingRow label="Members can choose what happens when a subscription or key runs out" id="members-override"
        description={allowOverride ? "Members can override the organization’s choice for their threads." : "The organization’s choice applies to every thread."}>
        <Switch id="members-override" disabled={!admin} checked={allowOverride} onCheckedChange={allowOverride => patch({ allowOverride })} />
      </SettingRow>
    </Section>
    <Section title="When a subscription or key runs out" note="Choose how to handle model requests when a connection reaches its usage limit.">
      <SettingRow label="Organization" id="organization-fallback" asGroup
        description={state.fallback === "next" ? "Try the next connection serving the same model. Stop if none are available." : "Stop until the connection has usage available again."}>
        <SelectField size="sm" label="Organization fallback" value={state.fallback} disabled={!admin}
          options={fallbackOptions} onChange={fallback => patch({ fallback })} />
      </SettingRow>
      {allowOverride && <SettingRow label="My threads" id="personal-fallback" asGroup description="This applies only to threads you own.">
        <SelectField size="sm" label="My fallback" value={state.override ?? "inherit"}
          options={[{ value: "inherit", label: "Use organization setting" }, ...fallbackOptions] as const}
          onChange={value => patch({ override: value === "inherit" ? null : value })} />
      </SettingRow>}
    </Section>
    <Section title="When included usage runs out" note="Your workspace plan covers machine time.">
      <SettingRow label="Organization" id="included-fallback" asGroup description="Threads stop when the allowance runs out. Carbon credits are unavailable.">
        <SelectField size="sm" label="Included usage fallback" disabled value="stop" onChange={() => {}}
          options={[{ value: "stop", label: "Stop" }, { value: "credits", label: "Use Carbon credits", disabled: true }]} />
      </SettingRow>
    </Section>
    <Section title="Models" note="Turning a model off disables it for every member. Served by lists your available connections. Prices are standard USD per million tokens.">
      <ModelTable state={state} catalog={catalog} details={details} patch={patch} />
    </Section>
    {editing && <ModelConnectionDrawer initial={editing.initial} close={() => setEditing(undefined)} catalog={catalog}
      check={draft => check(draft, editing.initial?.id)}
      save={draft => change({ op: "save", scope: editing.scope, id: editing.initial?.id, draft })} />}
  </fieldset>;
}
