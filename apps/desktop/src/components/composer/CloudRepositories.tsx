import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Minus, Plus } from "lucide-react";
import { InputBase } from "@/components/ui/input";
import GitHubIcon from "@/components/GitHubIcon";
import GitBranchIcon from "@/components/icons/GitBranchIcon";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

type Repository = { repo: string; branch: string; defaultBranch: string; branches: string[]; selected: boolean };
export type CloudRepositoryProps = {
  items: Repository[];
  onChange?: (repo: string, branch: string | null) => void;
  onAttach?: () => void;
  loadBranches?: (repo: string) => Promise<string[]>;
  discover?: () => Promise<string[]>;
  connect?: (repo: string) => void;
};

const row = "h-7 cursor-pointer gap-2 px-2 text-ui";
const mark = "size-3.5 text-muted-foreground/60";

function validBranch(name: string) {
  return name.length <= 200 && name !== "HEAD" && /^[a-z0-9_][a-z0-9_./-]*$/i.test(name)
    && !name.includes("..") && !name.endsWith(".")
    && name.split("/").every(part => part && !part.startsWith(".") && !part.endsWith(".lock"));
}

function SearchMenu({ trigger, label, children, footer, load }: {
  trigger: ReactNode;
  label: string;
  load?: () => Promise<string[]>;
  children: (query: string, names: string[], status: string) => ReactNode;
  footer?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [names, setNames] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const fetchNames = useEffectEvent(async () => load?.() ?? []);
  useEffect(() => {
    if (!open) return;
    let active = true;
    fetchNames().then(result => {
      if (active) { setNames(result); setStatus(""); }
    }, () => {
      if (active) setStatus("Couldn’t refresh from GitHub. Check GitHub CLI sign-in.");
    });
    return () => { active = false; };
  }, [open]);
  return <DropdownMenuSub onOpenChange={open => {
    setOpen(open);
    setStatus(open && load ? "Loading from GitHub…" : "");
    setNames([]);
    if (open) requestAnimationFrame(() => input.current?.focus());
    else setQuery("");
  }}>
    {trigger}
    <DropdownMenuSubContent align="start" alignOffset={-5} collisionPadding={8}
      className="flex max-h-[min(320px,var(--available-height))] w-60 flex-col overflow-hidden pt-0">
      <InputBase ref={input} aria-label={label} placeholder={label} value={query} onChange={event => setQuery(event.target.value)}
        className="-mx-1 mb-1 h-9 shrink-0 border-b border-hairline bg-transparent px-3 text-ui outline-none placeholder:text-muted-foreground/60"
        onKeyDown={event => {
          if (event.key === "Escape" || event.key === "Tab" || (event.key === "ArrowLeft" && !event.currentTarget.selectionEnd)) return;
          event.stopPropagation();
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !["Enter", "ArrowDown", "ArrowUp"].includes(event.key)) return;
          event.preventDefault();
          const scope = event.key === "Enter" ? list.current : event.currentTarget.closest('[role="menu"]');
          const choices = scope?.querySelectorAll<HTMLElement>('[role^="menuitem"]');
          if (!choices?.length) return;
          if (event.key === "Enter") choices[0].click();
          else choices[event.key === "ArrowDown" ? 0 : choices.length - 1].focus();
        }} />
      <div ref={list} className="min-h-0 overflow-y-auto">
        {children(query.trim(), names, status)}
        {status && <p role="status" className="px-2 py-1 text-xs text-muted-foreground">{status}</p>}
      </div>
      {footer && <><DropdownMenuSeparator />{footer}</>}
    </DropdownMenuSubContent>
  </DropdownMenuSub>;
}

export default function CloudRepositories({ items, onChange, onAttach, loadBranches, discover, connect }: CloudRepositoryProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const selected = items.filter((item, index) => !index || item.selected);
  if (!selected.length) return null;
  const count = selected.length === 1 ? "1 repo" : selected.length + " repos";
  return <DropdownMenu>
    <DropdownMenuTrigger ref={trigger} type="button" className="destination-picker ml-auto" aria-label={"GitHub repositories, " + count}>
      <GitHubIcon />{count}<ChevronDown />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" side="bottom" className="w-80" collisionPadding={8}
      anchor={onChange && window.innerWidth >= 580 ? { getBoundingClientRect: () => {
        // Leaves room on the right for the branch submenus.
        const box = trigger.current!.getBoundingClientRect();
        return new DOMRect(box.x + Math.min(0, window.innerWidth - 252 - box.right), box.y, box.width, box.height);
      } } : undefined}>
      {selected.map(({ repo, branch, defaultBranch, branches }, index) => {
        const base = repo.split("/").pop();
        const name = selected.some(item => item.repo !== repo && item.repo.split("/").pop() === base) ? repo : base;
        const current = branch || defaultBranch;
        const summary = <>
          <GitHubIcon className={mark} /><span className="truncate">{name}</span>
          <span className="ml-auto max-w-1/2 truncate text-muted-foreground">{current}</span>
        </>;
        if (!onChange) return <DropdownMenuLabel key={repo} className="flex h-7 items-center gap-2 px-2 text-ui font-normal text-foreground">
          {summary}
        </DropdownMenuLabel>;
        return <SearchMenu key={repo} label="Search branches" load={loadBranches && (() => loadBranches(repo))} trigger={
          <DropdownMenuSubTrigger className={row} aria-label={repo + ", " + current}
            trailingIcon={<ChevronRight className="size-3! text-muted-foreground/60" />}>{summary}</DropdownMenuSubTrigger>
        } footer={index > 0 && <DropdownMenuItem className={row} onSelect={() => onChange(repo, null)}>
          <Minus className={mark} />Remove repository
        </DropdownMenuItem>}>
          {(query, remote) => {
            const names = [...new Set([defaultBranch, current, ...remote, ...branches].filter(Boolean))];
            const matches = names.filter(name => name.toLowerCase().includes(query.toLowerCase()));
            const custom = validBranch(query) && !names.includes(query);
            return <>
              <DropdownMenuRadioGroup value={current} onValueChange={name => onChange(repo, name)}>
                {matches.map(name => <DropdownMenuRadioItem className="h-7 cursor-pointer gap-2 pl-2 text-ui" key={name} value={name}>
                  <GitBranchIcon className={mark} /><span className="truncate">{name}</span>
                  {name === defaultBranch && <span className="ml-auto text-xs text-muted-foreground/70">Default</span>}
                </DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
              {custom ? <DropdownMenuItem className={row} onSelect={() => onChange(repo, query)}>
                <GitBranchIcon className={mark} /><span className="truncate">Use {query}</span>
              </DropdownMenuItem> : !matches.length && <DropdownMenuLabel>No branches found</DropdownMenuLabel>}
            </>;
          }}
        </SearchMenu>;
      })}
      {onChange && <>
        <DropdownMenuSeparator />
        <SearchMenu label="Search repositories" load={discover} trigger={
          <DropdownMenuSubTrigger className={row} trailingIcon={false}>
            <Plus className={mark} />Add repositories
          </DropdownMenuSubTrigger>
        } footer={onAttach && <DropdownMenuItem className={row} onSelect={() => onAttach()}>
          <Plus className={mark} />Attach repository
        </DropdownMenuItem>}>
          {(query, remote, status) => {
            const known = new Set(items.map(item => item.repo.toLowerCase()));
            const match = (repo: string) => repo.toLowerCase().includes(query.toLowerCase());
            const matches = items.slice(1).filter(item => !item.selected && match(item.repo));
            const other = connect ? remote.filter(repo => !known.has(repo.toLowerCase()) && match(repo)) : [];
            if (!matches.length && !other.length && !status) return <DropdownMenuLabel>No repositories found</DropdownMenuLabel>;
            return <>{matches.map(item => <DropdownMenuItem className={row} key={item.repo}
              onSelect={() => onChange(item.repo, item.branch || item.defaultBranch)}>
              <GitHubIcon className={mark} /><span className="truncate">{item.repo}</span>
            </DropdownMenuItem>)}
            {!!other.length && <DropdownMenuLabel>Connect to Cloud</DropdownMenuLabel>}
            {other.slice(0, 100).map(repo => <DropdownMenuItem className={row} key={repo} onSelect={() => connect?.(repo)}>
              <GitHubIcon className={mark} /><span className="truncate">{repo}</span>
            </DropdownMenuItem>)}</>;
          }}
        </SearchMenu>
      </>}
    </DropdownMenuContent>
  </DropdownMenu>;
}
