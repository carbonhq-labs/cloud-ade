import { useTranslate } from "@/lib/i18n";
import { useState, type FormEvent } from "react";
import { SquareTerminalOutline18 } from "@/components/icons/nucleo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cloudAccountState, cloudProviders, type CloudProvider, type CloudLoginSettings } from "@/lib/cloudAccounts";
import { serverName, useServers } from "@/lib/servers";
import { invoke, LOCAL } from "@/lib/transport";
import type { AgentAccounts, IntegrationsView } from "@/types/events";
import { ConnectionCard, ConnectionCommand, type ConnectionProps } from "./ConnectionCard";

type Props = ConnectionProps & {
  id: CloudProvider;
  initial: string;
  labels: Record<string, string>;
  saveLabel: (key: string, name: string) => void;
};

export default function CloudLoginGuide(props: Props) {
  const tr = useTranslate();
  const servers = useServers().filter((s) => s.status === "connected" && s.url.startsWith("cloud://"));
  const { initial: target, id, labels, saveLabel, ...card } = props;
  const offline = target !== LOCAL && !servers.some((s) => s.id === target);
  const [pending, setPending] = useState<"launch" | "check" | null>(null);
  const [error, setError] = useState("");
  const [launched, setLaunched] = useState(false);
  const [localOnly, setLocalOnly] = useState(false);
  const busy = pending !== null;
  const local = target === LOCAL;
  const provider = cloudProviders[id];
  const machine = serverName(target);
  const transferable = id === "codex" || id === "github";
  const labelKey = `${target}/${id}`;

  async function launch() {
    if (offline || busy) return;
    setPending("launch");
    setError("");
    setLocalOnly(false);
    try {
      if (id === "github") await invoke("run_gh_login", { server: local ? null : target }, LOCAL);
      else if (local) await invoke("open_login_terminal", { harness: id, cwd: "" }, LOCAL);
      else await invoke("run_server_login", { server: target, harness: id }, LOCAL);
      setLaunched(true);
    } catch {
      setError(tr("Couldn’t open Terminal. Check that {{0}} is installed on {{1}}.", provider.name, machine));
    } finally {
      setPending(null);
    }
  }

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (offline || busy) return;
    if (localOnly) return card.done(target);
    const label = String(new FormData(event.currentTarget).get("label") ?? "").trim();
    setPending("check");
    setError("");
    try {
      if (id === "github") {
        if (!await invoke<boolean>("recheck_gh", {}, target)) return setError(tr("Install GitHub CLI on {{0}} first.", machine));
        const view = await invoke<IntegrationsView>("get_integrations", {}, target);
        if (!view.github) return setError(tr("Finish signing in to GitHub on {{0}}, then try again.", machine));
      } else {
        const agents = await invoke<AgentAccounts[]>("agent_accounts", { cwd: "" }, target);
        const agent = agents.find((a) => a.harness === id);
        const state = cloudAccountState(agent);
        if (state === "missing") return setError(tr("Install {{0}} on {{1}} first.", provider.name, machine));
        if (state === "unknown") return setError(tr("Couldn’t check {{0}} on {{1}}. Try again.", provider.name, machine));
        if (state !== "connected") return setError(tr("Finish signing in to {{0}} on {{1}}, then try again.", provider.name, machine));
        if (agent?.accounts.filter((a) => a.state === "logged_in").every((a) => /api key/i.test(a.authType ?? ""))) {
          return setError(tr("An API key is active. Finish the subscription sign-in and try again."));
        }
      }
      const portable = local && transferable && (id !== "codex" ||
        (await invoke<CloudLoginSettings>("cloud_login_settings", {}, LOCAL)).codex);
      saveLabel(labelKey, label);
      if (local && !portable) setLocalOnly(true);
      else card.done(target);
    } catch {
      setError(tr("Couldn’t check sign-in on {{0}}. Try again.", machine));
    } finally {
      setPending(null);
    }
  }

  return (
    <ConnectionCard {...card} id={id} onSubmit={verify} busy={busy} disabled={offline}
      error={offline ? "This machine disconnected. Reconnect or pick another machine." : error}
      action={pending === "check" ? "Checking…" : localOnly ? "Done" : "Verify and connect"}
      description={local && transferable ? tr("Private Cloud tasks can reuse this Mac login when sharing is enabled.")
        : local ? tr("This login stays on your Mac.")
        : tr("This login stays on {{0}}.", machine)}>
      <ConnectionCommand command={local ? provider.command : provider.remote} machine={local ? undefined : machine}>
        <Button type="button" size="sm" variant="secondary" disabled={offline || busy} onClick={launch}>
          <SquareTerminalOutline18 className="size-3.5" />{tr("Run in Terminal")}
        </Button>
      </ConnectionCommand>
      <span className="text-right text-muted-foreground" aria-hidden>2.</span>
      <div className="grid gap-1">
        <p>{tr("Finish signing in")}</p>
        <p className="text-muted-foreground">{provider.step}</p>
        {launched && !localOnly && <p role="status" className="text-xs text-muted-foreground">{tr("Return here to verify when you’re done.")}</p>}
      </div>
      {localOnly ? <p role="status" className="col-start-2">{tr("Signed in on this Mac. This method does not support Cloud sharing.")}</p> :
        <div className="col-start-2 grid gap-1.5">
          <label htmlFor="connection-label">{tr("Label")}</label>
          <Input id="connection-label" name="label" defaultValue={labels[labelKey] ?? ""} maxLength={64} disabled={busy} />
          <p className="text-xs text-muted-foreground">{tr("Optional. Helps you recognize this connection on")} {machine}.</p>
        </div>}
    </ConnectionCard>
  );
}
