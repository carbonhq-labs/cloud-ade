import { useTranslate } from "@/lib/i18n";
import { useState } from "react";
import { ChevronDown, Cloud, Laptop, Server } from "lucide-react";

import AgentIcon from "@/components/AgentIcon";
import { AGENT_NAMES } from "@/components/settings/agentConfig";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useAgentAvailability } from "@/hooks/useAgentAvailability";
import { useBoardOverview } from "@/hooks/useBoard";
import { referenceMarkdown } from "@/lib/board/context";
import { acpLabel } from "@/lib/acpAgents";
import { useEnabledAgents } from "@/hooks/useEnabledAgents";
import type { ActOnAtom } from "@/hooks/useAtoms";
import { awake, createCloudAtom } from "@/lib/atomMoves";
import { atomTerms } from "@/lib/cloudThreads";
import { useCloudAccount } from "@/lib/workspaceCloud";
import { LOCAL } from "@/lib/transport";
import type { Harness, SessionIndexItem } from "@/types/events";
import AtomAppearance from "./AtomAppearance";
import NewAtomBoardStep from "./NewAtomBoardStep";
import { cloudPlace, useAtomMachines } from "./useAtomMove";
import { boardStep, followsToSave, hasBoardStep, identityNotice, NEW_FOLLOW_MODE, pickedIn, type NewFollow } from "./newAtomFollows";

const CLOUD = "cloud";

/** New Atom: name, look, machine and agent, then the Board channels it follows while Board is on. */
export default function NewAtomDialog({ act, harness, agents: localAgents, onClose, onCreated, source }: {
  act: ActOnAtom;
  source?: Pick<SessionIndexItem, "title" | "sessionId" | "projectPath">;
  harness: Harness;
  agents: Harness[];
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const tr = useTranslate();
  const { overview: account, w } = useCloudAccount(true);
  const { machines, cloud: offersCloud, workspace } = useAtomMachines();
  const [place, setPlace] = useState<string>(LOCAL);
  // The original thread stays on its machine, which one on Cloud could not read.
  const places = [
    ...machines.map(m => ({ ...m, Icon: m.id === LOCAL ? Laptop : Server })),
    ...(offersCloud && !source ? [{ id: CLOUD, name: "Cloud", Icon: Cloud, disabled: false, wake: undefined, note: null }] : []),
  ];
  const chosen = places.find(p => p.id === place) ?? places[0];
  const onCloud = chosen.id === CLOUD;
  const server = onCloud ? LOCAL : chosen.id;
  const availability = useAgentAvailability(server);
  const remoteAgents = useEnabledAgents(server);
  const agents = onCloud ? localAgents.filter(h => account?.agents[h]) : server === LOCAL ? localAgents : remoteAgents;
  const missing = (h: Harness) => !onCloud && !!availability?.some((a) => a.harness === h && !a.available);
  const [name, setName] = useState(source?.title ?? "");
  const [created, setCreated] = useState<string>();
  const [look, setLook] = useState("carbon-blue");
  const [pick, setPick] = useState(harness);
  const agent = agents.includes(pick) && !missing(pick) ? pick : agents.find(h => !missing(h));
  const agentName = (h: Harness) => AGENT_NAMES[h] ?? acpLabel(h, server);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [onBoardStep, setOnBoardStep] = useState(false);
  const [channels, setChannels] = useState<string[]>([]);
  const [mode, setMode] = useState(NEW_FOLLOW_MODE);
  // The channel the server will give this name, asked on Next since the name can change until then.
  const [own, setOwn] = useState<string | null>(null);
  const overview = useBoardOverview();
  const step = boardStep(overview.data, overview.error, own);
  // Board's answer decides whether step one ends in Next or Create, so it waits for one.
  // Board is This Mac's alone.
  const here = chosen.id === LOCAL;
  const boardOn = here && hasBoardStep(overview.data);
  const settled = !here || overview.data !== undefined || !overview.loading;
  const terms = onCloud && agent ? atomTerms(account, w, agent) : null;
  const blocked = onCloud && !agent ? "Connect an agent in Settings → Models to use it on Cloud." : typeof terms === "string" ? terms : null;
  const notice = blocked ?? (onBoardStep || !here ? null : identityNotice(overview.data, overview.error));
  const ready = Boolean(name.trim() && agent && !blocked);
  const picked = pickedIn(step, channels);
  const follows = followsToSave(channels, mode, step);
  const create = async (follows: NewFollow[]) => {
    if ((!created && !ready) || busy) return;
    let id = created;
    setBusy(true);
    setError("");
    try {
      if (onCloud && agent) {
        const { terms } = await cloudPlace(workspace, agent);
        const session = crypto.randomUUID();
        void createCloudAtom(session, { name: name.trim(), look, harness: agent }, terms, onCreated);
        return onCreated(session);
      }
      if (!id) await awake(server);
      id ??= await act<string>("atom_create", { name: name.trim(), look, harness: agent, follows }, server);
      if (source) {
        await act("atom_write_memory", {
          id, path: `memory/${new Date().toISOString().slice(0, 10)}-source-thread.md`, expected: null,
          text: `# Source thread

${referenceMarkdown({ kind: "session", id: source.sessionId, title: source.title })} in ${JSON.stringify(source.projectPath)}.

Read the original conversation for context with \`carbon session read ${source.sessionId}\`.
`,
        }, server);
      }
      onCreated(id);
    } catch (e) {
      setCreated(id);
      setError(String(e));
      setBusy(false);
    }
  };
  const next = async () => {
    setBusy(true);
    setError("");
    // A server from before this command answers unknown command; the server still drops that pick on adoption.
    setOwn(await act<string | null>("atom_own_channel", { name: name.trim() }).catch(() => null));
    setBusy(false);
    setOnBoardStep(true);
  };
  if (created) return (
    <Dialog open onOpenChange={open => !open && !busy && onClose()}>
      <DialogContent aria-describedby={undefined} className="max-w-sm" dismissible={!busy} showClose={!busy}>
        <DialogTitle>{tr("Save thread context")}</DialogTitle>
        <p className="text-ui">{tr("The Atom was created. Its link to the original thread could not be saved.")}</p>
        <p role="alert" className="text-ui text-destructive">{error}</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={() => onCreated(created)}>{tr("Open Atom")}</Button>
          <Button disabled={busy} onClick={() => void create([])}>{tr("Retry")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent aria-describedby={undefined} className="max-h-[90dvh] max-w-sm overflow-y-auto" dismissible={!busy} showClose={!busy}>
        <DialogTitle>{onBoardStep ? tr("Board channels") : source ? tr("Transform into Atom") : tr("New Atom")}</DialogTitle>
        <form className="grid gap-4" onSubmit={event => {
          event.preventDefault();
          if (onBoardStep) {
            if (follows.length) void create(follows);
          } else if (ready && settled && !busy) {
            if (boardOn) void next();
            else void create([]);
          }
        }}>
          {onBoardStep ? (
            <fieldset disabled={busy} className="grid min-w-0 gap-4">
              <NewAtomBoardStep organization={overview.data?.organization?.name} step={step} picked={picked} mode={mode} onPick={setChannels} onMode={setMode} />
            </fieldset>
          ) : (
            <fieldset disabled={busy} className="grid min-w-0 gap-4">
              <AtomAppearance look={look} onChange={setLook}>
                <Input required autoFocus aria-label={tr("Atom name")} placeholder={tr("Name your Atom")} className="text-center"
                  value={name} onChange={event => setName(event.target.value)} />
              </AtomAppearance>
              {places.length > 1 && <div className="flex items-center justify-between gap-2">
                <span className="text-ui font-medium">{tr("Machine")}</span>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" variant="outline" aria-label={(tr("Machine:") + " ") + chosen.name} className="min-w-0 max-w-56">
                      <chosen.Icon /><span className="truncate">{chosen.name}</span><ChevronDown />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-max max-w-72">
                    <DropdownMenuRadioGroup value={chosen.id} aria-label={tr("Machine")}>
                      {places.map(({ id, name, Icon, disabled, wake, note }) => (
                        <DropdownMenuRadioItem key={id} value={id} textValue={name} disabled={disabled && !wake} onSelect={() => setPlace(id)}>
                          <Icon /><span className="truncate">{name}</span>
                          {(wake || note) && <span className="text-muted-foreground">{wake ? tr("Asleep") : note}</span>}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>}
              <div className="flex items-center justify-between gap-2">
                <span className="text-ui font-medium">{tr("Agent")}</span>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" variant="outline" aria-label={agent ? (tr("Agent:") + " ") + agentName(agent) : tr("Select agent")}>
                      {agent && <AgentIcon harness={agent} brand server={server} />}
                      {agent ? agentName(agent) : tr("Select agent")}<ChevronDown />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-max">
                    <DropdownMenuRadioGroup value={agent} aria-label={tr("Agent")}>
                      {agents.map(h => (
                        <DropdownMenuRadioItem key={h} value={h} textValue={agentName(h)} disabled={missing(h)} onSelect={() => setPick(h)}>
                          <AgentIcon harness={h} brand server={server} />
                          {agentName(h)}
                          {missing(h) && <span className="text-muted-foreground">{tr("Not installed")}</span>}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              {source && <p className="text-ui text-muted-foreground">
                {tr("The Atom gets its own workspace and a reference to this conversation in memory. The original thread stays here.")}
              </p>}
              {onCloud && !blocked && <p className="text-ui text-muted-foreground">
                {tr("Sleeps when idle. Wakes for your messages and its routines, and can work on any project with a GitHub repository.")}
              </p>}
              {notice && <p role="note" className="text-ui text-muted-foreground">{notice}</p>}
            </fieldset>
          )}
          {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
          <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
            {(boardOn || onBoardStep) && <span className="mr-auto text-ui text-muted-foreground">{tr("Step")} {onBoardStep ? 2 : 1} {tr("of 2")}</span>}
            {onBoardStep ? (
              <>
                <Button type="button" variant="ghost" disabled={busy} onClick={() => { setError(""); setOnBoardStep(false); }}>{tr("Back")}</Button>
                <Button type="button" variant="outline" autoFocus={step.state !== "ready"} disabled={busy || !ready} onClick={() => void create([])}>{tr("Skip")}</Button>
                <Button key="create" type="submit" disabled={busy || !ready || !follows.length}>{busy ? tr("Creating…") : tr("Create")}</Button>
              </>
            ) : (
              <>
                <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>{tr("Cancel")}</Button>
                <Button key="next" type="submit" disabled={busy || !ready || !settled}>
                  {boardOn ? tr("Next") : busy ? tr("Creating…") : tr("Create")}
                </Button>
              </>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
