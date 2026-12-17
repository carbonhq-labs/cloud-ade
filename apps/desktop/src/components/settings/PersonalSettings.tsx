import { useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { ProviderSettings } from "@/components/cloud/Connections";
import { HostedLogins } from "@/components/cloud/HostedLogins";
import { ProfileEditor } from "@/components/profile/ProfilePage";
import { UserAvatar } from "@/components/profile/ProfileMenu";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { useCloudAccount } from "@/lib/workspaceCloud";
import { useBackdrop, useDiffView, useIntensity, useMarkdownView } from "@/lib/viewPreferences";
import type { UserProfile } from "@/lib/userProfile";
import { CloudApiKeys } from "./CloudApiKeys";
import SettingRow from "./SettingRow";

function Group({ title, children }: { title: string; children: ReactNode }) {
  return <section className="settings-section" data-setting={title}>
    <h2>{title}</h2>
    <div className="settings-card settings-rows">{children}</div>
  </section>;
}

export function Unavailable({ title, items }: { title: string; items: string[] }) {
  return <Group title={title}>
    {items.map(item => <div data-setting={item} key={item} aria-disabled="true"
      className="flex flex-wrap items-center justify-between gap-2 text-ui text-muted-foreground">
      <span>{item}</span><span className="text-xs">Unavailable</span>
    </div>)}
  </Group>;
}

export function PersonalProfile({ profile, onSave }: {
  profile: UserProfile; onSave: (value: UserProfile) => Promise<void>;
}) {
  const { overview } = useCloudAccount(true);
  const [editing, edit] = useState(false);
  const [copied, setCopied] = useState("");
  const user = overview?.user;
  return <>
    <Group title="Profile picture">
      <div data-setting="Name">
        {editing ? <ProfileEditor profile={profile} onCancel={() => edit(false)}
          onSave={async next => { await onSave(next); edit(false); }} /> :
          <div className="flex items-center gap-3">
            <UserAvatar profile={profile} className="size-12" />
            <div className="min-w-0 flex-1 text-ui">
              <p className="truncate font-medium">{profile.name || "Your name"}</p>
              <p className="text-muted-foreground">Shown in Carbon and on your Board.</p>
            </div>
            <Button size="sm" variant="outline" onClick={() => edit(true)}>Edit profile</Button>
          </div>}
      </div>
    </Group>
    {user && <Group title="Cloud account">
      {([["Name", user.name], ["Email", user.email], ["User ID", user.id]] as const).map(([label, value]) => value &&
        <div key={label} data-setting={label} className="flex items-center gap-3 text-ui">
          <span className="mr-auto shrink-0">{label}</span>
          <span className="select-text truncate text-muted-foreground">{value}</span>
          <Button size="sm" variant="ghost" aria-label={"Copy " + label} onClick={async () => {
            try { await navigator.clipboard.writeText(value); setCopied(label); }
            catch { setCopied("failed"); }
          }}>{copied === label ? <Check /> : <Copy />}</Button>
        </div>)}
      {copied === "failed" && <p role="alert">Couldn’t copy. Select the text to copy it manually.</p>}
    </Group>}
  </>;
}

export function DisplaySettings() {
  const [backdrop, setBackdrop] = useBackdrop();
  const [intensity, setIntensity] = useIntensity();
  const [diff, setDiff] = useDiffView();
  const [page, setPage] = useMarkdownView();
  return <>
    <Group title="Dashboard background">
      <SettingRow asGroup id="background-effect" label="Background effect" description="Choose the pattern behind the new task composer.">
        <SelectField roundedMenu label="Background effect" value={backdrop} onChange={setBackdrop}
          options={[{ value: "motion", label: "Animated dots" }, { value: "still", label: "Still dots" }, { value: "off", label: "None" }]} />
      </SettingRow>
      {backdrop !== "off" && <SettingRow id="background-intensity" label="Opacity">
        <input type="range" min="1" max="50" id="background-intensity" value={intensity}
          onChange={event => setIntensity(event.target.valueAsNumber)} />
        <output className="w-10 text-right text-ui text-muted-foreground tabular-nums">{intensity}%</output>
      </SettingRow>}
    </Group>
    <Group title="Files">
      <SettingRow asGroup id="diff-view" label="Diff view" description="Compare changes side by side or in one column.">
        <SelectField roundedMenu label="Diff view" value={diff} onChange={setDiff}
          options={[{ value: "split", label: "Split" }, { value: "unified", label: "Unified" }]} />
      </SettingRow>
      <SettingRow asGroup id="markdown-view" label="Markdown view" description="Choose how Markdown pages open in Spaces.">
        <SelectField roundedMenu label="Markdown view" value={page} onChange={setPage}
          options={[{ value: "rich", label: "Editor" }, { value: "source", label: "Source" }, { value: "preview", label: "Preview" }]} />
      </SettingRow>
    </Group>
  </>;
}

export function CredentialsSettings({ done }: { done: () => void }) {
  const { w, overview } = useCloudAccount(true);
  if (!w || !overview) return null;
  return <>
    {overview.hosted || overview.sandbox ? <Group title="Cloud connections">
      <div className="grid gap-3 text-ui"><HostedLogins overview={overview} workspace={w.id} key={w.id} manage done={done} /></div>
    </Group> : <ProviderSettings />}
    <Unavailable title="Identity providers" items={["Google Cloud", "AWS", "Vault", "Azure", "Turborepo Remote Cache", "Generic OIDC"]} />
  </>;
}

export function ApiSettings() {
  const { w, overview } = useCloudAccount(true);
  if (!w || !overview) return null;
  return <>
    <CloudApiKeys w={w} overview={overview} />
    <Unavailable title="Automation" items={["Service users"]} />
  </>;
}
