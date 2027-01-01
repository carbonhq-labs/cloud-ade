import { translate, useTranslate } from "@/lib/i18n";
import { useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  Info, ArrowRightLeft, BookOpen, Building2, Check, CircleUserRound, Cloud, Contrast,
  Gauge, Keyboard, ListChecks, LogOut, MessageCircleQuestion, Monitor, Moon, Paintbrush,
  Plus, ScrollText, Server, Settings, Sun,
} from "lucide-react";
import { useCloud } from "@/components/cloud/useCloud";
import { Input } from "@/components/ui/input";
import { useTheme } from "@/hooks/useTheme";
import { profileInitials } from "@/lib/profileAvatar";
import { hasLightMode, modeFor } from "@/lib/theme";
import ProfileAvatar from "@/components/profile/ProfileAvatar";
import type { SettingsTab } from "@/components/SettingsPage";
import ShortcutKeys from "@/components/ShortcutKeys";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { UserProfile } from "@/lib/userProfile";
import { cloudDialog, external, managedCloud, selectWorkspace, signOut, useCloudAccount } from "@/lib/workspaceCloud";
import { cn } from "@/lib/utils";
import "@/components/composer/workspace.css";

export function UserAvatar({ profile, className }: { profile: UserProfile; className?: string }) {
  return <ProfileAvatar name={profile.name} avatar={profile.avatar} className={className} />;
}

const diamondRadii = [
  [0.8, 0.65, 0.55, 0.7, 0],
  [0.85, 0.55, 0.8, 0.8, 0.55, 0.85],
  [0.5, 0.9, 0.7, 0.5, 0.7, 0.9, 0.5],
  [0.9, 0.8, 0.6, 0.8, 0.9],
  [0.9, 0.75, 0.9],
  [0.85],
];

function CloudDiamond() {
  return <svg viewBox="0 0 14 14" fill="#2784fa" aria-hidden="true">
    {diamondRadii.map((row, y) => row.map((r, x) =>
      <circle key={x} cx={7.5 - row.length + x * 2} cy={3 + y * 2} r={r} />
    ))}
    <path fill="#b9f1ff" stroke="#2784fa" strokeWidth=".6" d="M11.5 0Q12 2 14 2.5 12 3 11.5 5 11 3 9 2.5 11 2 11.5 0Z" />
  </svg>;
}

const modes = [
  { id: "system", get label() { return translate("System"); }, Icon: Monitor },
  { id: "light", get label() { return translate("Light"); }, Icon: Sun },
  { id: "dark", get label() { return translate("Dark"); }, Icon: Moon },
] as const;

function AppearanceOptions({ onCustomize }: { onCustomize: () => void }) {
  const tr = useTranslate();
  const { theme, mode, setMode } = useTheme();
  return <>
    {hasLightMode(theme) ? (
      <DropdownMenuRadioGroup value={modeFor(theme, mode)}>
        {modes.map(({ id, label, Icon }) => (
          <DropdownMenuRadioItem key={id} value={id} onSelect={() => setMode(id)}>
            <Icon />{label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    ) : <p className="px-2 py-1 text-ui text-muted-foreground">{tr("This theme is dark only.")}</p>}
    <DropdownMenuSeparator />
    <DropdownMenuItem onSelect={onCustomize}><Paintbrush />{tr("Personalization")}</DropdownMenuItem>
  </>;
}

function AddWorkspace({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const tr = useTranslate();
  const { busy, run, error, setError, enterWorkspace, overview } = useCloud(true);
  const [join, setJoin] = useState(false);
  const canJoin = overview && !overview.hosted && !overview.sandbox;
  const label = join ? tr("Invite code") : tr("Workspace name");
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="sm:max-w-sm" aria-describedby={undefined}>
      <DialogTitle>{join ? tr("Join a workspace") : tr("Create a workspace")}</DialogTitle>
      <form className="grid gap-4" onSubmit={event => {
        event.preventDefault();
        const value = String(new FormData(event.currentTarget).get("value")).trim();
        if (!value || busy || (join && !canJoin)) return;
        run(async () => {
          await enterWorkspace(join, value);
          onClose();
          if (!join) onCreated();
        });
      }}>
        <Input key={label} name="value" required autoFocus pattern=".*\S.*" aria-label={label} placeholder={label} />
        {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
        <div className="flex items-center justify-between">
          {canJoin && <Button variant="ghost" type="button" disabled={busy} onClick={() => { setError(""); setJoin(!join); }}>
            {join ? tr("Create instead") : tr("Use an invite code")}
          </Button>}
          <Button className="ml-auto" type="submit" disabled={busy}>{join ? tr("Join") : tr("Create")}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

export default function ProfileMenu({ profile, current, onOpen, onProfile, onSettings }: {
  profile: UserProfile;
  current?: "profile" | SettingsTab;
  onOpen?: () => void;
  onProfile: () => void;
  onSettings: (tab?: SettingsTab) => void;
}) {
  const tr = useTranslate();
  const { overview, w, plan, ready, hasSession } = useCloudAccount(true);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<"add" | null>(null);
  const onboarding = overview?.hosted ?? overview?.sandbox;
  const canAdd = overview && (!onboarding || (overview.hosted?.enrollment && !overview.workspaces.some(item => item.owner)));
  const needsSetup = overview && (!w ? !onboarding || onboarding.enrollment :
    w.owner && (!plan ? !onboarding || onboarding.checkout :
      overview.hosted?.setup && !w.projects.some(project => !project.archived)));
  const otherSettings = current && current !== "profile" && current !== "appearance" && current !== "servers";
  return (<>
    <DropdownMenu onOpenChange={open => { if (open) onOpen?.(); }}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={tr("Profile menu")}
              className={cn("size-9 transition-none hover:bg-sidebar-accent/50 dark:hover:bg-sidebar-accent/50 data-open:bg-sidebar-accent",
                current && "bg-sidebar-accent")}>
              <UserAvatar profile={profile} className="size-6 text-[10px] [&_svg]:size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="right">{tr("Profile menu")}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="right" align="end" sideOffset={8} collisionPadding={8}
        className="workspace-menu w-56" aria-label={tr("Profile menu")}>
        {managedCloud && !hasSession && <DropdownMenuItem onSelect={() => onSettings("personalProfile")}>
          <CloudDiamond />{tr("Log in")}
        </DropdownMenuItem>}
        {needsSetup && <DropdownMenuItem onSelect={() => onSettings(plan ? "workspaceProjects" : "workspaceBilling")}>
          {plan ? <><ListChecks />{tr("Finish setting up")}</> : <><CloudDiamond />{tr("Upgrade plan")}</>}
        </DropdownMenuItem>}
        <DropdownMenuItem onSelect={onProfile} aria-current={current === "profile" ? "page" : undefined}>
          <CircleUserRound />{tr("Profile")}
          {current === "profile" && <Check className="ml-auto" />}
        </DropdownMenuItem>
        <DropdownMenuItem className="py-0.5" onSelect={() => onSettings()} aria-current={otherSettings ? "page" : undefined}>
          <Settings />{tr("Settings")}
          <ShortcutKeys ids={["settings"]} className="ml-auto" />
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onSettings("workspaceUsage")}>
          <Gauge />{tr("Usage")}
        </DropdownMenuItem>
        {!onboarding && plan && <DropdownMenuItem onSelect={() => ready ? cloudDialog.emit({}) : onSettings("models")}>
          <Cloud />Carbon Cloud
        </DropdownMenuItem>}
        {!onboarding && <DropdownMenuItem onSelect={() => onSettings("servers")} aria-current={current === "servers" ? "page" : undefined}>
          <Server />{tr("Servers")}
        </DropdownMenuItem>}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger aria-current={current === "appearance" ? "page" : undefined}>
            <Contrast />{tr("Appearance")}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="workspace-menu w-56" alignOffset={-6} collisionPadding={8}>
            <AppearanceOptions onCustomize={() => onSettings("appearance")} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger><MessageCircleQuestion />{tr("Support")}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="workspace-menu w-56" alignOffset={-6} collisionPadding={8}>
            <DropdownMenuItem onSelect={async () => {
              try { await external("https://carbonhq.sh/docs"); }
              catch { setError(tr("Couldn’t open the documentation.")); }
            }}><BookOpen />{tr("Documentation")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onSettings("shortcuts")}><Keyboard />{tr("Keyboard shortcuts")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onSettings("changelog")}><ScrollText />{tr("Changelog")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onSettings("about")}><Info />{tr("About Carbon")}</DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {(w || hasSession) && <DropdownMenuSeparator />}
        {overview && w && <DropdownMenuSub>
          <DropdownMenuSubTrigger><ArrowRightLeft />{tr("Switch organization")}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="workspace-menu w-56" alignOffset={-6} collisionPadding={8}>
            <DropdownMenuRadioGroup value={w.id} onValueChange={selectWorkspace}>
              {overview.workspaces.map(item => {
                const workspacePlan = overview.plans.find(p => p.id === item.plan);
                return (
                  <DropdownMenuRadioItem key={item.id} value={item.id} textValue={item.name}>
                    {item.logo ? <img src={item.logo} alt="" className="size-4 shrink-0 rounded-[22%] object-cover" /> :
                      <span aria-hidden className="grid size-4 shrink-0 place-items-center rounded-full bg-foreground/10 text-[9px] font-medium">
                        {profileInitials(item.name)}
                      </span>}
                    <span className="truncate">{item.name}</span>
                    {workspacePlan && <span className={cn("ml-auto shrink-0 rounded-full px-1.5 text-[11px] leading-[18px] font-medium whitespace-nowrap",
                      workspacePlan.id === "plus" && "bg-blue-500/15 text-blue-700 dark:text-blue-300",
                      workspacePlan.id === "pro" && "bg-teal-500/15 text-teal-800 dark:text-teal-300",
                      workspacePlan.id === "max" && "bg-violet-500/15 text-violet-700 dark:text-violet-300",
                    )}>{workspacePlan.name.replace(/^Carbon /, "")}</span>}
                  </DropdownMenuRadioItem>
                );
              })}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            {!onboarding && <DropdownMenuItem onSelect={() => onSettings("workspace")}>
              <Building2 />{tr("Workspace settings")}
            </DropdownMenuItem>}
            <DropdownMenuItem disabled={!canAdd} onSelect={() => setDialog("add")}>
              <Plus />{tr("Create or join workspace")}
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>}
        {hasSession && <DropdownMenuItem onSelect={() => {
          if (current?.startsWith("workspace")) onSettings("models");
          void signOut().catch(error => setError(error instanceof Error ? error.message : tr("Couldn’t finish logging out.")));
        }}>
          <LogOut />{tr("Log out")}
        </DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
    {dialog === "add" && canAdd && <AddWorkspace onClose={() => setDialog(null)} onCreated={() => onSettings("workspaceBilling")} />}
    {error && <Dialog open onOpenChange={() => setError("")}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Carbon</DialogTitle>
        <p role="alert" className="text-ui">{error}</p>
      </DialogContent>
    </Dialog>}
  </>);
}
