import { translate, useTranslate } from "@/lib/i18n";
import { useState, type ReactNode } from "react";
import { ProfileEditor } from "@/components/profile/ProfilePage";
import { UserAvatar } from "@/components/profile/ProfileMenu";
import { Button } from "@/components/ui/button";
import type { UserProfile } from "@/lib/userProfile";

function Group({ title, children }: { title: string; children: ReactNode }) {
  return <section className="settings-section" data-setting={title}>
    <h2>{translate(title)}</h2>
    <div className="settings-card settings-rows">{children}</div>
  </section>;
}

export function Unavailable({ title, items }: { title: string; items: string[] }) {
  const tr = useTranslate();
  return <Group title={title}>
    {items.map(item => <div data-setting={item} key={item} aria-disabled="true"
      className="flex flex-wrap items-center justify-between gap-2 text-ui text-muted-foreground">
      <span>{item}</span><span className="text-xs">{tr("Unavailable")}</span>
    </div>)}
  </Group>;
}

export function PersonalProfile({ profile, onSave }: {
  profile: UserProfile; onSave: (value: UserProfile) => Promise<void>;
}) {
  const tr = useTranslate();
  const [editing, edit] = useState(false);
  return (
    <Group title="Profile picture">
      <div data-setting="Name">
        {editing ? <ProfileEditor profile={profile} onCancel={() => edit(false)}
          onSave={async next => { await onSave(next); edit(false); }} /> :
          <div className="flex items-center gap-3">
            <UserAvatar profile={profile} className="size-12" />
            <div className="min-w-0 flex-1 text-ui">
              <p className="truncate font-medium">{profile.name || tr("Your name")}</p>
              <p className="text-muted-foreground">{tr("Shown in Carbon.")}</p>
            </div>
            <Button size="sm" variant="outline" onClick={() => edit(true)}>{tr("Edit profile")}</Button>
          </div>}
      </div>
    </Group>
  );
}
