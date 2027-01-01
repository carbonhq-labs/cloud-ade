import { useTranslate } from "@/lib/i18n";
import { useState } from "react";

import { Switch } from "@/components/ui/switch";
import { setBoardEnabled, useBoardEnabled, useOtherServers } from "@/lib/board/enabled";
import { serverName } from "@/lib/servers";
import SettingRow from "./SettingRow";

/// Settings → Experiments' Board switch.
export default function BoardExperimentRow() {
  const tr = useTranslate();
  const on = useBoardEnabled();
  const others = useOtherServers();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const change = async (next: boolean) => {
    setBusy(true);
    setError("");
    try {
      const missed = await setBoardEnabled(next, others);
      if (missed.length) setError(tr("Couldn’t turn it {{0}} on {{1}}. Carbon tries again when it reconnects.", next ? "on" : "off", missed.map(serverName).join(", ")));
    } catch {
      setError(tr("Couldn’t save the setting. Try again."));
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
        : tr("Channels and tasks you share with your agents. Turning it off stops Board and keeps everything in it.")}
    >
      <Switch id="board-enabled" checked={on} disabled={busy} onCheckedChange={(next) => void change(next)} />
    </SettingRow>
  );
}
