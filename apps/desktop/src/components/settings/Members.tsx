import { useTranslate, dateFormatter, displayLocale } from "@/lib/i18n";
import { useState } from "react";
import { ArrowDown, ArrowUp, Ellipsis, RefreshCw, Search } from "lucide-react";
import { Dialog as Primitive } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu, DropdownMenuClass, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input, inputClassName } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { profileColor, profileInitials } from "@/lib/profileAvatar";
import { loadOverview, request, selectWorkspace, type Overview, type Workspace } from "@/lib/workspaceCloud";
import SettingsHeaderAction from "./headerAction";

type Member = Workspace["members"][number];
const roles = ["Member", "Admin", "Owner"];
const filters = ["All roles", ...roles].map(label => ({ label, value: label }));
const columns = ["Name", "Email", "Status", "Joined"] as const;
type Column = typeof columns[number];
const roleOf = (m: Member) => m.owner ? "Owner" : m.role === "admin" ? "Admin" : "Member";
const minutes = (m: Member) => Math.ceil((m.used ?? 0) / 60).toLocaleString(displayLocale("en-US"));
const month = dateFormatter("en-US", { month: "short", year: "numeric" });

function MemberMenu({ member, owner, canEdit, onRole, onLimit, onRemove }: {
  member: Member; owner: boolean; canEdit: boolean; onRole: (role: string) => void; onLimit: () => void; onRemove: () => void;
}) {
  const tr = useTranslate();
  const role = roleOf(member);
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button variant="ghost" size="icon-sm" aria-label={(tr("Actions for") + " ") + member.name}
        className="text-muted-foreground hover:text-foreground aria-expanded:bg-transparent"><Ellipsis /></Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="member-menu w-48" collisionPadding={8}>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger className="h-7 px-2 text-ui">{tr("Set role")}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="member-menu w-36" alignOffset={-4} collisionPadding={8}>
          <DropdownMenuRadioGroup value={role} onValueChange={value => {
            if (value !== role) onRole(value.toLowerCase());
          }}>
            {roles.map(value => <DropdownMenuRadioItem key={value} value={value} className="h-7 pl-2 text-ui"
              disabled={value !== role && (!canEdit || !owner || value === "Owner")}>{value}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      {member.used !== undefined && <DropdownMenuItem className="h-7 px-2 text-ui" disabled={!canEdit} onSelect={onLimit}>
        {tr("Set monthly limit…")}
      </DropdownMenuItem>}
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" className="min-h-7 px-2 text-ui" disabled={!canEdit} onSelect={onRemove}>
        {tr("Remove from organization")}
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}

/// What a member used of their Cloud limit this month, for the owner and admins.
function CloudTime({ member }: { member: Member }) {
  const tr = useTranslate();
  const used = minutes(member);
  return <>{member.limit ? tr("{{0}} of {{1}} min", used, member.limit.toLocaleString(displayLocale("en-US"))) : tr("{{0}} min", used)}</>;
}

function LimitDialog({ member, hosted, workspace, refresh, close }: {
  member: Member; hosted: boolean; workspace: string; refresh: () => Promise<void>; close: () => void;
}) {
  const tr = useTranslate();
  const [value, setValue] = useState(member.limit ? String(member.limit) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const name = member.name || member.email;
  async function submit() {
    if (busy) return;
    const text = value.trim();
    const limit = text ? Number(text) : null;
    if (limit !== null && !(Number.isSafeInteger(limit) && limit >= 1 && limit <= 1_000_000)) {
      return setError(tr("Enter a limit from 1 to 1,000,000 minutes."));
    }
    setBusy(true);
    setError("");
    try {
      await request(hosted ? "members/limit" : "memberLimit", { workspace, member: member.id, minutes: limit });
      await refresh();
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : tr("Couldn’t set the limit."));
      setBusy(false);
    }
  }
  return <Dialog open onOpenChange={show => { if (!show && !busy) close(); }}>
    <DialogContent className="w-[calc(100%-32px)] max-w-sm rounded-xl pb-4 motion-reduce:animate-none" dismissible={!busy} showClose={!busy}>
      <DialogHeader className="gap-2">
        <DialogTitle className="pr-6 text-sm">{tr("Monthly Cloud limit")}</DialogTitle>
        <DialogDescription className="leading-tight wrap-anywhere">
          {tr("{{0}} has used {{1}} machine minutes this month. Leave this empty for no limit.", name, minutes(member))}
        </DialogDescription>
      </DialogHeader>
      <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <label className="grid gap-1.5 text-ui leading-[18px]">{tr("Minutes per month")}
          <Input autoFocus inputMode="numeric" disabled={busy} placeholder={tr("No limit")} value={value}
            onChange={event => { setValue(event.target.value); setError(""); }} />
        </label>
        {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" className="text-xs text-muted-foreground" variant="ghost" size="sm" disabled={busy} onClick={close}>{tr("Cancel")}</Button>
          <Button type="submit" className="text-xs" size="sm" disabled={busy}>{busy ? tr("Saving…") : tr("Save")}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

type Code = { email: string; code: string };

function Invite({ workspace, hosted, refresh }: { workspace: string; hosted: boolean; refresh: () => Promise<void> }) {
  const tr = useTranslate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [emails, setEmails] = useState("");
  const [codes, setCodes] = useState<Code[]>([]);
  const [error, setError] = useState("");
  async function submit() {
    if (busy) return;
    const addresses = [...new Set(emails.trim().toLowerCase().split(/[,\s]+/).filter(Boolean))];
    if ((hosted && !addresses.length) || addresses.length > 25 || (emails.trim() && !addresses.length) ||
      addresses.some(email => !/^[^@]+@[^@]+\.[^@]+$/.test(email))) {
      setError(tr("Enter up to 25 valid email addresses."));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const data = { workspace, emails: addresses.join(",") };
      if (hosted) {
        const { failed } = await request<{ failed: string[] }>("members/invite", data);
        setEmails(failed.join("\n"));
        if (failed.length) setError(tr("Couldn’t send to the remaining addresses. Try again."));
        else setOpen(false);
      } else {
        const result = await request<{ codes?: Code[]; code: string }>("invite", data);
        setCodes(result.codes ?? [{ email: "", code: result.code }]);
      }
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : tr("Couldn’t create invitations."));
    } finally { setBusy(false); }
  }
  return <Dialog open={open} onOpenChange={show => {
    if (busy) return;
    if (show) { setEmails(""); setCodes([]); setError(""); }
    setOpen(show);
  }}>
    <Primitive.Trigger asChild>
      <Button data-setting="Invitations" className="ml-auto text-ui" variant="outline">{tr("Invite")}</Button>
    </Primitive.Trigger>
    <DialogContent className="member-invite max-h-[90dvh] w-[calc(100%-32px)] max-w-md overflow-y-auto rounded-xl pb-4 motion-reduce:animate-none"
      dismissible={!busy} showClose={!busy}>
      <DialogHeader className="gap-2">
        <DialogTitle className="pr-6 text-sm">{tr("Invite members")}</DialogTitle>
        <DialogDescription className="leading-tight">{hosted ?
          tr("Each address gets an invitation email, paste a list separated by commas or new lines") :
          codes.length ? tr("Share each code privately. It works once and expires in 24 hours.") :
          tr("Separate addresses with commas or new lines. Leave blank for a single unrestricted invite code.")}</DialogDescription>
      </DialogHeader>
      {codes.length ? <>
        {codes.map(({ email, code }) => <label key={code} className="grid gap-1 text-ui">{email || tr("Invite code")}
          <Input readOnly value={code} onFocus={e => e.target.select()} /></label>)}
        <Button size="sm" className="justify-self-end" onClick={() => setOpen(false)}>{tr("Done")}</Button>
      </> : <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <label className="grid gap-1.5 text-ui leading-[18px]">{tr("Emails")}
          <textarea className={inputClassName + " h-[78px]! resize-none rounded-md! text-ui! focus-visible:ring-0!"}
            autoFocus autoCapitalize="none" spellCheck={false} required={hosted} disabled={busy} maxLength={4000}
            placeholder={"teammate@example.com\nanother@example.com"} value={emails}
            onChange={e => { setEmails(e.target.value); setError(""); }} />
        </label>
        {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" className="text-xs text-muted-foreground" variant="ghost" size="sm" disabled={busy}
            onClick={() => setOpen(false)}>{tr("Cancel")}</Button>
          <Button type="submit" className="bg-[#4668f6] px-2 text-xs text-white hover:bg-[#395aec]" size="sm" disabled={busy}>
            {busy ? tr("Inviting…") : hosted ? tr("Invite") : tr("Create codes")}
          </Button>
        </div>
      </form>}
    </DialogContent>
  </Dialog>;
}

export default function Members({ w, overview, embedded = false }: { w: Workspace; overview: Overview; embedded?: boolean }) {
  const tr = useTranslate();
  const [query, setQuery] = useState("");
  const [role, setRole] = useState("All roles");
  const [sort, setSort] = useState<Column>("Status");
  const [descending, setDescending] = useState(false);
  const [remove, setRemove] = useState<Member>();
  const [limiting, setLimiting] = useState<Member>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const admin = w.owner || w.admin;
  const timed = w.members.some(m => m.used !== undefined);
  const width = timed ? 6 : 5;
  const readOnly = !!overview.sandbox || (!!overview.hosted && (!overview.hosted.membership || !w.plan));
  const search = query.trim().toLowerCase();
  const matches = (name: string) => name.toLowerCase().includes(search);
  const people = w.members.filter(m => (role === "All roles" || roleOf(m) === role) && matches(m.name + " " + m.email));
  people.sort((a, b) => {
    const order = sort === "Joined" ? (a.joined ?? 0) - (b.joined ?? 0) :
      sort === "Email" ? a.email.localeCompare(b.email) :
      sort === "Status" ? roles.indexOf(roleOf(b)) - roles.indexOf(roleOf(a)) : a.name.localeCompare(b.name);
    return descending ? -order : order;
  });
  const invites = admin && role === "All roles" ? (w.invites ?? []).filter(i => matches(i.email || "Invitation link")) : [];

  async function refresh() {
    try { await loadOverview(); }
    catch { setError(tr("Couldn’t refresh members. Refresh the workspace to see the latest changes.")); }
  }
  async function change(action: "role" | "remove" | "revoke" | "refresh", data = {}) {
    setBusy(true);
    setError("");
    try {
      if (action !== "refresh") await request((overview.hosted ? "members/" : "") + action, { workspace: w.id, ...data });
      else if (!readOnly && !overview.hosted && w.owner) await request("sync", { workspace: w.id });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : tr("Couldn’t update members."));
    } finally { setBusy(false); }
  }

  return <fieldset disabled={busy} className="members min-w-0 text-ui" data-setting="Members">
    {!embedded && <SettingsHeaderAction>
      {overview.workspaces.length > 1 && <SelectField label={tr("Workspace")} value={w.id} disabled={busy} className="max-w-60" size="sm"
        onChange={selectWorkspace} options={overview.workspaces.map(item => ({ value: item.id, label: item.name }))} />}
      <Button className="members-refresh" size="icon-xs" variant="ghost" aria-label={tr("Refresh workspace")} disabled={busy}
        onClick={() => change("refresh")}><RefreshCw className={busy ? "animate-spin" : ""} /></Button>
    </SettingsHeaderAction>}
    <div className="member-toolbar mb-5 flex flex-wrap items-center gap-1.5">
      <label className="relative min-w-0 flex-1 basis-40">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground/60" />
        <Input type="search" value={query} className="rounded-md pl-8 placeholder:text-muted-foreground/60" aria-label={tr("Search members")}
          placeholder={tr("Search by name or email")} onChange={event => setQuery(event.target.value)} />
      </label>
      <SelectField label={tr("Filter roles")} className="w-28 text-ui" value={role} onChange={setRole} options={filters} />
      {admin && (readOnly ? <Button data-setting="Invitations" className="ml-auto text-ui" variant="outline" aria-label={tr("Invite members")} disabled>{tr("Invite")}</Button> :
        <Invite workspace={w.id} hosted={!!overview.hosted} refresh={refresh} />)}
    </div>
    {readOnly && <p className="mb-3 text-muted-foreground">{overview.hosted?.membership && !w.plan ?
      tr("An active plan is required to manage members.") : tr("Membership and roles are read-only in this beta.")}</p>}
    {error && <p role="alert" className="mb-3 text-destructive">{error}</p>}
    <DropdownMenuClass.Provider value={undefined}>
      <table data-timed={timed || undefined} className="member-table w-full table-fixed text-left text-xs text-muted-foreground" aria-label={tr("Members")}>
        <thead><tr>
          {columns.map(column => <th key={column} scope="col" aria-sort={sort === column ? descending ? "descending" : "ascending" : undefined}>
            <button type="button" className="flex h-8 cursor-pointer items-center gap-0.5 hover:text-foreground" onClick={() => {
              setDescending(sort === column && !descending);
              setSort(column);
            }}>{column}{sort === column && (descending ? <ArrowDown className="size-3 text-foreground" /> : <ArrowUp className="size-3 text-foreground" />)}</button>
          </th>)}
          {timed && <th scope="col">{tr("Cloud this month")}</th>}
          <th aria-label={tr("Actions")} />
        </tr></thead>
        {!!people.length && <tbody>
          <tr><th colSpan={width} scope="rowgroup"><div className="member-band">{tr("Active")} <span>{people.length}</span></div></th></tr>
          {people.map(m => <tr key={m.id} className="member-row">
            <td><div className="flex items-center gap-2.5 text-ui text-foreground">
              <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-md text-white"
                style={{ backgroundColor: `color-mix(in oklab, ${profileColor(m.name)} 35%, #353337)` }}>{profileInitials(m.name || m.email, 1)}</span>
              <span className="truncate" title={m.name}>{m.name || m.email}</span>
            </div></td>
            <td className="truncate select-text" title={m.email}>{m.email}</td>
            <td><span className="member-role" data-role={roleOf(m)}>{roleOf(m)}</span></td>
            <td>{m.joined ? <time dateTime={new Date(m.joined * 1000).toISOString()}>{month(m.joined * 1000)}</time> : "—"}</td>
            {timed && <td className="tabular-nums"><CloudTime member={m} /></td>}
            <td>{admin && <MemberMenu member={m} owner={w.owner}
              canEdit={!readOnly && !m.owner && m.id !== overview.user.id && (w.owner || m.role !== "admin")}
              onRole={role => change("role", { member: m.id, role })} onLimit={() => setLimiting(m)} onRemove={() => setRemove(m)} />}</td>
          </tr>)}
        </tbody>}
        {!!invites.length && <tbody>
          <tr><th colSpan={width} scope="rowgroup"><div className="member-band">{tr("Invited")} <span>{invites.length}</span></div></th></tr>
          {invites.map(i => <tr key={i.id}><td colSpan={width}>
            <div className="flex min-h-12 flex-wrap items-center gap-2">
              <span className="mr-auto truncate text-ui text-foreground">{i.email || tr("Invitation link")}</span>
              <span>{tr("Expires")} {new Date(i.expires * 1000).toLocaleString(displayLocale())}</span>
              {!readOnly && <Button variant="outline" size="xs" onClick={() => change("revoke", { id: i.id })}>{tr("Revoke")}</Button>}
            </div>
          </td></tr>)}
        </tbody>}
      </table>
    </DropdownMenuClass.Provider>
    {!people.length && !invites.length && <p className="py-3 text-muted-foreground" role="status">{w.members.length || search ?
      tr("No matching members.") : tr("The member directory is unavailable for this workspace.")}</p>}
    {limiting && <LimitDialog member={limiting} hosted={!!overview.hosted} workspace={w.id} refresh={refresh} close={() => setLimiting(undefined)} />}
    <AlertDialog open={!!remove} onOpenChange={open => { if (!open) setRemove(undefined); }}>
      <AlertDialogContent className="wrap-anywhere">
        <AlertDialogTitle>{tr("Remove from organization?")}</AlertDialogTitle>
        <AlertDialogDescription>
          {remove?.name} ({remove?.email}{tr(") will lose access to")} {w.name}.
          {overview.hosted && tr(" This also stops their Cloud machines and deletes their API keys, model settings and thread checkpoints for this organization.")}
        </AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel>{tr("Cancel")}</AlertDialogCancel>
          <AlertDialogAction destructive onClick={() => remove && change("remove", { member: remove.id })}>{tr("Remove")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </fieldset>;
}
