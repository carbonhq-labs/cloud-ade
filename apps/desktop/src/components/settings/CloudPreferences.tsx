import { Check, Copy } from "lucide-react";
import SignIn from "@/components/cloud/SignIn";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, TextareaBase } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { managedCloud, request, signOut, useCloudAccount, type Workspace } from "@/lib/workspaceCloud";

type Account = { providers: string[]; sessions: { id: string; current: boolean; created: string; expires: string; device?: string }[] };
type Event = { id: string; action: string; actor: string; created: number };
const date = (seconds: number) => new Date(seconds * 1000).toLocaleString();

export function AccountSettings({ security = false, displayName }: { security?: boolean; displayName?: string }) {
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
    <h2>Sign in</h2>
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
      <span className="select-text truncate text-muted-foreground" title={value}>{value || "Not set"}</span>
      <Button type="button" size="icon-sm" variant="ghost" disabled={!value} aria-label={"Copy " + label} onClick={async () => {
        try { await navigator.clipboard.writeText(value); setCopied(label); }
        catch { setCopied("failed"); }
      }}>{copied === label ? <Check /> : <Copy />}</Button>
    </div>;
  }
  return <fieldset disabled={busy} className="settings-section min-w-0 text-ui" data-setting={security ? "Sign-in methods" : "My account"}>
    <h2>{security ? "Sign-in methods" : "Account"}</h2>
    <div className="settings-card settings-rows">
      {!security && <>
        {detail("Display name", displayName ?? user.name)}
        {user.email && detail("Email", user.email)}
        {detail("User ID", user.id)}
        {copied === "failed" && <p role="alert">Couldn’t copy. Select the text to copy it manually.</p>}
      </>}
      <div className="flex flex-wrap items-center gap-2" data-setting="Log out">
        <span className="mr-auto truncate">{security ? user.email : "Signed in on this device"}</span>
        {account?.providers.map(p => <span className="capitalize text-muted-foreground" key={p}>{p === "credential" ? "Email" : p}</span>)}
        <Button variant="outline" size="sm" onClick={() => update("logout")}>Log out</Button>
      </div>
    </div>
    {status && <p role="status" className="px-4">{status}</p>}
    {account?.providers.includes("credential") && <>
      <h2 className="mt-5">Password</h2>
      <form className="settings-card grid gap-2 p-4" data-setting="Password" onSubmit={e => { e.preventDefault(); void update("change-password", e.currentTarget); }}>
        <Input aria-label="Current password" name="currentPassword" type="password" autoComplete="current-password" required placeholder="Current password" />
        <Input aria-label="New password" name="newPassword" type="password" autoComplete="new-password" minLength={8} required placeholder="New password" />
        <Button size="sm" className="justify-self-end">Change password</Button>
      </form>
    </>}
    {account && <><h2 className="mt-5">Sessions</h2>
      <div data-setting="Sessions" className="settings-card settings-rows">
        {account.sessions.map(s => <div key={s.id} className="flex items-center gap-2">
          <div className="mr-auto min-w-0"><p className="truncate">{s.current ? "This device" : s.device || "Another device"}</p>
            <p className="text-xs text-muted-foreground">Signed in {new Date(s.created).toLocaleString()} · Expires {new Date(s.expires).toLocaleDateString()}</p></div>
          {!s.current && <Button variant="outline" size="sm" onClick={() => update("revoke", undefined, s.id)}>Revoke</Button>}
        </div>)}
        {account.sessions.length > 1 && <div><Button variant="outline" size="sm" onClick={() => update("revoke-other-sessions")}>Log out of other devices</Button></div>}
      </div></>}
  </fieldset>;
}

export function Workflow({ w, change }: { w: Workspace; change: (action: string, data: object) => void }) {
  const flow = w.workflow ?? { prefix: "ISS", states: ["Open", "In progress", "Done"], labels: [] };
  return <form className="settings-section" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const list = (name: string) => String(data.get(name)).split("\n").map(v => v.trim()).filter(Boolean);
    change("workflow", { prefix: data.get("prefix"), states: list("states"), labels: list("labels") });
  }}>
    <h2>Workspace issues</h2>
    <fieldset disabled={!w.owner} className="settings-card settings-rows">
      <label data-setting="Issue prefix" className="flex items-center justify-between">Issue prefix
        <Input name="prefix" required pattern="[a-zA-Z]{1,8}" maxLength={8} className="w-24 uppercase" defaultValue={flow.prefix} /></label>
      {(["states", "labels"] as const).map(key => <label key={key} data-setting={key === "states" ? "Issue states" : "Labels"} className="grid gap-2">
        {key === "states" ? "Issue states" : "Labels"}
        <span className="text-muted-foreground">{key === "states" ? "Enter one state per line. New issues start in the first state." : "Enter one label per line."}</span>
        <TextareaBase name={key} rows={4} className="rounded-xl border border-border bg-background px-3 py-2" defaultValue={flow[key].join("\n")} />
      </label>)}
      <div className="flex items-center gap-2"><span className="mr-auto text-muted-foreground">GitHub and Linear keep their own workflows.</span>
        {w.owner && <Button size="sm">Save</Button>}</div>
    </fieldset>
  </form>;
}

export function Report({ w }: { w: Workspace }) {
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
    <h2>Audit log</h2>
    <div className="settings-card settings-rows">
      <div className="flex gap-2"><Input type="search" aria-label="Filter activity" placeholder="Search recent activity" value={filter} onChange={e => setFilter(e.target.value)} />
        <SelectField label="Member" value={member} onChange={setMember} options={[{ value: "", label: "All members" }, ...w.members.map(m => ({ value: m.id, label: m.name }))]} /></div>
      {!rows.length && <p className="text-muted-foreground">No matching activity.</p>}
      {rows.map(e => <div className="flex flex-wrap items-center justify-between gap-2" key={e.id}>
        <div>{e.action}<p className="text-muted-foreground">{name(e.actor)}</p></div><time className="text-muted-foreground">{date(e.created)}</time>
      </div>)}
    </div>
  </section>;
}
