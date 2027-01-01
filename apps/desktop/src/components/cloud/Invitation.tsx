import { useTranslate } from "@/lib/i18n";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { invoke, listen, LOCAL } from "@/lib/transport";
import { localOnlyBuild, advanceSignup, loadOverview, managedCloud, request, selectWorkspace, signOut, useCloudAccount } from "@/lib/workspaceCloud";
import SignIn from "./SignIn";

export function useOpenedInvite() {
  const [code, setCode] = useState("");
  useEffect(() => {
    if (localOnlyBuild || !("__TAURI_INTERNALS__" in window)) return;
    let live = true;
    const take = async () => {
      if (!live) return;
      const link = await invoke<string | null>("take_opened_invite", {}, LOCAL);
      if (typeof link === "string" && link) setCode(link);
    };
    const stop = listen("invitation_opened", take);
    void stop.then(take);
    return () => { live = false; void stop.then(unlisten => unlisten()); };
  }, []);
  return { code, close: () => setCode("") };
}

export default function Invitation({ code, close }: { code: string; close: () => void }) {
  const tr = useTranslate();
  const { overview } = useCloudAccount(true);
  if (overview?.hosted?.membership) {
    return <ReviewInvitation key={code + overview.user.id} code={code} email={overview.user.email} close={close} />;
  }
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="max-h-[90dvh] overflow-auto">
      <DialogTitle>{tr("Organization invitation")}</DialogTitle>
      {!managedCloud || overview ?
        <DialogDescription>{tr("Open this invitation in a version of Carbon connected to a hosted service that supports invitations.")}</DialogDescription> :
        <><DialogDescription>{tr("Sign in with the email address that received this invitation.")}</DialogDescription><SignIn /></>}
    </DialogContent>
  </Dialog>;
}

export function ReviewInvitation({ code, email, close }: { code: string; email?: string; close: () => void }) {
  const tr = useTranslate();
  const [name, setName] = useState("");
  const [joined, setJoined] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    request<{ name: string }>("members/inspect", { code }).then(
      result => { if (live) setName(result.name); },
      reason => { if (live) setError(reason.message); },
    );
    return () => { live = false; };
  }, [code]);
  async function join() {
    setBusy(true);
    try {
      const id = joined || (await request<{ id: string }>("members/join", { code })).id;
      setJoined(id);
      await loadOverview();
      selectWorkspace(id);
      advanceSignup("setup");
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : tr("Couldn’t join the organization."));
    } finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent dismissible={!busy} showClose={!busy} className="wrap-anywhere">
      <DialogTitle className="pr-6">{joined ? (tr("Joined") + " ") + name : name ? (tr("Join") + " ") + name + "?" : tr("Organization invitation")}</DialogTitle>
      <DialogDescription>{name || error ? (tr("Signed in as") + " ") + email : tr("Checking invitation…")}</DialogDescription>
      {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={busy} onClick={close}>{tr("Cancel")}</Button>
        {name ? <Button size="sm" disabled={busy} onClick={join}>{joined ? tr("Refresh") : tr("Join organization")}</Button> :
          error && <Button size="sm" onClick={() => void signOut().catch(reason => setError(reason.message))}>{tr("Switch account")}</Button>}
      </div>
    </DialogContent>
  </Dialog>;
}
