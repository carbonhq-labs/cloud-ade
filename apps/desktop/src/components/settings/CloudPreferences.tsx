import { useTranslate, displayLocale } from "@/lib/i18n";
import { Check, Copy } from "lucide-react";
import SignIn from "@/components/cloud/SignIn";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { managedCloud, request, signOut, useCloudAccount, type Workspace } from "@/lib/workspaceCloud";

type Account = { providers: string[]; sessions: { id: string; current: boolean; created: string; expires: string; device?: string }[] };
type Event = { id: string; action: string; actor: string; created: number };
const date = (seconds: number) => new Date(seconds * 1000).toLocaleString(displayLocale());

export function AccountSettings({ security = false, displayName }: { security?: boolean; displayName?: string }) {
  const tr = useTranslate();
  const { overview } = useCloudAccount();
  const [copied, setCopied] = useState("");
  const [account, setAccount] = useState<Account>();
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const user = overview?.user;
  const onboarding = !!(overview?.hosted || overview?.sandbox);
  useEffect(() => {
    let current = true;
    if (user && !onboarding) request<Account>("accountDetails", {}).then(data => {
      if (current) setAccount(data);
    }).catch(e => { if (current) setStatus(e.message); });
    return () => { current = false; };
  }, [user?.id, onboarding]);
  if (!user) return managedCloud ? <section className="settings-section text-ui" data-setting="My account">
    <h2>{tr("Sign in")}</h2>
    <div className="settings-card p-4" data-setting="Sign in"><SignIn /></div>
  </section> : null;
  async function update(path: string, form?: HTMLFormElement, revoke?: string) {
    setBusy(true);
    setStatus("");
    try {
      if (path === "logout") return await signOut();
      if (path !== "revoke") await request("api/auth/" + path, form ? Object.fromEntries(new FormData(form)) : {});
      if (path === "change-password") form?.reset();
      setAccount(await request<Account>("accountDetails", { revoke }));
      setStatus(path === "revoke" ? "Session revoked." : path === "change-password" ? "Password changed." : "Signed out of other sessions.");
    } catch (e) { setStatus(String(e)); }
    finally { setBusy(false); }
  }
  function detail(label: string, value: string) {
    return <div data-setting={label} className="flex items-center gap-3">
      <span className="mr-auto shrink-0">{label}</span>
      <span className="select-text truncate text-muted-foreground" title={value}>{value || tr("Not set")}</span>
      <Button type="button" size="icon-sm" variant="ghost" disabled={!value} aria-label={(tr("Copy") + " ") + label} onClick={async () => {
        try { await navigator.clipboard.writeText(value); setCopied(label); }
        catch { setCopied("failed"); }
      }}>{copied === label ? <Check /> : <Copy />}</Button>
    </div>;
  }
  return <fieldset disabled={busy} className="settings-section min-w-0 text-ui" data-setting={security ? "Sign-in methods" : "My account"}>
    <h2>{security ? tr("Sign-in methods") : tr("Account")}</h2>
    <div className="settings-card settings-rows">
      {!security && <>
        {detail("Display name", displayName ?? user.name)}
        {user.email && detail("Email", user.email)}
        {detail("User ID", user.id)}
        {copied === "failed" && <p role="alert">{tr("Couldn’t copy. Select the text to copy it manually.")}</p>}
      </>}
      <div className="flex flex-wrap items-center gap-2" data-setting="Log out">
        <span className="mr-auto truncate">{security ? user.email : tr("Signed in on this device")}</span>
        {account?.providers.map(p => <span className="capitalize text-muted-foreground" key={p}>{p === "credential" ? tr("Email") : p}</span>)}
        <Button variant="outline" size="sm" onClick={() => update("logout")}>{tr("Log out")}</Button>
      </div>
    </div>
    {status && <p role="status" className="px-4">{status}</p>}
    {account?.providers.includes("credential") && <>
      <h2 className="mt-5">{tr("Password")}</h2>
      <form className="settings-card grid gap-2 p-4" data-setting="Password" onSubmit={e => { e.preventDefault(); void update("change-password", e.currentTarget); }}>
        <Input aria-label={tr("Current password")} name="currentPassword" type="password" autoComplete="current-password" required placeholder={tr("Current password")} />
        <Input aria-label={tr("New password")} name="newPassword" type="password" autoComplete="new-password" minLength={8} required placeholder={tr("New password")} />
        <Button size="sm" className="justify-self-end">{tr("Change password")}</Button>
      </form>
    </>}
    {account && <><h2 className="mt-5">{tr("Sessions")}</h2>
      <div data-setting="Sessions" className="settings-card settings-rows">
        {account.sessions.map(s => <div key={s.id} className="flex items-center gap-2">
          <div className="mr-auto min-w-0"><p className="truncate">{s.current ? tr("This device") : s.device || tr("Another device")}</p>
            <p className="text-xs text-muted-foreground">{tr("Signed in")} {new Date(s.created).toLocaleString(displayLocale())} {tr("· Expires")} {new Date(s.expires).toLocaleDateString(displayLocale())}</p></div>
          {!s.current && <Button variant="outline" size="sm" onClick={() => update("revoke", undefined, s.id)}>{tr("Revoke")}</Button>}
        </div>)}
        {account.sessions.length > 1 && <div><Button variant="outline" size="sm" onClick={() => update("revoke-other-sessions")}>{tr("Log out of other devices")}</Button></div>}
      </div></>}
  </fieldset>;
}

export function Workflow({ w, change }: { w: Workspace; change: (action: string, data: object) => void }) {
  const tr = useTranslate();
  const flow = w.workflow ?? { prefix: "ISS", states: ["Open", "In progress", "Done"], labels: [] };
  return <form className="settings-section" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const list = (name: string) => String(data.get(name)).split("\n").map(v => v.trim()).filter(Boolean);
    change("workflow", { prefix: data.get("prefix"), states: list("states"), labels: list("labels") });
  }}>
    <h2>{tr("Workspace issues")}</h2>
    <fieldset disabled={!w.owner} className="settings-card settings-rows">
      <label data-setting="Issue prefix" className="flex items-center justify-between">{tr("Issue prefix")}
        <Input name="prefix" required pattern="[a-zA-Z]{1,8}" maxLength={8} className="w-24 uppercase" defaultValue={flow.prefix} /></label>
      {(["states", "labels"] as const).map(key => <label key={key} data-setting={key === "states" ? "Issue states" : "Labels"} className="grid gap-2">
        {key === "states" ? tr("Issue states") : tr("Labels")}
        <span className="text-muted-foreground">{key === "states" ? tr("Enter one state per line. New issues start in the first state.") : tr("Enter one label per line.")}</span>
        <textarea name={key} rows={4} className="rounded-xl border border-border bg-background px-3 py-2" defaultValue={flow[key].join("\n")} />
      </label>)}
      <div className="flex items-center gap-2"><span className="mr-auto text-muted-foreground">{tr("GitHub and Linear keep their own workflows.")}</span>
        {w.owner && <Button size="sm">{tr("Save")}</Button>}</div>
    </fieldset>
  </form>;
}

export function Report({ w }: { w: Workspace }) {
  const tr = useTranslate();
  const [error, setError] = useState("");
  const [events, setEvents] = useState<Event[]>([]);
  const [filter, setFilter] = useState("");
  const [member, setMember] = useState("");
  useEffect(() => {
    let live = true;
    setError("");
    const loading = request<Event[]>("activity", { workspace: w.id }).then(rows => { if (live) setEvents(rows); });
    loading.catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [w]);
  const name = (id: string) => w.members.find(m => m.id === id)?.name ?? "Former member";
  if (error) return <p role="alert">{error}</p>;
  const rows = events.filter(e => (!member || e.actor === member) && (e.action + " " + name(e.actor)).toLowerCase().includes(filter.toLowerCase()));
  return <section className="settings-section" data-setting="Audit log">
    <h2>{tr("Audit log")}</h2>
    <div className="settings-card settings-rows">
      <div className="flex gap-2"><Input type="search" aria-label={tr("Filter activity")} placeholder={tr("Search recent activity")} value={filter} onChange={e => setFilter(e.target.value)} />
        <SelectField label={tr("Member")} value={member} onChange={setMember} options={[{ value: "", label: tr("All members") }, ...w.members.map(m => ({ value: m.id, label: m.name }))]} /></div>
      {!rows.length && <p className="text-muted-foreground">{tr("No matching activity.")}</p>}
      {rows.map(e => <div className="flex flex-wrap items-center justify-between gap-2" key={e.id}>
        <div>{e.action}<p className="text-muted-foreground">{name(e.actor)}</p></div><time className="text-muted-foreground">{date(e.created)}</time>
      </div>)}
    </div>
  </section>;
}
