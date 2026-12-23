import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowUpRight, ChevronDown, ChevronLeft, Database, Plus, Search, X } from "lucide-react";
import {
  siAnthropic, siCloudflare, siGoogle, siKimi, siMeta, siNeon, siNvidia,
  siOllama, siOpencode, siOpenrouter, siVercel, type SimpleIcon,
} from "simple-icons";
import AgentIcon from "@/components/AgentIcon";
import { Button, ButtonBase } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { drawer } from "./ConnectionCard";
import type { Connection, Draft } from "./modelConnections";

type Provider = {
  id: string;
  name: string;
  base: string;
  help?: string;
  icon?: SimpleIcon;
  placeholder?: string;
};

const plans: Provider[] = [
  { id: "opencode", name: "OpenCode Go", base: "opencode.ai/zen/go/v1", help: "opencode.ai/go", icon: siOpencode },
  { id: "glm", name: "GLM Coding Plan", base: "api.z.ai/api/coding/paas/v4", help: "z.ai/manage-apikey/apikey-list" },
  { id: "ollama", name: "Ollama Cloud", base: "ollama.com/v1", help: "ollama.com/settings/keys", icon: siOllama },
  { id: "kimi", name: "Kimi Code", base: "api.kimi.ai/coding/v1", help: "www.kimi.com/code/console", icon: siKimi },
  { id: "morph", name: "Morph Ultra", base: "api.morphllm.com/v1", help: "www.morphllm.com/dashboard" },
];
const keys: Provider[] = [
  { id: "anthropic", name: "Anthropic", base: "api.anthropic.com/v1", help: "platform.claude.com/settings/keys", icon: siAnthropic },
  { id: "openai", name: "OpenAI", base: "api.openai.com/v1", help: "platform.openai.com/api-keys" },
  { id: "openrouter", name: "OpenRouter", base: "openrouter.ai/api/v1", help: "openrouter.ai/settings/keys", icon: siOpenrouter },
  { id: "google", name: "Google", base: "generativelanguage.googleapis.com/v1beta/openai", help: "aistudio.google.com/apikey", icon: siGoogle },
  { id: "xai", name: "xAI", base: "api.x.ai/v1", help: "console.x.ai" },
  { id: "baseten", name: "Baseten", base: "inference.baseten.co/v1", help: "app.baseten.co/settings/api_keys" },
  { id: "vercel", name: "Vercel AI Gateway", base: "ai-gateway.vercel.sh/v1", help: "vercel.com/ai-gateway", icon: siVercel },
  { id: "nvidia", name: "NVIDIA", base: "integrate.api.nvidia.com/v1", help: "build.nvidia.com", icon: siNvidia },
  { id: "fireworks", name: "Fireworks", base: "api.fireworks.ai/inference/v1", help: "fireworks.ai/account/api-keys" },
  { id: "bedrock", name: "Amazon Bedrock", base: "bedrock-mantle.us-east-1.api.aws/v1", help: "console.aws.amazon.com/bedrock/" },
  { id: "meta", name: "Meta Model API", base: "api.meta.ai/v1", help: "api.meta.ai", icon: siMeta },
  { id: "cloudflare", name: "Cloudflare AI Gateway", base: "", placeholder: "gateway.ai.cloudflare.com/v1/{account}/{gateway}/compat", help: "dash.cloudflare.com", icon: siCloudflare },
  { id: "neon", name: "Neon AI Gateway", base: "", placeholder: "{project}-api.ai.{region}.aws.neon.tech/ai-gateway/openai/v1", help: "console.neon.tech", icon: siNeon },
  { id: "ramp", name: "Ramp Router", base: "api.router.com/v1", help: "docs.router.com" },
  { id: "together", name: "Together AI", base: "api.together.ai/v1", help: "api.together.ai/settings/api-keys" },
  { id: "deepinfra", name: "DeepInfra", base: "api.deepinfra.com/v1/openai", help: "deepinfra.com/dash/api_keys" },
  { id: "custom", name: "Custom endpoint", base: "" },
];
const providers = [...plans, ...keys];

export function ProviderIcon({ provider }: { provider: string }) {
  const match = providers.find(p => p.id === provider);
  const icon = match?.icon;
  if (icon) return <svg className="size-4 shrink-0" fill="currentColor" aria-hidden viewBox="0 0 24 24"><path d={icon.path} /></svg>;
  if (provider === "openai" || provider === "xai") return <AgentIcon harness={provider === "openai" ? "codex" : "grok"} />;
  if (!match || provider === "custom") return <Database className="size-4" />;
  return <span aria-hidden className="text-sm font-bold tracking-tighter">{match.name.split(" ").map(w => w[0]).slice(0, 2).join("")}</span>;
}

const input = "text-ui md:text-ui";
const frame = drawer + " min-w-0 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0";

function ProviderList({ choose }: { choose: (provider: Provider) => void }) {
  const [query, setQuery] = useState("");
  const matches = (p: Provider) => [p.name, p.id, p.base, p.placeholder].join(" ").toLowerCase().includes(query.trim().toLowerCase());
  return <DialogContent className={frame}>
    <div className="space-y-5 px-5 pt-4 pb-2">
      <DialogTitle className="pr-6 text-sm">Add a connection</DialogTitle>
      <DialogDescription className="sr-only">Choose a coding plan or API key provider.</DialogDescription>
      <div className="relative">
        <Search className="pointer-events-none absolute top-2.5 left-2.5 size-3.5 text-muted-foreground" />
        <Input type="search" aria-label="Search providers" placeholder="Search providers" className={input + " pl-8"}
          value={query} onChange={event => setQuery(event.target.value)} />
      </div>
    </div>
    <div className="space-y-6 overflow-y-auto px-5 pt-2 pb-5">
      {[plans, keys].map(group => {
        const items = group.filter(matches);
        const title = group === plans ? "Coding plans" : "API keys";
        return items.length > 0 && <section key={title}>
          <h3 className="mb-2 font-medium">{title}</h3>
          <div className="grid gap-2 min-[540px]:grid-cols-2">
            {items.map(p => <ButtonBase key={p.id} type="button" aria-label={p.name}
              className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-xl border border-border bg-card p-3 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => choose(p)}>
              <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-hairline bg-background" aria-hidden>
                <ProviderIcon provider={p.id} />
              </span>
              <span className="min-w-0">
                <span className="block truncate">{p.name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {p.id === "neon" ? "neon.tech" : (p.base || p.placeholder)?.split("/")[0] || "Your own base URL"}
                </span>
              </span>
            </ButtonBase>)}
          </div>
        </section>;
      })}
      {!providers.some(matches) && <p role="status" className="text-muted-foreground">No matching providers.</p>}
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

function Endpoint({ provider, initial, back, close, check, save, catalog }: Props & { provider: Provider; back: () => void }) {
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
      setError("Enter a model ID without spaces.");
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
    const draft: Draft = { name: name.trim(), provider: provider.id, baseUrl: base, apiKey: apiKey.trim(), headers, models };
    try {
      if (action === "check") {
        const found = [...new Set(await check(draft))];
        setAvailable([...new Set([...found, ...models])]);
        if (!models.length) setModels(found);
        setExpanded(true);
        setChecked(true);
      } else {
        await save(draft);
        close();
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "Couldn’t reach this provider.");
    } finally { setBusy(undefined); }
  }
  function help() {
    if (provider.help) void openUrl("https://" + provider.help).catch(() => setError("Couldn’t open provider help."));
  }

  return <DialogContent className={frame} dismissible={!busy} showClose={!busy}>
    <div className="flex items-center gap-2 px-5 py-4 pr-11">
      {!initial && <Button variant="ghost" size="icon-sm" className="-ml-2" aria-label="Back to providers" disabled={!!busy} onClick={back}><ChevronLeft /></Button>}
      <ProviderIcon provider={provider.id} />
      <DialogTitle className="truncate text-sm">{initial ? "Edit" : "Connect"} {provider.name}</DialogTitle>
      <DialogDescription className="sr-only">Set up an endpoint and choose the models it serves.</DialogDescription>
    </div>
    <form className="flex min-h-0 min-w-0 flex-col" autoComplete="off" onSubmit={event => {
      event.preventDefault();
      if (manual !== undefined) addModel(manual);
      else void submit("save");
    }}>
      <fieldset disabled={!!busy} className="min-h-0 min-w-0 space-y-6 overflow-y-auto px-5 pt-3 pb-5">
        <section>
          <h3 className="mb-2 font-medium">Endpoint</h3>
          <div className="divide-y divide-hairline rounded-xl border border-border bg-card">
            <div className="grid grid-cols-1 gap-4 p-4">
              <label className="grid gap-1.5">Name
                <Input className={input} value={name} onChange={e => setName(e.target.value)} required />
              </label>
              <div className="grid gap-1.5">
                <label className="grid gap-1.5">Base URL
                  <Input type="url" required className={input} placeholder={"https://" + (provider.placeholder ?? "example.com/v1")}
                    value={baseUrl} onChange={e => {
                      setBaseUrl(e.target.value);
                      setKey("");
                      setHeaders(headers.map(h => ({ ...h, value: "" })));
                      resetCheck();
                    }} />
                </label>
                {base && <p className="text-xs wrap-anywhere text-muted-foreground">Requests go to {base}/{path}</p>}
              </div>
              <div className="grid gap-1.5">
                <label className="grid gap-1.5">API key
                  <Input type="password" autoComplete="new-password" className={input} value={apiKey} required={!keep}
                    placeholder={keep ? "Keep saved API key" : "API key"} onChange={e => { setKey(e.target.value); resetCheck(); }} />
                </label>
                {provider.help && <ButtonBase type="button" onClick={help} className="inline-flex w-fit cursor-pointer items-center gap-1 text-xs hover:underline">
                  Get a key from {provider.name} <ArrowUpRight className="size-3" />
                </ButtonBase>}
              </div>
              <div className="grid gap-2">Headers
                {headers.map((header, i) => <div key={i} className="flex items-center gap-2">
                  <Input className={input} aria-label={`Header ${i+1} name`} placeholder="Name" value={header.name} required
                    onChange={e => { setHeaders(headers.map((h, j) => i === j ? { ...h, name: e.target.value } : h)); resetCheck(); }} />
                  <Input className={input} aria-label={`Header ${i+1} value`} type="password" autoComplete="new-password"
                    placeholder={keep && initial.headerNames.includes(header.name) ? "Keep saved value" : "Value"} value={header.value}
                    onChange={e => { setHeaders(headers.map((h, j) => i === j ? { ...h, value: e.target.value } : h)); resetCheck(); }} />
                  <Button size="icon-sm" variant="ghost" type="button" aria-label={`Remove header ${i+1}`}
                    onClick={() => { setHeaders(headers.filter((_, j) => i !== j)); resetCheck(); }}><X /></Button>
                </div>)}
                <Button type="button" variant="secondary" size="sm" disabled={headers.length >= 16} onClick={() => { setHeaders([...headers, { name: "", value: "" }]); resetCheck(); }}>
                  <Plus />Add header
                </Button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 p-4">
              <Button type="button" size="sm" variant="outline" disabled={!canCheck} onClick={() => void submit("check")}>
                {busy === "check" ? "Checking…" : "Check key"}
              </Button>
              <p role="status" className="text-xs text-muted-foreground">{checked ? "Key checked." : "Checks the key and lists the models it serves."}</p>
            </div>
          </div>
        </section>
        <section>
          <h3 className="mb-2 font-medium">Models</h3>
          <div className="divide-y divide-hairline rounded-xl border border-border bg-card">
            <p className="p-3 font-medium">Serves {models.length}{available.length ? ` of ${available.length}` : ""} {available.length === 1 ? "model" : "models"}</p>
            {available.length > 0 ? <div className="p-3">
              <div className="flex items-center gap-2">
                <label className="flex min-w-0 cursor-pointer items-center gap-2">
                  <input type="checkbox" checked={all} ref={node => { if (node) node.indeterminate = !all && models.length > 0; }}
                    onChange={() => setModels(all ? [] : available)} />
                  <ProviderIcon provider={provider.id} />Every {provider.name} model
                </label>
                <Button type="button" size="icon-sm" variant="ghost" className="ml-auto" aria-expanded={expanded}
                  aria-label="Show models" onClick={() => setExpanded(!expanded)}><ChevronDown className={expanded ? "" : "-rotate-90"} /></Button>
              </div>
              {expanded && <div className="ml-5 max-h-80 overflow-y-auto">
                {available.map(model => <label key={model} className="flex cursor-pointer items-center gap-2 py-1.5 wrap-anywhere">
                  <input type="checkbox" checked={selected.has(model)}
                    onChange={e => setModels(e.target.checked ? [...models, model] : models.filter(id => id !== model))} />
                  {model}
                </label>)}
              </div>}
            </div> : <p className="p-3 text-muted-foreground">{checked ? "No models returned. Add a model ID manually." : "Check the key to list the models it serves."}</p>}
            <div className="flex flex-wrap items-center gap-2 p-2">
              {manual === undefined ? <Button type="button" variant="ghost" size="sm" onClick={() => setManual("")}><Plus />Add model</Button>
                : <div className="flex min-w-0 flex-1 items-center gap-1">
                  <Input className={input} autoFocus aria-label="Model ID" placeholder="Model ID" value={manual} onChange={e => setManual(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        addModel(manual);
                      }
                    }} />
                  <Button type="button" variant="secondary" size="sm" disabled={!manual.trim()} onClick={() => addModel(manual)}>Add</Button>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label="Cancel adding model" onClick={() => setManual(undefined)}><X /></Button>
                </div>}
              {catalog.length > 0 && <SelectField variant="ghost" size="sm" label="Use a Carbon model" placeholder="Use a Carbon model"
                options={[...new Set(catalog)].map(value => ({ value, label: value }))} value={null} onChange={addModel} />}
            </div>
          </div>
        </section>
      </fieldset>
      <div className="mt-auto flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-4">
        {error && <p role="alert" className="w-full text-destructive wrap-anywhere">{error}</p>}
        {provider.help && <ButtonBase type="button" onClick={help} className="mr-auto inline-flex cursor-pointer items-center gap-1 text-primary hover:underline">
          Connection help <ArrowUpRight className="size-3" />
        </ButtonBase>}
        <Button type="button" variant="ghost" size="sm" disabled={!!busy} onClick={close}>Cancel</Button>
        <Button type="submit" size="sm" disabled={!!busy || !canSave || manual !== undefined}>
          {busy === "save" ? "Saving…" : initial ? "Save changes" : "Connect"}
        </Button>
      </div>
    </form>
  </DialogContent>;
}
