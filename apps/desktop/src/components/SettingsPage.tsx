import { translate, useTranslate } from "@/lib/i18n";
import { fixedChoice, useSettingReport } from "@/lib/settingReport";
import AppearanceSettings from "./settings/AppearanceSettings";
import { useImportProgress } from "@/lib/sessionImports";
import { useCloudAccount } from "@/lib/workspaceCloud";
import type { UserProfile } from "@/lib/userProfile";
import { PersonalProfile, Unavailable } from "./settings/PersonalSettings";
import AuditLog from "./settings/AuditLog";
import OrganizationSettings from "./settings/OrganizationSettings";
import ModelsSettings from "./settings/ModelsSettings";
import ProjectsSettings, { type ProjectActions } from "./settings/ProjectsSettings";
import AgentPreferences from "./settings/AgentPreferences";
import ImportSettings from "./settings/ImportSettings";
import ThreadsSettings from "./settings/ThreadsSettings";
import PullRequestOutcomes from "./settings/usage/PullRequestOutcomes";
import RequestUsage from "./settings/usage/RequestUsage";
import ResourceSettings from "./settings/ResourceSettings";
import StorageSettings from "./settings/StorageSettings";
import SessionExpirySettings from "./settings/SessionExpirySettings";
import TelemetrySettings from "./settings/TelemetrySettings";
import BoardExperimentRow from "./settings/BoardExperimentRow";
import { IntegrationHeading, IntegrationPage, IntegrationsList } from "./settings/IntegrationsSettings";
import { InterfaceSettings, DesktopSettings } from "./settings/GeneralSettings";
import { InputSettings, NotificationSettings } from "@/components/settings/TaskPreferences";
import type { SettingsFocus } from "@/lib/board/context";
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";

import AppIcon from "@/components/AppIcon";
import type { PanelSide } from "@/components/RightPanel";
import ShortcutKeys from "@/components/ShortcutKeys";
import { CloudApiKeys } from "./settings/CloudApiKeys";
import { AccountSettings } from "./settings/CloudPreferences";
import type { ProjectSetup } from "@/lib/workspaceCloud";
import WorkspaceSettings from "@/components/settings/WorkspaceSettings";
import SettingsNavigation, { SETTINGS_TABS, type SettingsTab } from "@/components/settings/SettingsNavigation";
import "@/components/composer/workspace.css";
import { useRovingGroup } from "@/components/ThemeSwatches";
import ChangelogSettings from "@/components/settings/ChangelogSettings";
import { CancelOrConfirm } from "@/components/settings/InRowConfirm";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuClass,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import Spinner from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { useIntegrations } from "@/hooks/useIntegrations";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { SOUNDS_KEY } from "@/lib/soundPref";
import { canSetRefreshRate, readRefreshRate, setHighRefreshRate } from "@/lib/refreshRate";
import { chordFor, useShortcutOverrides } from "@/hooks/useShortcuts";
import { type ManualCheck, updateFailure } from "@/hooks/useUpdater";
import { clearBrowsingData, downloadChromium, removeChromium, useChromium } from "@/lib/browser";
import { chromiumBusy, chromiumPercent, describeChromium } from "@/lib/chromium";
import {
  cachedApps,
  fileOpenerChoices,
  load,
  OPEN_FILE_KEY,
  pickFileOpener,
} from "@/lib/openWith";
import AgentsSettings from "@/components/settings/AgentsSettings";
import McpSettings from "@/components/settings/McpSettings";
import SkillsSettings from "@/components/settings/SkillsSettings";
import {
  CheckOutline18,
  ChevronDownOutline18,
  StarOutline18,
  XmarkOutline18,
} from "@/components/icons/nucleo";
import AppShell from "@/components/layout/AppShell";
import WindowToolbar from "@/components/layout/WindowToolbar";
import { SettingsHeaderSlot } from "@/components/settings/headerAction";
import DevicesSettings from "@/components/settings/DevicesSettings";
import HandoffSettings from "@/components/settings/HandoffSettings";
import ExtensionsSettings from "@/components/settings/ExtensionsSettings";
import PasswordsSettings from "@/components/settings/PasswordsSettings";
import SettingRow from "@/components/settings/SettingRow";
import MainFontRow from "@/components/settings/MainFontRow";
import FontSizeRow from "@/components/settings/FontSizeRow";
import { FONT_SLOTS } from "@/lib/fontSize";
import ShortcutsSettings from "@/components/settings/ShortcutsSettings";
import TranscriptionSettings, { MicrophoneRow } from "@/components/settings/TranscriptionSettings";
import { useTranscriptionSettings } from "@/hooks/useTranscription";
import { IS_LINUX, FILE_MANAGER, LOCAL_MACHINE } from "@/lib/platform";
import { cn } from "@/lib/utils";
import type {
  ExternalApp,
  Project,
  RefreshRate,
  UpdateChannel,
  UpdateStatus,
} from "@/types/events";

export type { SettingsTab } from "@/components/settings/SettingsNavigation";

const REPO_URL = "https://github.com/carbonhq-labs/cloud-ade";
const ISSUES_URL = `${REPO_URL}/issues/new`;
// The landing page's own link, so both ask through one door.

/// The app's preferences, such as they are.
///
/// A page taking the whole window, drawn by `App` in place of the shell, which
/// it hides rather than unmounts so every transcript is where it was left.
///
/// Mounted in `App` rather than beside the gear that opens it: the sidebar
/// unmounts when it collapses, and a page living there would take the ⌘,
/// shortcut with it. Mounted while closed too, and drawing nothing, because
/// the transcription hook's download listener has to outlive the page.
export default function SettingsPage({
  open,
  onClose,
  tab,
  onTabChange,
  focus,
  projectSetup,
  projectActions,
  onFocused,
  onOpenBoardChannel,
  rail,
  navigation,
  collapsed = false,
  fullscreen,
  projects,
  ownerProfile, saveOwnerProfile,
  autoHidePanel,
  onAutoHidePanelChange,
  panelSide,
  onPanelSideChange,
  integrations,
  updateStatus,
  updateManual,
  updateBlocked,
  onCheckUpdates,
  onInstallUpdate,
  updateChannel,
  onBetaUpdatesChange,
  cwd,
}: {
  open: boolean;
  onClose: () => void;
  /// Owned by App so direct links and Back/Forward restore the same section.
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  rail: ReactNode;
  navigation: ReactNode;
  collapsed?: boolean;
  fullscreen: boolean;
  projects: Project[];
  ownerProfile?: UserProfile;
  saveOwnerProfile?: (next: UserProfile) => Promise<void>;
  /// Owned by `App`: the effect that acts on this lives there, and a second
  /// `useLocalStorage` copy here would write a value that effect never sees.
  autoHidePanel: boolean;
  onAutoHidePanelChange: (next: boolean) => void;
  panelSide: PanelSide;
  onPanelSideChange: (next: PanelSide) => void;
  /// Owned by `App`, because the issues page and the composer read it too.
  integrations: ReturnType<typeof useIntegrations>;
  /// The updater's state, owned by `App` — the rail and the sidebar draw the
  /// same fields, and a second copy of the hook would run its own check.
  updateStatus: UpdateStatus | null;
  updateManual: ManualCheck;
  /// A turn is in flight somewhere, so installing would kill a child mid-turn.
  updateBlocked: boolean;
  onCheckUpdates: () => void;
  onInstallUpdate: () => void;
  updateChannel: UpdateChannel;
  onBetaUpdatesChange: (enabled: boolean) => void;
  /// Where the Models tab asks its questions: every probe runs here and the
  /// login terminal opens here, since a CLI resolves its own config against the
  /// directory it is started in.
  cwd: string;
  /// An entry to open on its tab, asked for by a Board chip.
  focus?: SettingsFocus | null;
  projectSetup?: ProjectSetup;
  projectActions?: ProjectActions & { projects: Project[] };
  /// Acknowledges `focus` once its entry is shown.
  onFocused?: (n: number) => void;
  /// Opens an archived Board channel on the Atoms page, to read it.
  onOpenBoardChannel?: (path: string) => void;
}) {
  const tr = useTranslate();
  const transcription = useTranscriptionSettings(open);
  const { overview, w } = useCloudAccount(true);
  const split = !!(overview?.hosted || overview?.sandbox);
  // The integration whose page is open, which only the Integrations tab has.
  const [integration, setIntegration] = useState<string | null>(null);
  const [integrationQuery, setIntegrationQuery] = useState("");
  const [lastIntegration, setLastIntegration] = useState<string | null>(null);
  const openIntegration = (id: string) => { setIntegration(id); setLastIntegration(id); };
  useEffect(() => { setIntegration(null); setLastIntegration(null); setIntegrationQuery(""); }, [tab, open]);
  const subpage = tab === "integrations" && integration ? {
    key: integration,
    heading: <IntegrationHeading id={integration} onBack={() => setIntegration(null)} />,
    leave: () => { setIntegration(null); setLastIntegration(null); },
  } : undefined;

  if (!open) return null;

  return (
    <SettingsTabs tab={tab} onTabChange={onTabChange} onClose={onClose} subpage={subpage} rail={rail} collapsed={collapsed} navigation={navigation} fullscreen={fullscreen}>
      {(goTo, target) => ({
        general: <>
            <InterfaceSettings />
            <DesktopSettings><OpenFilesRow /></DesktopSettings>
            <InputSettings>
              {transcription.unavailable
                ? <SettingRow asGroup id="no-microphone" label="Microphone" description={tr("Couldn’t read audio devices on this computer.")}>
                    <Button size="sm" variant="outline" onClick={transcription.refresh}>{tr("Retry")}</Button>
                  </SettingRow>
                : <MicrophoneRow status={transcription.status} onSelectDevice={transcription.selectDevice} />}
            </InputSettings>
            <Section title="Workspace">
              <AutoHideRow
                label={tr("Auto-hide side tabs outside Chat")}
                checked={autoHidePanel}
                onChange={onAutoHidePanelChange}
              />
              <PanelSideRow value={panelSide} onChange={onPanelSideChange} />
              <SoundsRow />
              <BrowserRow />
              <BrowsingDataRow />
              <PasswordsSettings />
              <ExtensionsSettings />
            </Section>
        </>,
        personalProfile: <>
          {ownerProfile && saveOwnerProfile && <PersonalProfile profile={ownerProfile} onSave={saveOwnerProfile} />}
          <AccountSettings key={overview?.user.id} displayName={ownerProfile?.name} />
        </>,
        security: <>
          <AccountSettings security key={overview?.user.id} />
          {split && w && overview && <CloudApiKeys w={w} overview={overview} revokeOnly />}
        </>,
        referrals: null,
        experiments: <>
          <Section title="Early access">
              <UpdatesRow
                status={updateStatus}
                manual={updateManual}
                blocked={updateBlocked}
                onCheck={onCheckUpdates}
                onInstall={onInstallUpdate}
              />
              <SettingRow
                id="beta-updates"
                label="Beta updates"
                description={tr("Get early releases before they’re fully tested.")}
              >
                <Switch
                  id="beta-updates"
                  checked={updateChannel === "beta"}
                  onCheckedChange={onBetaUpdatesChange}
                />
              </SettingRow>
              <BoardExperimentRow />
              <RefreshRateRow />
          </Section>
        </>,
        models: <ModelsSettings cwd={cwd} />,
        import: <ImportSettings />,
        instructions: <AgentPreferences section="instructions" projects={projects} />,
        git: <AgentPreferences section="git" projects={projects} />,
        threads: <ThreadsSettings />,
        reviewRepositories: <AgentPreferences section="reviewRepositories" projects={projects} />,
        reviewAgent: <AgentPreferences section="reviewAgent" projects={projects} />,
        workspaceIdentity: <OrganizationSettings section="workspaceIdentity" />,
        workspaceDocks: null,
        workspaceCloud: <OrganizationSettings section="workspaceCloud" />,
        workspaceAudit: overview && w && <AuditLog key={JSON.stringify([overview.user.id, w.id])} w={w} overview={overview} />,
        appearance: (
          <>
            <AppearanceSettings />
            <Section title="Typography">
              <MainFontRow />
              {FONT_SLOTS.filter(slot => slot.id === "ui").map((slot) => (
                <FontSizeRow key={slot.id} slot={slot} />
              ))}
              <ZoomRow />
            </Section>
          </>
        ),
        composer: <><InputSettings /><HandoffSettings /></>,
        notifications: <><NotificationSettings /><Unavailable title="Other channels" items={["Slack", "Email"]} /></>,
        shortcuts: <ShortcutsSettings reveal={target} />,
        servers: <DevicesSettings reveal={target} />,
        workspaceReviews: <WorkspaceSettings section="Reviews" />,
        workspaceIssues: split ? <OrganizationSettings section="workspaceIssues" /> : <WorkspaceSettings section="Issues" />,
        workspaceActivity: split ? <OrganizationSettings section="workspaceActivity" /> : <WorkspaceSettings section="Activity" />,
        workspace: split ? <OrganizationSettings section="workspace" /> : <WorkspaceSettings section="General" />,
        workspaceMembers: split ? <OrganizationSettings section="workspaceMembers" /> : <WorkspaceSettings section="Members" />,
        workspaceProjects: <ProjectsSettings projects={projectActions?.projects ?? projects} actions={projectActions} projectSetup={projectSetup} />,
        workspaceMachines: <WorkspaceSettings section="Machines" />,
        workspaceUsage: split ? <OrganizationSettings section="workspaceUsage" /> : <WorkspaceSettings section="Usage" />,
        workspaceBilling: split ? <OrganizationSettings section="workspaceBilling" /> : <WorkspaceSettings section="Billing" />,
        agents: <AgentsSettings cwd={cwd} />,
        requests: <><RequestUsage /><PullRequestOutcomes projects={projects} /></>,
        resources: <ResourceSettings />,
        dataPrivacy: <>
          <TelemetrySettings />
          <StorageSettings />
          <SessionExpirySettings />
        </>,
        mcp: <><McpSettings projects={projects} focus={focus?.tab === "mcp" ? focus : undefined} onFocused={onFocused} />
          <Unavailable title="Plugins" items={["Plugin marketplace"]} /></>,
        skills: <SkillsSettings focus={focus?.tab === "skills" ? focus : undefined} onFocused={onFocused} />,
        transcription: (
          <TranscriptionSettings
            status={transcription.status}
            downloads={transcription.downloads}
            onDownload={transcription.download}
            onCancelDownload={transcription.cancelDownload}
            onDelete={transcription.remove}
            onSelectModel={transcription.selectModel}
            onSelectDevice={transcription.selectDevice}
            onSetMute={transcription.setMute}
          />
        ),
        integrations: integration ? (
          <IntegrationPage id={integration} integrations={integrations} projects={projects}
            onManageMcp={() => goTo("mcp")} onOpenBoardChannel={onOpenBoardChannel} />
        ) : <IntegrationsList integrations={integrations} query={integrationQuery} onQuery={setIntegrationQuery}
          opened={lastIntegration} reveal={target} onOpen={openIntegration} />,
        about: (
          <>
            <Section title="Support">
              <SupportBlock />
            </Section>
            <Section title="Feedback">
              <ContactBlock />
            </Section>
          </>
        ),
        changelog: <ChangelogSettings channel={updateChannel} />,
      })}
    </SettingsTabs>
  );
}

/// The chords only — zoom has no control of its own. It scales the whole
/// window on top of the two font sizes above it.
function ZoomRow() {
  const tr = useTranslate();
  const id = useId();
  useShortcutOverrides();
  const hints = (
    [
      ["In", "zoom.in"],
      ["Out", "zoom.out"],
      ["Reset", "zoom.reset"],
    ] as const
  ).filter(([, chord]) => chordFor(chord));
  return (
    <SettingRow
      id={id}
      asGroup
      label="Zoom"
      description={tr("Makes text and everything else larger or smaller.")}
    >
      <span className="flex flex-wrap items-center gap-3 text-ui text-muted-foreground">
        {hints.map(([word, chord]) => (
          <span key={chord} className="flex items-center gap-1.5">
            {tr(word)} <ShortcutKeys ids={[chord]} />
          </span>
        ))}
      </span>
    </SettingRow>
  );
}

/// Which app a filename in the transcript opens in.
///
/// Finder is the default and the fallback, and it *reveals* rather than opens —
/// which is also what the link did before this setting existed, so an
/// uninstalled editor or a launch that fails costs the preference and never the
/// click. The menu offers editors and Finder only: a terminal is in the panel
/// button's list because it can be handed a directory, and handing it one file
/// answers nothing.
///
/// Drawn disabled rather than hidden wherever it cannot apply, since the
/// sentence underneath explains why a list without editors cannot change anything.
function OpenFilesRow() {
  const tr = useTranslate();
  const id = useId();
  const [stored, setStored] = useLocalStorage<string | null>(OPEN_FILE_KEY, null);
  // `null` until the first read lands, so an empty list can still mean "this
  // machine has nothing" rather than "nobody has asked yet".
  const [apps, setApps] = useState<ExternalApp[] | null>(() => {
    const warm = cachedApps();
    return warm.length ? warm : null;
  });

  /// Asks again, on mount and whenever the menu opens — an editor installed
  /// while Carbon was running is otherwise absent until a restart, and the menu
  /// opening is the one moment the list has to be current.
  const refresh = useCallback(() => {
    void load().then(setApps);
  }, []);

  useEffect(refresh, [refresh]);

  const choices = fileOpenerChoices(apps ?? []);
  const pick = pickFileOpener(apps ?? [], stored);
  const editors = choices.filter((app) => app.kind === "editor");

  const unavailable = apps !== null && editors.length === 0
    ? tr("No editor Carbon knows about is installed, so filenames open in {{0}}.", FILE_MANAGER)
    : null;

  return (
    <SettingRow
      id={id}
      label="Open files in"
      description={
        unavailable ??
        tr("Editor for local files. Markdown opens in the panel.")
      }
    >
      {/* Opening the menu re-reads the list — see `refresh`. */}
      <DropdownMenu onOpenChange={(open) => open && refresh()}>
        <DropdownMenuTrigger asChild>
          <Button
            id={id}
            variant="outline"
            size="sm"
            // `apps === null` is the read not having landed. Disabled rather
            // than drawn from a guess, the same bargain the analytics switch
            // makes — either guess is wrong for somebody.
            disabled={apps === null || unavailable !== null}
            className="justify-between font-normal"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              {pick && <AppIcon app={pick} className="size-4" />}
              {/* "None" rather than "Finder" where nothing was detected: off
                  macOS the reveal is some other file manager, and naming
                  Finder there would be a control lying about what it does. */}
              <span className="truncate">{pick?.name ?? tr("None")}</span>
            </span>
            <ChevronDownOutline18 className="size-3 shrink-0 opacity-60" />
          </Button>
        </DropdownMenuTrigger>

        {/* Aligned to the end because the control sits at the page's right
            edge, where a start-aligned menu opens past it.

            Sized to the longest app name, floored at the trigger's own width.
            The default is the other way round — `w-(--radix-…-trigger-width)`
            pins the menu *to* the trigger — which is right for a control that
            fills its row and wrong for one that has shrunk to a single app
            name, where it made the menu narrower than its own items. */}
        <DropdownMenuContent
          align="end"
          className="w-auto min-w-(--radix-dropdown-menu-trigger-width)"
        >
          {choices.map((app, i) => (
            <Fragment key={app.path}>
              {/* An inset dotted rule between the editors and Finder,
                  `PickerMenu`'s own idiom and the same one the panel's split
                  button uses. Finder is a different kind of answer, and a flat
                  list of both reads as one. */}
              {i > 0 && choices[i - 1].kind !== app.kind && (
                <DropdownMenuSeparator className="mx-2 my-1 h-0 border-t border-dotted border-border/80 bg-transparent" />
              )}
              <DropdownMenuItem
                onSelect={() => setStored(app.path)}
                className="cursor-pointer"
              >
                <AppIcon app={app} className="size-4" />
                <span className="flex-1 truncate">{app.name}</span>
                {app.path === pick?.path && <CheckOutline18 className="size-3.5 shrink-0" />}
              </DropdownMenuItem>
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </SettingRow>
  );
}

/// Track and thumb, the way a segmented control reads everywhere: the selected
/// one is a raised card sitting *in* a recessed rail, so the group says "one of
/// these" before any label is read. Shared so every pick on this page has one
/// radius and one rail.
function SegmentedRadio<T extends string>({
  options,
  value,
  onPick,
  labelledBy,
}: {
  options: readonly { id: T; label: string }[];
  value: T;
  onPick: (next: T) => void;
  labelledBy: string;
}) {
  const report = useSettingReport();
  const pick = (next: T) => {
    onPick(next);
    report?.(fixedChoice(next));
  };
  const index = options.findIndex((o) => o.id === value);
  const { refs, onKeyDown } = useRovingGroup(options.length, index, (next) =>
    pick(options[next].id),
  );

  return (
    <div
      role="radiogroup"
      aria-labelledby={labelledBy}
      onKeyDown={onKeyDown}
      className="inline-flex w-fit gap-0.5 rounded-full bg-muted p-0.5"
    >
      {options.map(({ id, label }, i) => (
        <button
          key={id}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={value === id}
          tabIndex={value === id ? 0 : -1}
          onClick={() => pick(id)}
          className={cn(
            "rounded-full px-3 py-1 text-ui",
            "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            "cursor-pointer",
            value === id
              ? "bg-card text-foreground shadow-2xs"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/// Check for updates, and install one that has already downloaded.
///
/// The same answer the menu item gives, in a place a collapsed sidebar cannot
/// take away — `UpdateRow` lives inside `<aside>`, so "Check for Updates…" had
/// nowhere to report to while the sidebar was shut.
///
/// **One button, and its label is the whole state.** Checking, up to date,
/// downloading and ready are four answers to one question, so a sentence under
/// the row would say a second time what the label already says — and the label
/// is where the reader is looking, having just pressed it. The verdicts retire
/// themselves after a few seconds, so the button settles back to the offer.
///
/// It draws whatever the updater is doing rather than only what this button
/// started: a background check that already found something leaves the row
/// offering the restart, which is the more useful of the two answers. A blocked
/// install takes the rail button's treatment exactly — `aria-disabled` and a
/// tooltip, never `disabled`, which fires no pointer events to open one.
function UpdatesRow({
  status,
  manual,
  blocked,
  onCheck,
  onInstall,
}: {
  status: UpdateStatus | null;
  manual: ManualCheck;
  blocked: boolean;
  onCheck: () => void;
  onInstall: () => void;
}) {
  const tr = useTranslate();
  const id = useId();
  const ready = status?.state === "ready";
  const downloading = status?.state === "downloading";

  const label = ready
    ? tr("Restart to update (v{{0}})", status.version)
    : downloading
      ? tr("Downloading{{0}}", status.percent === null ? "…" : ` ${status.percent}%`)
      : manual === "checking"
        ? tr("Checking…")
        : manual === "up_to_date"
          ? tr("Up to date")
          : manual === "failed"
            ? tr("Couldn't check")
            : tr("Check for updates");

  const button = (
    <Button
      id={id}
      data-setting="Check for updates"
      variant="outline"
      size="sm"
      // Only the install has a reason worth a tooltip, so only it gives up
      // `disabled` for the aria form. A download in flight is its own answer,
      // and the hook's in-flight guard would refuse a second check anyway.
      aria-disabled={ready && blocked}
      disabled={!ready && (manual === "checking" || downloading)}
      onClick={() => {
        if (!ready) return onCheck();
        if (!blocked) onInstall();
      }}
      className="aria-disabled:cursor-default aria-disabled:opacity-50"
    >
      {manual === "checking" && !ready && <Spinner className="size-3.5" />}
      {label}
    </Button>
  );

  // The same sentence the sidebar row draws, since this page covers it — a
  // reader who pressed the button here would otherwise get no answer at all.
  return (
    <SettingRow id={id} label="Updates" description={updateFailure(manual)}>
      {ready && blocked ? (
        <Tooltip>
          <TooltipTrigger asChild>{button}</TooltipTrigger>
          <TooltipContent side="top">
            {tr("Waiting for the running turn to finish.")}
          </TooltipContent>
        </Tooltip>
      ) : (
        button
      )}
    </SettingRow>
  );
}

function SoundsRow() {
  const tr = useTranslate();
  const id = useId();
  const [on, setOn] = useLocalStorage(SOUNDS_KEY, true);
  return (
    <SettingRow
      id={id}
      label="Sounds"
      description={tr("Notifications, dictation tones and the sidebar swipe in this window.")}
    >
      <Switch id={id} checked={on} onCheckedChange={setOn} />
    </SettingRow>
  );
}

/// 120 Hz rendering on a ProMotion Mac (Board #850). WebKit reads it when a page
/// loads, so a change takes at the next launch.
function RefreshRateRow() {
  const tr = useTranslate();
  const id = useId();
  const [state, setState] = useState<RefreshRate | null>(null);
  const [failed, setFailed] = useState(false);
  // Only the newest click's answer may land, or a slow first reply would undo a second click.
  const latest = useRef(0);
  const mac = canSetRefreshRate();
  useEffect(() => {
    let live = true;
    void readRefreshRate().then((s) => live && setState(s));
    return () => { live = false; };
  }, []);
  const change = (enabled: boolean) => {
    const call = ++latest.current;
    setFailed(false);
    setState((s) => s && { ...s, enabled });
    setHighRefreshRate(enabled).then(
      (available) => call === latest.current && setState((s) => s && { ...s, available }),
      // The write failed, so show what is stored rather than what was clicked.
      () => readRefreshRate().then((s) => {
        if (call !== latest.current) return;
        setState(s);
        setFailed(true);
      }),
    );
  };
  const available = mac && !!state?.available;
  return (
    <SettingRow
      id={id}
      label="120 Hz rendering"
      description={
        !mac ? tr("Only on the Mac app.")
          : failed ? <span className="text-destructive">{tr("Couldn’t save the setting. Try again.")}</span>
          : state && !state.available ? tr("This version of macOS doesn’t allow it, so Carbon stays at 60 Hz.")
          : tr("Smoother canvas and scrolling on a ProMotion display, but uses more battery. Applies the next time Carbon opens.")
      }
    >
      <Switch id={id} checked={available && state.enabled} disabled={!available} onCheckedChange={change} />
    </SettingRow>
  );
}

/// Whether the Browser view takes a pane of chrome with it. Personalization rather
/// than Integrations: the setting is about what the window does with its own
/// chrome, not about the browser.
function AutoHideRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  const tr = useTranslate();
  const id = useId();

  return (
    <SettingRow
      id={id}
      description={tr("Restore side tabs when you return to Chat")}
      label={label}
    >
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </SettingRow>
  );
}

const PANEL_SIDES: { id: PanelSide; label: string }[] = [
  { id: "left", get label() { return translate("Left"); } },
  { id: "right", get label() { return translate("Right"); } },
];

function PanelSideRow({
  value,
  onChange,
}: {
  value: PanelSide;
  onChange: (next: PanelSide) => void;
}) {
  const tr = useTranslate();
  const id = useId();
  useShortcutOverrides();

  return (
    <SettingRow
      id={id}
      asGroup
      label="Issue details position"
      description={tr("Where issue details open on the Issues page.")}
    >
      <span className="flex items-center gap-3">
        {/* Gone with the chord, for the Theme row's reason. */}
        {chordFor("panel.side") && (
          <span className="flex items-center gap-1.5 text-ui text-muted-foreground">
            {tr("Switch")} <ShortcutKeys ids={["panel.side"]} />
          </span>
        )}
        <SegmentedRadio options={PANEL_SIDES} value={value} onPick={onChange} labelledBy={id} />
      </span>
    </SettingRow>
  );
}

/// The in-app browser's Chromium: downloaded after install rather than shipped,
/// so this is where the reader sees it land, retries a failed fetch, or takes
/// the 300MB back. Nothing to draw in a build without the browser, where the
/// status read fails and stays `null`.
///
/// Remove asks twice in the row, the way the model list does — the file comes
/// back with one press, but only after a download the reader may not want
/// twice on a slow link.
function BrowserRow() {
  const tr = useTranslate();
  const id = useId();
  const status = useChromium();
  const [confirming, setConfirming] = useState(false);
  // Why the last Remove was refused — once CEF has loaded the framework the
  // answer is "quit and reopen", and a button that swallows that looks like
  // one that does nothing.
  const [error, setError] = useState<string | null>(null);

  if (!status) return null;

  return (
    <SettingRow
      id={id}
      label="Browser"
      description={
        error ? (
          <span className="text-destructive">{error}</span>
        ) : confirming ? (
          tr("Chromium will be downloaded again the next time Carbon starts.")
        ) : (
          describeChromium(status)
        )
      }
    >
      {IS_LINUX ? (
        <span className="text-ui text-muted-foreground">{tr("Included with Carbon")}</span>
      ) : chromiumBusy(status) ? (
        status.state === "downloading" ? (
          <span className="text-ui tabular-nums text-muted-foreground">
            {chromiumPercent(status)}%
          </span>
        ) : (
          <Spinner className="size-4 text-muted-foreground" />
        )
      ) : status.state === "ready" ? (
        confirming ? (
          <CancelOrConfirm
            verb="Remove"
            onCancel={() => {
              setConfirming(false);
              setError(null);
            }}
            onConfirm={async () => {
              try {
                await removeChromium();
                setConfirming(false);
                setError(null);
              } catch (e) {
                setError(String(e));
              }
            }}
          />
        ) : (
          <Button id={id} variant="outline" size="sm" onClick={() => setConfirming(true)}>
            {tr("Remove")}
          </Button>
        )
      ) : (
        <Button id={id} variant="outline" size="sm" onClick={() => void downloadChromium()}>
          {status.state === "failed" ? tr("Retry") : tr("Download")}
        </Button>
      )}
    </SettingRow>
  );
}

/// Signs out of everything the in-app browser is signed in to, in every session.
function BrowsingDataRow() {
  const tr = useTranslate();
  const id = useId();
  const status = useChromium();
  const [state, setState] = useState<"idle" | "confirming" | "clearing" | "cleared">("idle");
  const [error, setError] = useState<string | null>(null);

  if (!status) return null;

  const asking = state === "confirming" || state === "clearing";
  return (
    <SettingRow
      id={id}
      label="Browsing data"
      description={
        error ? (
          <span className="text-destructive">{error}</span>
        ) : asking ? (
          tr("This signs you and your agents out of every site and clears history in every session. Downloaded files and saved passwords stay.")
        ) : state === "cleared" ? (
          tr("Browsing data cleared.")
        ) : (
          tr("Sign-ins, site data and history. Sign-ins are shared by every session.")
        )
      }
    >
      {asking ? (
        <CancelOrConfirm
          verb="Clear"
          busy={state === "clearing"}
          onCancel={() => {
            setState("idle");
            setError(null);
          }}
          onConfirm={async () => {
            setState("clearing");
            setError(null);
            try {
              await clearBrowsingData();
              setState("cleared");
            } catch (e) {
              setState("idle");
              setError(String(e));
            }
          }}
        />
      ) : (
        <Button
          id={id}
          variant="outline"
          size="sm"
          onClick={() => {
            setError(null);
            setState("confirming");
          }}
        >
          {tr("Clear")}
        </Button>
      )}
    </SettingRow>
  );
}

/// Feedback goes to public issues so others can find existing reports.
function ContactBlock() {
  const tr = useTranslate();
  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-ui text-muted-foreground">
        {tr("Found a bug or want something? Open an issue on GitHub, or send a PR.")}
      </p>
      <div className="flex items-center gap-1.5">
        <Button variant="secondary" size="sm" onClick={() => void openUrl(ISSUES_URL)}>
          {tr("Open an issue")}
        </Button>
      </div>
    </div>
  );
}

function SupportBlock() {
  const tr = useTranslate();
  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-ui text-muted-foreground">
        {tr("Star the repository to support Carbon.")}
      </p>
      <div className="flex items-center gap-1.5">
        <Button variant="secondary" size="sm" onClick={() => void openUrl(REPO_URL)}>
          <StarOutline18 />
          {tr("Star on GitHub")}
        </Button>
      </div>
    </div>
  );
}

/// A run of rows, optionally under a quiet heading.
///
/// The heading is the exception now that the groups are tabs: the tab's own
/// label already names what is below it, so a heading repeating it is a second
/// copy of one word. What still earns one is a block carrying no label of its
/// own, which is the support and feedback links and nothing else.
///
/// Untitled it is still worth being: the tab panel spaces its groups apart at
/// `gap-7` and this holds rows together at `gap-4`, which is the whole of how a
/// heading ends up nearer what it names than what it follows.
function Section({ title, children }: { title?: string; children: ReactNode }) {
  const tr = useTranslate();
  return (
    <section className="settings-section" data-setting={title}>
      {title && <h2>{tr(title)}</h2>}
      <div className="settings-card settings-rows">{children}</div>
    </section>
  );
}

/// A page whose heading says more than its sidebar label, which sits under a group already naming it.
const TAB_HEADINGS: Partial<Record<SettingsTab, string>> = { workspace: "Organization" };

const TAB_SUBTITLES: Partial<Record<SettingsTab, string>> = {
  integrations: "Services Carbon and your agents can use",
  git: "How the agent commits and handles pull requests",
  reviewRepositories: "Where Carbon reviews pull requests",
  servers: "Run Carbon on your own machine",
  import: "Bring sessions from other coding agents into Carbon",
  workspaceActivity: "What Carbon got done for this organization",
  workspaceAudit: "Who changed what in this organization",
  workspaceCloud: "Defaults for work this organization runs on Cloud",
  workspaceBilling: "Plan, machine minutes, and invoices for this organization",
  workspaceProjects: "Manage projects, setup, snapshots, and environment variables, or create new projects from repositories.",
  agents: "Choose ACP agents for the agent picker, or add your own command.",
  get mcp() { return translate("MCP servers on {{0}}, read from each agent’s config. New sessions pick up changes.", translate(LOCAL_MACHINE)); },
  instructions: "What agents follow in every new thread.",
  reviewAgent: "How Carbon reviews, what it skips, and what it follows",
  get skills() { return translate("Skills on {{0}}, read from each agent’s resources. New sessions pick up changes.", translate(LOCAL_MACHINE)); },
  composer:
    "The buttons that rise out of the composer's top edge on hover. Each sends its prompt as if you had typed it.",
};

/// Bodies are switched, not hidden, unlike the right panel's. There is no
/// scroll position or expensive render to preserve here, and mounting them all
/// would have the external-app scan run on every open whichever tab the reader
/// wanted. App owns the pick so section visits also belong to navigation history.
function ImportProgress() {
  const tr = useTranslate();
  const job = useImportProgress();
  return job && !job.done ? <span role="status" className="mr-3 text-xs text-muted-foreground">{tr("Importing threads ·")} {job.imported}/{job.total}</span> : null;
}

function SettingsTabs({
  tab,
  subpage,
  onTabChange: setTab,
  onClose,
  rail,
  navigation,
  collapsed = false,
  fullscreen,
  children,
}: {
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onClose: () => void;
  rail: ReactNode;
  navigation: ReactNode;
  collapsed?: boolean;
  fullscreen: boolean;
  /// A page inside the tab, drawn under its own heading in place of the tab's.
  subpage?: { key: string; heading: ReactNode; leave: () => void };
  children: (goTo: (tab: SettingsTab) => void, target?: string) => Record<SettingsTab, ReactNode>;
}) {
  const tr = useTranslate();
  const id = useId();
  // State rather than a ref, since a portal needs the node during render and a
  // ref holds nothing on the first one.
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  const current = SETTINGS_TABS.find(t => t.id === tab)!;
  const scroll = useRef<HTMLDivElement>(null);
  const [jump, setJump] = useState<{ tab: SettingsTab; row?: string } | null>(null);
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [tab, subpage?.key]);
  useLayoutEffect(() => {
    if (!jump) return;
    if (jump.tab !== tab) {
      setJump(null);
      return;
    }
    const root = scroll.current!;
    const heading = root.querySelector("h1")!;
    const done = () => setJump(null);
    const reveal = () => {
      const row = Array.from(root.querySelectorAll<HTMLElement>("[data-setting]"))
        .find(node => (node.dataset.setting === jump.row || (jump.row && node.dataset.setting === tr(jump.row))) && !node.matches(":disabled"))
        // A row drawn only once it is connected: its section is where it would be.
        ?? Array.from(root.querySelectorAll<HTMLElement>("[data-setting-rows]"))
          .find(node => node.dataset.settingRows!.split("|").includes(jump.row!));
      if (!row) return false;
      const needsTabIndex = !row.matches("button, input, [tabindex]");
      if (needsTabIndex) row.tabIndex = -1;
      row.dataset.revealed = "";
      row.addEventListener("blur", () => {
        delete row.dataset.revealed;
        if (needsTabIndex) row.removeAttribute("tabindex");
      }, { once: true });
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: row.offsetHeight > root.clientHeight ? "start" : "center" });
      done();
      return true;
    };
    // A destination can load after the page. Stop following it if the reader moves on.
    let pending: MutationObserver | undefined;
    const frame = requestAnimationFrame(() => {
      if (jump.row && reveal()) return;
      root.scrollTop = 0;
      heading.focus({ preventScroll: true });
      if (!jump.row) return done();
      heading.addEventListener("blur", done, { once: true });
      pending = new MutationObserver(() => {
        if (document.activeElement === heading) reveal();
      });
      pending.observe(root, { subtree: true, childList: true, attributeFilter: ["disabled"] });
    });
    return () => {
      cancelAnimationFrame(frame);
      pending?.disconnect();
      heading.removeEventListener("blur", done);
    };
  }, [jump, tab, tr]);
  // On the document, so Escape leaves from wherever focus is, body included.
  // Anything inside that answers Escape itself — a menu, the chord recorder,
  // an inline name field — marks the event handled first, and keeps it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <AppShell
      rail={rail}
      sidebarMode={collapsed ? "hidden" : "docked"}
      header={
        <WindowToolbar fullscreen={fullscreen}>
          <div className="flex shrink-0 items-center">{navigation}</div>
          <span aria-hidden className="h-4 w-px shrink-0 bg-hairline" />
          <span className="truncate text-ui text-muted-foreground">{tr("Settings")}</span>
          <div className="ml-auto flex shrink-0 items-center">
            <ImportProgress />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("Close Settings")}
                  onClick={onClose}
                  className="opacity-80 transition-opacity hover:opacity-100 active:not-aria-[haspopup]:translate-y-0"
                >
                  <XmarkOutline18 className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {tr("Close Settings")}
                <Kbd>Esc</Kbd>
              </TooltipContent>
            </Tooltip>
          </div>
        </WindowToolbar>
      }
      sidebar={
        <SettingsNavigation tab={tab} onTabChange={setTab} panelId={id} focusOnMount={!collapsed}
          onResult={(tab, row) => { subpage?.leave(); setTab(tab); setJump({ tab, row }); }} />
      }
      footer={null}
    >
      <DropdownMenuClass.Provider value="workspace-menu">
        <div ref={scroll} className="settings-scroll">
          <div className="settings-page" data-page={tab}>
            <header className="settings-heading">
              {subpage ? subpage.heading : <>
                <div className="flex flex-wrap items-center gap-2">
                  <h1 tabIndex={-1}>{tr(TAB_HEADINGS[tab] ?? current.label)}</h1>
                  <div ref={setSlot} className="contents" />
                </div>
                {TAB_SUBTITLES[tab] && <p className="text-ui text-muted-foreground">{tr(TAB_SUBTITLES[tab])}</p>}
              </>}
            </header>
            <div role="tabpanel" id={`${id}-panel`}
              aria-label={collapsed ? tr(current.label) : undefined}
              aria-labelledby={collapsed ? undefined : `${id}-${tab}`}
              className="settings-body text-ui">
              <SettingsHeaderSlot.Provider value={slot}>
                {children(setTab, jump?.tab === tab ? jump.row : undefined)[tab]}
              </SettingsHeaderSlot.Provider>
            </div>
          </div>
        </div>
      </DropdownMenuClass.Provider>
    </AppShell>
  );
}
