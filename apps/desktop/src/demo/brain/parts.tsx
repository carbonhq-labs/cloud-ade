import { useId, type ComponentProps, type ReactNode } from "react";
import { AudioLines, Bookmark, BookOpen, Brain, Building2, Clapperboard, CodeXml, FileText, Files, Folder, Globe, Handshake, Image, Lightbulb, Lock, MessageSquareQuote, NotebookPen, PenTool, Presentation, Upload, Users, type Icon as IconType } from "./icons";

import AgentIcon from "@/components/AgentIcon";
import { StillAtomAvatar } from "@/components/atoms/AtomAvatar";
import ProfileAvatar from "@/components/profile/ProfileAvatar";
import CarbonIcon from "@/components/CarbonIcon";
import Favicon from "@/components/browser/Favicon";
import McpLogo, { brandOf } from "@/components/settings/McpLogo";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { Harness, McpServerEntry } from "@/types/events";
import type { AreaId, Item, Source, SourceStatus, Visibility } from "./data";
import { logoOf, siteIcons } from "./logos";
import { useBrain } from "./store";

export const AREA_ICONS: Record<AreaId, IconType> = {
  business: Building2, customers: Handshake, people: Users, voice: MessageSquareQuote, playbooks: BookOpen, learnings: Lightbulb,
};

const asServer = (id: string) => ({ name: id, transport: "http", url: null, command: null, args: [], env: [], headers: [] }) as unknown as McpServerEntry;
/// Whether an app has a logo of its own, rather than the globe that stands in for one.
export const hasLogo = (id: string) => logoOf(id) !== null || brandOf(asServer(id)) !== null;

export function ServiceIcon({ id, className }: { id: string; className?: string }) {
  const logo = logoOf(id);
  if (!logo) return <McpLogo className={className} server={asServer(id)} />;
  const size = cn("size-4 shrink-0 object-contain", className);
  return <>
    <img alt="" draggable={false} src={logo.light} className={cn(size, logo.dark && "dark:hidden")} />
    {logo.dark && <img alt="" draggable={false} src={logo.dark} className={cn(size, "hidden dark:block")} />}
  </>;
}

export function SourceIcon({ source, className }: { source: Pick<Source, "kind" | "service"> & { name?: string }; className?: string }) {
  if (source.service) return <ServiceIcon id={source.service} className={className} />;
  if (source.kind === "website" && source.name?.split("/")[0] === "carbonhq.sh") return <CarbonIcon className={cn("text-foreground", className)} />;
  if (source.kind === "website" && source.name) return siteIcons(source.name).reduceRight<ReactNode>((fallback, favicon) => <Favicon tab={{ favicon }} fallback={fallback} className={cn("size-4", className)} />, <Globe aria-hidden className={cn("size-4 shrink-0", className)} />);
  const Icon = { spaces: Files, canvases: PenTool, website: Globe, folder: Folder, uploads: Upload, notes: NotebookPen, profile: Building2, import: Brain, sync: FileText, live: Globe }[source.kind];
  return <Icon aria-hidden className={cn("size-4 shrink-0", className)} />;
}

export function ItemIcon({ kind, className }: { kind: Item["kind"]; className?: string }) {
  const Icon = { page: FileText, document: FileText, note: NotebookPen, image: Image, slides: Presentation, video: Clapperboard, audio: AudioLines, code: CodeXml, webpage: Globe, memory: Brain, canvas: PenTool }[kind];
  return <Icon aria-hidden className={cn("size-4 shrink-0", className)} />;
}

export function AgentMark({ look, harness, name, size = 20 }: { look?: string; harness?: Harness; name: string; size?: number }) {
  if (look) return <StillAtomAvatar look={look} size={size} />;
  if (harness) return <span className="grid shrink-0 place-items-center" style={{ width: size, height: size }}><AgentIcon harness={harness} brand className="size-4" /></span>;
  return <ProfileAvatar name={name} avatar={null} size={size} />;
}

/// The library pages' own frame: Spaces' header over one scrolling column.
export function Page({ icon, title, description, actions, children, wide }: {
  icon?: ReactNode; title: string; description?: ReactNode; actions?: ReactNode; children: ReactNode; wide?: boolean;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <header className="flex flex-wrap items-start gap-x-5 gap-y-3 px-(--library-header-inset) pt-7 pb-6">
        <div className="min-w-0 flex-1 basis-72">
          <h1 className="flex items-center gap-2.5 text-xl font-semibold tracking-tight [&_svg]:size-5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">{icon}{title}</h1>
          {description && <p className="mt-1.5 max-w-[68ch] text-ui text-pretty text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className={cn("flex flex-col gap-8 px-(--library-content-inset) pb-20", !wide && "max-w-[1120px]")}>{children}</div>
    </div>
  );
}

export function SectionTitle({ children, trailing }: { children: ReactNode; trailing?: ReactNode }) {
  return <div className="flex min-h-7 items-center gap-2"><h2 className="text-ui font-medium">{children}</h2><div className="ml-auto flex items-center gap-1">{trailing}</div></div>;
}

/// A titled part of a Settings page, in that page's own styles. Settings search lands on its title.
export function SettingsSection({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return <section data-setting={title} className="settings-section"><h2>{title}</h2>{children}{note && <p className="px-(--settings-inset) text-pretty text-muted-foreground">{note}</p>}</section>;
}

export function Card({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("rounded-xl bg-card shadow-[0_0_0_1px_var(--hairline-strong)]", className)} {...props} />;
}

/// Rows on one card with a hairline between them.
export function Rows({ children, label, className }: { children: ReactNode; label?: string; className?: string }) {
  return <Card role={label ? "group" : undefined} aria-label={label} className={cn("divide-y divide-hairline overflow-hidden", className)}>{children}</Card>;
}

export function RowButton({ className, ...props }: ComponentProps<"button">) {
  return <button type="button" className={cn("flex w-full cursor-pointer items-center gap-3 px-3.5 py-2.5 text-left text-ui transition-colors outline-none hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset", className)} {...props} />;
}

export function Tile({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg border border-hairline-strong text-muted-foreground", className)}>{children}</span>;
}

export type Tone = "on" | "warn" | "bad" | "off" | "new";
export function Chip({ tone = "off", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={cn("inline-flex h-5 shrink-0 items-center gap-1.5 rounded-md bg-muted px-1.5 text-xs whitespace-nowrap",
      tone === "off" ? "text-muted-foreground" : "text-foreground")}>
      {tone !== "off" && <span aria-hidden className={cn("size-1.5 rounded-full", { on: "bg-accent-add", warn: "bg-accent-command", bad: "bg-destructive", new: "bg-accent-mention" }[tone])} />}
      {children}
    </span>
  );
}

export const STATUS: Record<SourceStatus, { tone: Tone; label: string }> = {
  current: { tone: "on", label: "Up to date" }, syncing: { tone: "new", label: "Importing" }, paused: { tone: "off", label: "Paused" },
  problem: { tone: "bad", label: "Needs attention" }, waiting: { tone: "warn", label: "Waiting for space" }, live: { tone: "on", label: "Read live" },
};

/// `limit` marks a bar whose end is a ceiling, so a full one warns.
export function Meter({ value, max, label, limit, className }: { value: number; max: number; label: string; limit?: boolean; className?: string }) {
  const share = Math.min(1, max ? value / max : 0);
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={Math.round(share * 100)} aria-valuemin={0} aria-valuemax={100}
      className={cn("h-1.5 overflow-hidden rounded-full bg-surface-well", className)}>
      <div className={cn("h-full rounded-full transition-[width] duration-500 ease-out motion-reduce:transition-none", limit && share >= 1 ? "bg-accent-command" : "bg-foreground/70")}
        style={{ width: `${Math.max(share * 100, share > 0 ? 1 : 0)}%` }} />
    </div>
  );
}

export function Field({ label, hint, children, optional }: { label: string; hint?: ReactNode; children: (id: string) => ReactNode; optional?: boolean }) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-ui font-medium">{label}{optional && <span className="ml-1.5 font-normal text-muted-foreground">Optional</span>}</label>
      {children(id)}
      {hint && <p className="text-xs text-pretty text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function TextArea({ className, ...props }: ComponentProps<"textarea">) {
  return <textarea className={cn("min-h-24 w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-2 text-ui leading-relaxed transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30", className)} {...props} />;
}

const SEEN: Record<Visibility, { label: string; description: string }> = {
  workspace: { label: "Workspace", description: "Everyone here, and their agents" },
  me: { label: "Only me", description: "Hidden from owners too" },
  source: { label: "Same as in the app", description: "Whoever can open it there" },
};
export const visibilityLabel = (value: Visibility) => SEEN[value].label;

export function VisibilityField({ value, onChange, synced = false }: { value: Visibility; onChange: (value: Visibility) => void; synced?: boolean }) {
  const options = (synced ? ["source", "workspace", "me"] as const : ["workspace", "me"] as const).map(id => ({ value: id, ...SEEN[id] }));
  return <div className="flex items-center justify-between gap-3">
    <span className="text-ui font-medium">Who can use this?</span>
    <SelectField<Visibility> label="Who can use this?" size="sm" value={value} options={options} onChange={onChange} />
  </div>;
}

export function PrivateMark() {
  return <Tooltip>
    <TooltipTrigger asChild><span tabIndex={0} role="img" aria-label="Only you can see this" className="inline-flex rounded-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50"><Lock className="size-3" /></span></TooltipTrigger>
    <TooltipContent>Only you can see this</TooltipContent>
  </Tooltip>;
}

/// What a fact or an answer rests on. Opens the passage itself.
export function Cite({ itemId, quote, date, from }: { itemId: string; quote?: string; date?: string; from?: string }) {
  const { items, open } = useBrain();
  const item = items.find(i => i.id === itemId);
  if (!item) return <span className="text-xs text-muted-foreground">{from ?? "Source removed"}</span>;
  return (
    <button type="button" onClick={() => open({ kind: "item", id: item.id, quote })}
      className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
      <ItemIcon kind={item.kind} className="size-3" />
      <span className="truncate">{item.title}</span><span className="shrink-0">· {date ?? item.date}</span>
    </button>
  );
}

export function Empty({ icon: Icon = Bookmark, title, children, action }: { icon?: IconType; title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
    <Icon aria-hidden className="mb-1 size-7 text-muted-foreground/60" />
    <h3 className="text-ui font-medium">{title}</h3>
    {children && <p className="max-w-[42ch] text-ui text-pretty text-muted-foreground">{children}</p>}
    {action && <div className="mt-2">{action}</div>}
  </div>;
}

export function Tabs<T extends string>({ value, options, onPick, label }: { value: T; options: readonly { value: T; label: string; count?: number }[]; onPick: (value: T) => void; label: string }) {
  return <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1">
    {options.map(option => <button key={option.value} type="button" aria-pressed={value === option.value} onClick={() => onPick(option.value)}
      className={cn("shrink-0 cursor-pointer rounded-full px-2.5 py-1 text-ui whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        value === option.value ? "bg-sidebar-accent text-sidebar-accent-foreground" : "text-muted-foreground hover:text-foreground")}>
      {option.label}{option.count !== undefined && <span className="ml-1.5 text-muted-foreground tabular-nums">{option.count}</span>}
    </button>)}
  </div>;
}

/// A control the reader may not use, still hoverable for the reason.
export function Guarded({ allowed, reason, onClick, children, ...props }: ComponentProps<typeof Button> & { allowed: boolean; reason: string }) {
  if (allowed) return <Button onClick={onClick} {...props}>{children}</Button>;
  return <Tooltip>
    <TooltipTrigger asChild><Button {...props} aria-disabled className={cn(props.className, "opacity-50")} onClick={event => event.preventDefault()}>{children}</Button></TooltipTrigger>
    <TooltipContent>{reason}</TooltipContent>
  </Tooltip>;
}
