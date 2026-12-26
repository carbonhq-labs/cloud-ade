import { useState } from "react";

import { Switch } from "@/components/ui/switch";
import { setBoardEnabled, useBoardEnabled, useOtherServers } from "@/lib/board/enabled";
import { serverName } from "@/lib/servers";
import SettingRow from "./SettingRow";

/// Settings → Experiments' Board switch.
export default function BoardExperimentRow() {
  const on = useBoardEnabled();
  const others = useOtherServers();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const change = async (next: boolean) => {
    setBusy(true);
    setError("");
    try {
      const missed = await setBoardEnabled(next, others);
      if (missed.length) setError(`Couldn’t turn it ${next ? "on" : "off"} on ${missed.map(serverName).join(", ")}. Carbon tries again when it reconnects.`);
    } catch {
      setError("Couldn’t save the setting. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingRow
      id="board-enabled"
      label="Board"
      description={error
        ? <span role="alert" className="text-destructive">{error}</span>
        : "Channels and tasks you share with your agents. Turning it off stops Board and keeps everything in it."}
    >
      <Switch id="board-enabled" checked={on} disabled={busy} onCheckedChange={(next) => void change(next)} />
    </SettingRow>
  );
}
