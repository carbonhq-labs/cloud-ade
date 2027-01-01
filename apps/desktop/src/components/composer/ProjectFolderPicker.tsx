import { useTranslate } from "@/lib/i18n";
import { ArrowUpLeft, Check, Folder, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import CarbonIcon from "@/components/CarbonIcon";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import Spinner from "@/components/ui/spinner";
import { isAbsolutePath, isWindowsPath, pathBasename, relativePath, stripVerbatim } from "@/lib/paths";
import { LOCAL_MACHINE, shortcutCaps } from "@/lib/platform";
import { serverName } from "@/lib/servers";
import { invoke, LOCAL, type ServerId } from "@/lib/transport";
import { cn } from "@/lib/utils";

type Props = {
  server: ServerId;
  initialPath?: string;
  destination: boolean;
  onBack: () => void;
  onSelect: (paths: string[]) => void;
};

type Directory = { path: string; home: string; parent: string | null; folders: string[] };

function prefix(path: string) {
  const slash = isWindowsPath(path) ? "\\" : "/";
  return path.endsWith(slash) ? path : path + slash;
}

export default function ProjectFolderPicker(props: Props) {
  return <FolderBrowser key={props.server} {...props} />;
}

function FolderBrowser({ server, initialPath, destination, onBack, onSelect }: Props) {
  const tr = useTranslate();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const [request, open] = useState({ path: initialPath });
  const [directory, setDirectory] = useState<Directory>();
  const [error, setError] = useState("");
  const [query, setQuery] = useState(initialPath ?? "");
  const [active, setActive] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);

  useEffect(() => {
    let current = true;
    setError("");
    setDirectory(undefined);
    setQuery(request.path ?? "");
    invoke<Directory>("project_folders", request, server).then(result => {
      if (!current) return;
      setDirectory(result);
      setQuery(prefix(stripVerbatim(result.path)));
      setActive(result.parent && result.folders.some(name => !name.startsWith(".")) ? 1 : 0);
    }).catch(e => {
      if (current) setError(String(e));
    });
    input.current?.focus();
    return () => { current = false; };
  }, [request, server]);

  const base = directory ? prefix(stripVerbatim(directory.path)) : "";
  const filter = query.startsWith(base) ? query.slice(base.length) : query;
  const term = filter.toLowerCase();
  const relative = directory && relativePath(directory.path, directory.home);
  const label = relative == null ? base : relative ? "~/" + relative : "~";
  const rows = directory ? directory.folders
    .filter(name => (!name.startsWith(".") || term.startsWith(".")) && name.toLowerCase().startsWith(term))
    .map(name => ({ name, path: prefix(directory.path) + name, parent: false })) : [];
  if (directory?.parent && (!filter || filter === "..")) {
    rows.unshift({ name: "..", path: directory.parent, parent: true });
  }
  const focused = rows[active];
  const pending = !directory && !error;
  const fallback = focused && !focused.parent ? focused.path : !term && directory?.path;
  const targets = selected.length ? selected : fallback ? [fallback] : [];
  const toggle = (path: string) => {
    setSelected(paths => paths.includes(path) ? paths.filter(p => p !== path) : destination ? [path] : [...paths, path]);
    input.current?.focus();
  };
  const submit = () => {
    if (targets.length && directory) onSelect(targets);
  };

  useEffect(() => {
    row.current?.scrollIntoView({ block: "nearest" });
  }, [active, query]);

  return <>
    <input ref={input} role="combobox" aria-label={tr("Folder path")} aria-autocomplete="list" aria-expanded
      aria-controls={id} aria-activedescendant={focused ? id + active : undefined}
      className="h-11 w-full shrink-0 border-b border-hairline px-4 text-ui outline-none"
      autoComplete="off" spellCheck={false} readOnly={pending} placeholder={tr("Folder path")} value={query}
      onChange={event => {
        setQuery(event.target.value);
        setActive(0);
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        const key = event.key;
        if (key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          if (pending) return;
          if (event.metaKey || event.ctrlKey) submit();
          else if (focused) open({ path: focused.path });
          else if (query && filter) {
            open({ path: isAbsolutePath(query) || query.startsWith("~") ? query : base + query });
          }
        } else if (rows.length && (key === "ArrowUp" || key === "ArrowDown")) {
          event.preventDefault();
          setActive((active + (key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
        } else if (key === " " && (!term || event.ctrlKey) && focused && !focused.parent) {
          event.preventDefault();
          toggle(focused.path);
        }
      }} />
    <div className="scrollbar-overlay max-h-[400px] min-h-0 overflow-y-auto p-1.5">
      <div className="flex h-7 items-center gap-2 px-2.5 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{server === LOCAL ? LOCAL_MACHINE : serverName(server)}{directory && " · " + label}</span>
        {directory && <Button type="button" size="sm" variant="ghost" onClick={() => onSelect(destination ? [directory.path] : [...new Set([...selected, directory.path])])}>
          {tr("Select this folder")}
        </Button>}
      </div>
      {pending && <div role="status" className="flex h-10 items-center gap-2 px-2.5 text-muted-foreground"><Spinner />{tr("Loading folders…")}</div>}
      {error && <div role="alert" className="flex items-center gap-2 px-2.5 py-2">
        <span className="flex-1 text-destructive wrap-anywhere">{error}</span>
        <Button type="button" variant="outline" size="sm" onClick={() => open({ path: query || undefined })}>{tr("Retry")}</Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => open({ path: undefined })}>{tr("Home")}</Button>
      </div>}
      <div role="listbox" aria-label={tr("Folders")} id={id} aria-multiselectable={!destination} aria-busy={pending}>
        {rows.map(({ path, name, parent }, index) => {
          const checked = selected.includes(path);
          return <div key={path} id={id + index} role="option" aria-selected={checked}
            ref={active === index ? row : undefined}
            className={cn("flex h-10 cursor-pointer items-center gap-2.5 rounded-lg pl-2.5 text-ui select-none", active === index && "bg-accent")}
            onMouseDown={event => event.preventDefault()} onMouseMove={() => setActive(index)}
            onClick={() => open({ path })}>
            {parent ? <ArrowUpLeft className="size-4 shrink-0 text-muted-foreground" /> : <Folder className="size-4 shrink-0 text-muted-foreground" />}
            <span className="flex-1 truncate">{name}</span>
            {!parent && <button type="button" tabIndex={-1} aria-label={(tr("Select") + " ") + name} aria-pressed={checked}
              className="grid size-10 shrink-0 cursor-pointer place-items-center"
              onClick={event => { event.stopPropagation(); toggle(path); }}>
              <span className={cn("grid size-4 place-items-center rounded-sm border border-input bg-background", checked && "bg-primary text-primary-foreground")}>
                {checked && <Check className="size-3" />}
              </span>
            </button>}
          </div>;
        })}
      </div>
      {directory && !rows.some(r => !r.parent) && <div role="status" className="px-2.5 py-3 text-muted-foreground">
        {term ? tr("No matching folders. Press Enter to open the path.") : tr("No subfolders")}
      </div>}
    </div>
    {!!selected.length && <div className="flex shrink-0 gap-1 overflow-x-auto border-t border-hairline px-4 py-2">
      {selected.map(path => <Button key={path} type="button" size="sm" variant="secondary" aria-label={(tr("Remove") + " ") + path}
        title={path} onClick={() => toggle(path)}><span className="max-w-40 truncate">{pathBasename(path)}</span><X /></Button>)}
    </div>}
    <div className="flex shrink-0 items-center gap-2 border-t border-hairline px-4 py-2 text-ui">
      <CarbonIcon className="mr-auto text-muted-foreground opacity-60" />
      <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:flex">{!term && <><Kbd>␣</Kbd> {tr("Toggle")}</>} <Kbd>↵</Kbd> {tr("Open")}</span>
      <Button type="button" size="sm" variant="ghost" onClick={onBack}>{tr("Back")} <Kbd>Esc</Kbd></Button>
      <Button type="button" size="sm" className="min-w-0 shrink" disabled={!targets.length || !directory} onClick={submit}>
        <span className="truncate">{tr("Select")} {targets.length > 1 ? targets.length + (" " + tr("folders")) : targets.length ? pathBasename(targets[0]) : tr("folder")}</span>
        <Kbd className="shrink-0 bg-current/10 text-inherit">{shortcutCaps("⌘⏎").join("")}</Kbd>
      </Button>
    </div>
  </>;
}
