import { useTranslate } from "@/lib/i18n";
import { ArrowUpRight, Check, RefreshCw, X } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import CarbonIcon from "@/components/CarbonIcon";
import GitHubIcon from "@/components/GitHubIcon";
import { MissingCli } from "@/components/PrPanel";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import Spinner from "@/components/ui/spinner";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { relativeTime } from "@/lib/format";
import { invoke, LOCAL, qualify, type ServerId } from "@/lib/transport";
import { cn } from "@/lib/utils";
import { external } from "@/lib/workspaceCloud";
import type { GithubRepo, PrUnavailable } from "@/types/events";

function recentPicks(server: ServerId) {
  return readLocalStorage<Record<string, string>>(`ade.pickedRepos.${server}`, {});
}

export function recordRepoPicks(server: ServerId, slugs: string[]) {
  const now = new Date().toISOString();
  const picks = { ...recentPicks(server) };
  for (const slug of slugs) picks[slug] = now;
  const recent = Object.entries(picks).sort((a, b) => b[1].localeCompare(a[1])).slice(0, 5);
  writeLocalStorage(`ade.pickedRepos.${server}`, Object.fromEntries(recent));
}

type Props = {
  server: ServerId;
  initialQuery: string;
  repos: GithubRepo[] | null;
  loading: boolean;
  unavailable: PrUnavailable | null;
  attached?: ReadonlySet<string>;
  selected: GithubRepo[];
  onRefresh: () => void;
  onBack: () => void;
  onContinue: (repos: GithubRepo[]) => void;
};

const row = "flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-ui outline-none hover:bg-accent focus-visible:bg-accent disabled:cursor-default disabled:opacity-50";
const heading = "px-2.5 py-1.5 text-xs font-medium text-muted-foreground";

export default function ProjectRepoPicker({
  server, initialQuery, repos, loading, unavailable, attached, selected, onRefresh, onBack, onContinue,
}: Props) {
  const tr = useTranslate();
  const id = useId();
  const [query, setQuery] = useState(initialQuery);
  const [picked, setPicked] = useState(() => selected.map(r => r.slug));
  const [active, setActive] = useState("");
  const [error, setError] = useState("");
  const [login, setLogin] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const recent = useMemo(() => recentPicks(server), [server]);
  const term = query.trim().toLowerCase();
  const bySlug = useMemo(() => new Map((repos ?? []).map(repo => [repo.slug, repo])), [repos]);
  const { rows, available } = useMemo(() => {
    const matches = (unavailable ? [] : repos ?? []).filter(repo =>
      !term || repo.slug.toLowerCase().includes(term) || repo.description?.toLowerCase().includes(term));
    const rows = term ? matches : matches.sort((a, b) => (recent[b.slug] ?? "").localeCompare(recent[a.slug] ?? ""));
    const available = rows.filter(repo => !repo.path || !attached?.has(repo.path));
    return { rows, available };
  }, [repos, unavailable, recent, term, attached]);
  const current = available.find(repo => repo.slug === active) ?? available[0];
  const choices = picked.flatMap(slug => {
    const repo = bySlug.get(slug);
    return repo && !(repo.path && attached?.has(repo.path)) ? [repo] : [];
  });
  const hidden = choices.filter(repo => !rows.includes(repo));
  const ready = !!choices.length && !unavailable && !loading && !login;
  const toggle = (slug: string) => {
    setPicked(prev => prev.includes(slug) ? prev.filter(s => s !== slug) : [...prev, slug]);
    search.current?.focus();
  };
  const connect = async () => {
    setError("");
    try {
      await invoke("run_gh_login", { server: server === LOCAL ? null : server }, LOCAL);
      setPicked([]);
      setLogin(true);
    } catch (e) { setError(String(e)); }
  };
  const refresh = () => {
    setLogin(false);
    setError("");
    onRefresh();
  };

  return <>
    <input autoFocus ref={search} role="combobox" aria-label={tr("Search repositories")} placeholder={tr("Search repositories")}
      aria-expanded aria-autocomplete="list" aria-controls={id} aria-activedescendant={current && id + current.slug}
      className="h-11 w-full shrink-0 border-b border-hairline px-4 text-ui outline-none placeholder:text-muted-foreground"
      value={query} onChange={event => { setQuery(event.target.value); setActive(""); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === "Enter") {
          event.preventDefault();
          if (ready) onContinue(choices);
          else if (current) toggle(current.slug);
        } else if (current && event.key === " " && (!query || event.ctrlKey)) {
          event.preventDefault();
          toggle(current.slug);
        } else if (current && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
          event.preventDefault();
          const delta = event.key === "ArrowDown" ? 1 : -1;
          const next = available[(available.indexOf(current) + delta + available.length) % available.length];
          setActive(next.slug);
          document.getElementById(id + next.slug)?.scrollIntoView({ block: "nearest" });
        }
      }}
    />
    <div className="scrollbar-overlay max-h-[400px] min-h-0 overflow-y-auto p-1.5">
      {unavailable?.kind === "no_cli" || unavailable?.kind === "not_authenticated" ?
        <MissingCli kind={unavailable.kind} cwd={qualify("/", server)} loading={loading} refresh={refresh}
          lead={unavailable.kind === "no_cli" ? "Install GitHub CLI on this machine to list repositories." : "Sign in to GitHub CLI on this machine to list repositories."} />
        : unavailable ? <p role="alert" className="p-2.5 text-destructive">{unavailable.kind === "other" ? unavailable.detail : tr("Couldn’t load repositories.")}</p>
        : !rows.length && <p role="status" className="p-2.5 text-muted-foreground">{loading ? tr("Loading repositories…") : term ? tr("No repositories match.") : tr("No repositories found.")}</p>}
      <div id={id} role="listbox" aria-label={tr("Repositories")} aria-multiselectable aria-busy={loading}>
        {rows.map((repo, index) => {
          const pickedAt = recent[repo.slug];
          const age = pickedAt && relativeTime(pickedAt);
          const already = !!repo.path && !!attached?.has(repo.path);
          const checked = picked.includes(repo.slug) && !already;
          const section = !term && (index === 0 || (!pickedAt && recent[rows[index - 1].slug]));
          return <div key={repo.slug} role="presentation">
            {section && <h3 className={heading}>{pickedAt ? tr("Recent") : tr("Repositories")}</h3>}
            <button type="button" role="option" aria-selected={checked} aria-label={repo.slug}
              id={id + repo.slug} tabIndex={-1} disabled={already}
              className={cn(row, repo === current && "bg-foreground/[0.075]")}
              onMouseMove={() => !already && setActive(repo.slug)}
              onClick={() => toggle(repo.slug)}>
              <GitHubIcon className="text-muted-foreground" />
              <span className="flex-1 truncate">{repo.slug}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {age && tr("picked {{0}}{{1}}", age, /^\d+[mhd]$/.test(age) ? " ago" : "")}
                {age && repo.path && " · "}
                {already ? tr("Attached") : repo.path && tr("Cloned")}
              </span>
              <span className={cn("flex size-4 shrink-0 items-center justify-center rounded-sm border border-input bg-background",
                checked && "bg-primary text-primary-foreground")}>{checked && <Check className="size-3" />}</span>
            </button>
          </div>;
        })}
      </div>
      <h3 className={heading}>GitHub</h3>
      <button type="button" className={row} onClick={async () => {
        try { await external("https://github.com/settings/applications"); }
        catch (e) { setError(String(e)); }
      }}>
        <GitHubIcon className="text-muted-foreground" />{tr("Manage repository access")}
        <ArrowUpRight className="ml-auto size-4 text-muted-foreground" />
      </button>
      {unavailable?.kind !== "no_cli" && <button type="button" className={row} onClick={connect}>
        <GitHubIcon className="text-muted-foreground" />
        {unavailable?.kind === "not_authenticated" ? tr("Sign in to GitHub") : tr("Sign in to another GitHub account")}
        <ArrowUpRight className="ml-auto size-4 text-muted-foreground" />
      </button>}
      {login && <p role="status" className="px-2.5 text-xs text-muted-foreground">{tr("Finish signing in through Terminal, then refresh repositories.")}</p>}
      {error && <p role="alert" className="px-2.5 text-xs text-destructive">{error}</p>}
      <button type="button" disabled={loading} className={row} onClick={refresh}>
        <RefreshCw className="size-4 text-muted-foreground" />{tr("Refresh repositories")}
        {loading && <Spinner className="ml-auto" />}
      </button>
    </div>
    {!!hidden.length && !unavailable && <div className="flex shrink-0 gap-1 overflow-x-auto border-t border-hairline px-4 py-2">
      {hidden.map(repo => <Button key={repo.slug} type="button" size="sm" variant="secondary" aria-label={(tr("Remove") + " ") + repo.slug}
        onClick={() => toggle(repo.slug)}><span className="max-w-40 truncate">{repo.slug}</span><X /></Button>)}
    </div>}
    <div className="flex shrink-0 items-center gap-2 border-t border-hairline px-4 py-1.5 text-xs text-muted-foreground">
      <CarbonIcon className="mr-auto opacity-60" />
      <span role="status" className="truncate">
        {choices.length ? tr("{{0}} selected", choices.length) : tr("Select a repository")}
      </span>
      <Button type="button" size="sm" variant="ghost" onClick={onBack}>{tr("Back")} <Kbd>Esc</Kbd></Button>
      <Button type="button" size="sm" className="text-button-primary-foreground" disabled={!ready} onClick={() => onContinue(choices)}>
        {tr("Continue")} <Kbd className="bg-current/10 text-inherit">↵</Kbd>
      </Button>
    </div>
  </>;
}
