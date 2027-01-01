import { useTranslate } from "@/lib/i18n";
import { useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowUpRight, ChevronDown, ChevronLeft, Database, Plus, Search, X } from "lucide-react";
import { siAnthropic, siOllama, siOpencode, siVercel, type SimpleIcon } from "simple-icons";
import AgentIcon from "@/components/AgentIcon";
import ProviderLogo, { hasLogo } from "@/components/ProviderLogo";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { LOCAL_MACHINE_LOWER } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { drawer } from "./ConnectionCard";
import type { Connection, Draft } from "./modelConnections";

export type Provider = {
  id: string;
  name: string;
  base: string;
  help?: string;
  /// Only for a brand whose mark is black alone, drawn on `currentColor`.
  icon?: SimpleIcon;
  placeholder?: string;
};

export const plans: Provider[] = [
  { id: "opencode", name: "OpenCode Go", base: "opencode.ai/zen/go/v1", help: "opencode.ai/go", icon: siOpencode },
  { id: "glm", name: "GLM Coding Plan", base: "api.z.ai/api/coding/paas/v4", help: "z.ai/manage-apikey/apikey-list" },
  { id: "ollama", name: "Ollama Cloud", base: "ollama.com/v1", help: "ollama.com/settings/keys", icon: siOllama },
  { id: "kimi", name: "Kimi Code", base: "api.kimi.ai/coding/v1", help: "www.kimi.com/code/console" },
  { id: "morph", name: "Morph Ultra", base: "api.morphllm.com/v1", help: "www.morphllm.com/dashboard" },
];
const keys: Provider[] = [
  { id: "anthropic", name: "Anthropic", base: "api.anthropic.com/v1", help: "platform.claude.com/settings/keys", icon: siAnthropic },
  { id: "openai", name: "OpenAI", base: "api.openai.com/v1", help: "platform.openai.com/api-keys" },
  { id: "openrouter", name: "OpenRouter", base: "openrouter.ai/api/v1", help: "openrouter.ai/settings/keys" },
  { id: "google", name: "Google", base: "generativelanguage.googleapis.com/v1beta/openai", help: "aistudio.google.com/apikey" },
  { id: "xai", name: "xAI", base: "api.x.ai/v1", help: "console.x.ai" },
  { id: "baseten", name: "Baseten", base: "inference.baseten.co/v1", help: "app.baseten.co/settings/api_keys" },
  { id: "vercel", name: "Vercel AI Gateway", base: "ai-gateway.vercel.sh/v1", help: "vercel.com/ai-gateway", icon: siVercel },
  { id: "nvidia", name: "NVIDIA", base: "integrate.api.nvidia.com/v1", help: "build.nvidia.com" },
  { id: "fireworks", name: "Fireworks", base: "api.fireworks.ai/inference/v1", help: "fireworks.ai/account/api-keys" },
  { id: "bedrock", name: "Amazon Bedrock", base: "bedrock-mantle.us-east-1.api.aws/v1", help: "console.aws.amazon.com/bedrock/" },
  { id: "meta", name: "Meta Model API", base: "api.meta.ai/v1", help: "api.meta.ai" },
  { id: "cloudflare", name: "Cloudflare AI Gateway", base: "", placeholder: "gateway.ai.cloudflare.com/v1/{account}/{gateway}/compat", help: "dash.cloudflare.com" },
  { id: "neon", name: "Neon AI Gateway", base: "", placeholder: "{project}-api.ai.{region}.aws.neon.tech/ai-gateway/openai/v1", help: "console.neon.tech" },
  { id: "ramp", name: "Ramp Router", base: "api.router.com/v1", help: "docs.router.com" },
  { id: "together", name: "Together AI", base: "api.together.ai/v1", help: "api.together.ai/settings/api-keys" },
  { id: "deepinfra", name: "DeepInfra", base: "api.deepinfra.com/v1/openai", help: "deepinfra.com/dash/api_keys" },
  { id: "custom", name: "Custom endpoint", base: "" },
];
const providers = [...plans, ...keys];
export const providerOf = (c: Connection) => providers.find(p => p.id === c.provider) ?? keys.at(-1)!;

export function ProviderIcon({ provider, className = "size-4" }: { provider: string; className?: string }) {
  if (hasLogo(provider)) return <ProviderLogo id={provider} className={className} />;
  const icon = providers.find(p => p.id === provider)?.icon;
  if (icon) return <svg className={cn("shrink-0", className)} fill="currentColor" aria-hidden viewBox="0 0 24 24"><path d={icon.path} /></svg>;
  if (provider === "openai" || provider === "xai") return <AgentIcon harness={provider === "openai" ? "codex" : "grok"} className={className} />;
  return <Database className={className} />;
}

/// Something the panel signs in to, or sets up, rather than taking a key for.
export type SignIn = { id: string; name: string; host: string; icon: ReactNode; connected?: boolean };

const input = "text-ui md:text-ui";
export const frame = drawer + " min-w-0 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0";

const NONE: SignIn[] = [];

export function ProviderList({ choose, signIns = NONE, chooseSignIn, offered = providers, note }: {
  choose: (provider: Provider) => void;
  signIns?: SignIn[];
  chooseSignIn?: (id: string) => void;
  /// The providers to offer a key form for, where not all of them can be.
  offered?: Provider[];
  note?: string;
}) {
  const tr = useTranslate();
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const matches = (...fields: (string | undefined)[]) => fields.join(" ").toLowerCase().includes(term);
  const cards = (items: Provider[]) => items.filter(p => offered.includes(p) && matches(p.name, p.id, p.base, p.placeholder)).map(p => ({
    id: p.id, name: p.name, connected: false, icon: <ProviderIcon provider={p.id} className="size-5" />, pick: () => choose(p),
    host: p.id === "neon" ? "neon.tech" : (p.base || p.placeholder)?.split("/")[0] || "Your own base URL",
  }));
  const groups = [
    { title: tr("Sign in"), items: signIns.filter(s => matches(s.name, s.id, s.host)).map(s => ({ ...s, pick: () => chooseSignIn?.(s.id) })) },
    { title: tr("Coding plans"), items: cards(plans) },
    { title: tr("API keys"), items: cards(keys) },
  ].filter(group => group.items.length > 0);
  return <DialogContent className={frame}>
    <div className="space-y-5 px-5 pt-4 pb-2">
      <DialogTitle className="pr-6 text-sm">{tr("Add a connection")}</DialogTitle>
      <DialogDescription className="sr-only">{tr("Choose an account, coding plan or API key provider.")}</DialogDescription>
      <div className="relative">
        <Search className="pointer-events-none absolute top-2.5 left-2.5 size-3.5 text-muted-foreground" />
        <Input type="search" aria-label={tr("Search providers")} placeholder={tr("Search providers")} className={input + " pl-8"}
          value={query} onChange={event => setQuery(event.target.value)} />
      </div>
    </div>
    <div className="space-y-6 overflow-y-auto px-5 pt-2 pb-5">
      {groups.map(({ title, items }) => <section key={title}>
        <h3 className="mb-2 font-medium">{title}</h3>
        <div className="grid gap-2 min-[540px]:grid-cols-2">
          {items.map(({ id, name, host, icon, connected, pick }) => <button key={id} type="button" aria-label={connected ? tr("{{0}}, connected", name) : name}
            className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-xl border border-border bg-card p-3 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            onClick={pick}>
            <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-hairline bg-background" aria-hidden>{icon}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{name}</span>
              <span className="block truncate text-xs text-muted-foreground">{host}</span>
            </span>
            {connected && <span className="text-xs text-muted-foreground">{tr("Connected")}</span>}
          </button>)}
        </div>
      </section>)}
      {!groups.length && <p role="status" className="text-muted-foreground">{tr("No matching providers.")}</p>}
      {note && <p className="text-muted-foreground">{note}</p>}
    </div>
  </DialogContent>;
}

type Props = {
  initial?: Connection;
  close: () => void;
  check: (draft: Draft) => Promise<string[]>;
  save: (draft: Draft) => Promise<void>;
  catalog: string[];
};

export default function ModelConnectionDrawer(props: Props) {
  const [provider, setProvider] = useState(() => providers.find(p => p.id === props.initial?.provider));
  return <Dialog open onOpenChange={open => { if (!open) props.close(); }}>
    {provider
      ? <Endpoint {...props} provider={provider} back={() => setProvider(undefined)} />
      : <ProviderList choose={setProvider} />}
  </Dialog>;
}

/// `saveHere` also keeps the key on this computer, and carries no `save` where that can't be done now.
/// `on` is its starting answer, which can arrive after the form opens.
export function Endpoint({ provider, initial, back, close, check, save, saveHere, catalog }: Props & {
  provider: Provider;
  back: () => void;
  saveHere?: { save?: (key: string) => Promise<void>; on: boolean; note: string };
}) {
  const tr = useTranslate();
  const [name, setName] = useState(initial?.name ?? provider.name);
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? (provider.base ? "https://" + provider.base : ""));
  const [apiKey, setKey] = useState("");
  const [headers, setHeaders] = useState(() => initial?.headerNames.map(name => ({ name, value: "" })) ?? []);
  const [available, setAvailable] = useState(initial?.models ?? []);
  const [models, setModels] = useState(initial?.models ?? []);
  const [expanded, setExpanded] = useState(true);
  const [manual, setManual] = useState<string>();
  const [busy, setBusy] = useState<"check" | "save">();
  const [error, setError] = useState("");
  const [checked, setChecked] = useState(false);
  const [picked, setHere] = useState<boolean>();
  // Cloud never hands a saved key back, so an edit can only save here a key typed again.
  const retype = !!initial && !apiKey.trim();
  const here = !!saveHere?.save && !retype && (picked ?? (!initial && saveHere.on));
  const base = baseUrl.trim().replace(/\/+$/, "");
  const keep = !!initial && base === initial.baseUrl;
  const path = provider.id === "openai" ? "responses" : provider.id === "anthropic" ? "messages" : "chat/completions";
  const canCheck = !!name.trim() && /^https:\/\/[^\s{}?#@]+$/.test(base) && (keep || !!apiKey.trim()) &&
    headers.every(h => h.name.trim() && (h.value.trim() || (keep && initial.headerNames.includes(h.name))));
  const canSave = canCheck && models.length > 0;
  const selected = new Set(models);
  const all = available.length > 0 && available.length === selected.size;

  function resetCheck() {
    setChecked(false);
    setError("");
  }
  function addModel(value: string) {
    const id = value.trim();
    if (!id) return;
    if (!/^[a-zA-Z0-9._:/@+-]{1,256}$/.test(id)) {
      setError(tr("Enter a model ID without spaces."));
      return;
    }
    setError("");
    if (!available.includes(id)) setAvailable([...available, id]);
    if (!models.includes(id)) setModels([...models, id]);
    setManual(undefined);
    setExpanded(true);
  }
  async function submit(action: "check" | "save") {
    if (busy || (action === "save" ? !canSave : !canCheck)) return;
    setBusy(action);
    setError("");
    let savedHere = false;
    const draft: Draft = { name: name.trim(), provider: provider.id, baseUrl: base, apiKey: apiKey.trim(), headers, models };
    try {
      if (action === "check") {
        const found = [...new Set(await check(draft))];
        setAvailable([...new Set([...found, ...models])]);
        if (!models.length) setModels(found);
        setExpanded(true);
        setChecked(true);
      } else {
        // Here first: this can be repeated safely, where a second save adds a second connection.
        if (here && saveHere?.save) {
          await saveHere.save(draft.apiKey);
          // pi now holds this key, which would turn the box off for a retry with a corrected one.
          setHere(true);
          savedHere = true;
        }
        await save(draft);
        close();
      }
    } catch (reason) {
      const why = reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "Couldn’t reach this provider.";
      setError(savedHere ? tr("Saved in pi, but not in Cloud. {{0}}", why) : why);
    } finally { setBusy(undefined); }
  }
  function help() {
    if (provider.help) void openUrl("https://" + provider.help).catch(() => setError(tr("Couldn’t open provider help.")));
  }

  return <DialogContent className={frame} dismissible={!busy} showClose={!busy}>
    <div className="flex items-center gap-2 px-5 py-4 pr-11">
      {!initial && <Button variant="ghost" size="icon-sm" className="-ml-2" aria-label={tr("Back to providers")} disabled={!!busy} onClick={back}><ChevronLeft /></Button>}
      <ProviderIcon provider={provider.id} />
      <DialogTitle className="truncate text-sm">{initial ? tr("Edit") : tr("Connect")} {provider.name}</DialogTitle>
      <DialogDescription className="sr-only">{tr("Set up an endpoint and choose the models it serves.")}</DialogDescription>
    </div>
    <form className="flex min-h-0 min-w-0 flex-col" autoComplete="off" onSubmit={event => {
      event.preventDefault();
      if (manual !== undefined) addModel(manual);
      else void submit("save");
    }}>
      <fieldset disabled={!!busy} className="min-h-0 min-w-0 space-y-6 overflow-y-auto px-5 pt-3 pb-5">
        <section>
          <h3 className="mb-2 font-medium">{tr("Endpoint")}</h3>
          <div className="divide-y divide-hairline rounded-xl border border-border bg-card">
            <div className="grid grid-cols-1 gap-4 p-4">
              <label className="grid gap-1.5">{tr("Name")}
                <Input className={input} value={name} onChange={e => setName(e.target.value)} required />
              </label>
              <div className="grid gap-1.5">
                <label className="grid gap-1.5">{tr("Base URL")}
                  <Input type="url" required className={input} placeholder={"https://" + (provider.placeholder ?? "example.com/v1")}
                    value={baseUrl} onChange={e => {
                      setBaseUrl(e.target.value);
                      setKey("");
                      setHeaders(headers.map(h => ({ ...h, value: "" })));
                      resetCheck();
                    }} />
                </label>
                {base && <p className="text-xs wrap-anywhere text-muted-foreground">{tr("Requests go to")} {base}/{path}</p>}
              </div>
              <div className="grid gap-1.5">
                <label className="grid gap-1.5">{tr("API key")}
                  <Input type="password" autoComplete="new-password" className={input} value={apiKey} required={!keep}
                    placeholder={keep ? tr("Keep saved API key") : tr("API key")} onChange={e => { setKey(e.target.value); resetCheck(); }} />
                </label>
                {provider.help && <button type="button" onClick={help} className="inline-flex w-fit cursor-pointer items-center gap-1 text-xs hover:underline">
                  {tr("Get a key from")} {provider.name} <ArrowUpRight className="size-3" />
                </button>}
              </div>
              {saveHere && <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-0.5" checked={here} disabled={!saveHere.save || retype}
                  onChange={e => setHere(e.target.checked)} />
                <span>{tr("Use on")} {LOCAL_MACHINE_LOWER} {tr("too")}
                  <span className="block text-xs text-muted-foreground">{saveHere.save && retype
                    ? tr("Paste the key again to use it here.") : saveHere.note}</span>
                </span>
              </label>}
              <div className="grid gap-2">{tr("Headers")}
                {headers.map((header, i) => <div key={i} className="flex items-center gap-2">
                  <Input className={input} aria-label={tr("Header {{0}} name", i+1)} placeholder={tr("Name")} value={header.name} required
                    onChange={e => { setHeaders(headers.map((h, j) => i === j ? { ...h, name: e.target.value } : h)); resetCheck(); }} />
                  <Input className={input} aria-label={tr("Header {{0}} value", i+1)} type="password" autoComplete="new-password"
                    placeholder={keep && initial.headerNames.includes(header.name) ? tr("Keep saved value") : tr("Value")} value={header.value}
                    onChange={e => { setHeaders(headers.map((h, j) => i === j ? { ...h, value: e.target.value } : h)); resetCheck(); }} />
                  <Button size="icon-sm" variant="ghost" type="button" aria-label={tr("Remove header {{0}}", i+1)}
                    onClick={() => { setHeaders(headers.filter((_, j) => i !== j)); resetCheck(); }}><X /></Button>
                </div>)}
                <Button type="button" variant="secondary" size="sm" disabled={headers.length >= 16} onClick={() => { setHeaders([...headers, { name: "", value: "" }]); resetCheck(); }}>
                  <Plus />{tr("Add header")}
                </Button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 p-4">
              <Button type="button" size="sm" variant="outline" disabled={!canCheck} onClick={() => void submit("check")}>
                {busy === "check" ? tr("Checking…") : tr("Check key")}
              </Button>
              <p role="status" className="text-xs text-muted-foreground">{checked ? tr("Key checked.") : tr("Checks the key and lists the models it serves.")}</p>
            </div>
          </div>
        </section>
        <section>
          <h3 className="mb-2 font-medium">{tr("Models")}</h3>
          <div className="divide-y divide-hairline rounded-xl border border-border bg-card">
            <p className="p-3 font-medium">{tr("Serves")} {models.length}{available.length ? tr(" of {{0}}", available.length) : ""} {available.length === 1 ? tr("model") : tr("models")}</p>
            {available.length > 0 ? <div className="p-3">
              <div className="flex items-center gap-2">
                <label className="flex min-w-0 cursor-pointer items-center gap-2">
                  <input type="checkbox" checked={all} ref={node => { if (node) node.indeterminate = !all && models.length > 0; }}
                    onChange={() => setModels(all ? [] : available)} />
                  <ProviderIcon provider={provider.id} />{tr("Every")} {provider.name} {tr("model")}
                </label>
                <Button type="button" size="icon-sm" variant="ghost" className="ml-auto" aria-expanded={expanded}
                  aria-label={tr("Show models")} onClick={() => setExpanded(!expanded)}><ChevronDown className={expanded ? "" : "-rotate-90"} /></Button>
              </div>
              {expanded && <div className="ml-5 max-h-80 overflow-y-auto">
                {available.map(model => <label key={model} className="flex cursor-pointer items-center gap-2 py-1.5 wrap-anywhere">
                  <input type="checkbox" checked={selected.has(model)}
                    onChange={e => setModels(e.target.checked ? [...models, model] : models.filter(id => id !== model))} />
                  {model}
                </label>)}
              </div>}
            </div> : <p className="p-3 text-muted-foreground">{checked ? tr("No models returned. Add a model ID manually.") : tr("Check the key to list the models it serves.")}</p>}
            <div className="flex flex-wrap items-center gap-2 p-2">
              {manual === undefined ? <Button type="button" variant="ghost" size="sm" onClick={() => setManual("")}><Plus />{tr("Add model")}</Button>
                : <div className="flex min-w-0 flex-1 items-center gap-1">
                  <Input className={input} autoFocus aria-label={tr("Model ID")} placeholder={tr("Model ID")} value={manual} onChange={e => setManual(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        addModel(manual);
                      }
                    }} />
                  <Button type="button" variant="secondary" size="sm" disabled={!manual.trim()} onClick={() => addModel(manual)}>{tr("Add")}</Button>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={tr("Cancel adding model")} onClick={() => setManual(undefined)}><X /></Button>
                </div>}
              {catalog.length > 0 && <SelectField variant="ghost" size="sm" label={tr("Use a Carbon model")} placeholder={tr("Use a Carbon model")}
                options={[...new Set(catalog)].map(value => ({ value, label: value }))} value={null} onChange={addModel} />}
            </div>
          </div>
        </section>
      </fieldset>
      <div className="mt-auto flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-4">
        {error && <p role="alert" className="w-full text-destructive wrap-anywhere">{error}</p>}
        {provider.help && <button type="button" onClick={help} className="mr-auto inline-flex cursor-pointer items-center gap-1 text-primary hover:underline">
          {tr("Connection help")} <ArrowUpRight className="size-3" />
        </button>}
        <Button type="button" variant="ghost" size="sm" disabled={!!busy} onClick={close}>{tr("Cancel")}</Button>
        <Button type="submit" size="sm" disabled={!!busy || !canSave || manual !== undefined}>
          {busy === "save" ? tr("Saving…") : initial ? tr("Save changes") : tr("Connect")}
        </Button>
      </div>
    </form>
  </DialogContent>;
}
