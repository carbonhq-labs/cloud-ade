import { useCallback, useEffect, useState } from "react";

import { CanvasFrame } from "@/components/canvases/CanvasEditor";
import { useWorkspaceState } from "@/hooks/useWorkspaceItems";
import { sharedCanvas } from "@/lib/sharedCanvas";
import { LOCAL, type ServerId } from "@/lib/transport";

const POLL_MS = 4000;
/// How long the editor may hold its last strokes before they are in the copy.
const SAVE_MS = 2000;

/** A workspace's canvas, in the editor. The caller keys it on the canvas. */
export function SharedCanvas({ server, id }: { server: ServerId; id: string }) {
  const [error, setError] = useState("");
  const [canvas] = useState(() => sharedCanvas(server, id));
  const refused = useWorkspaceState(server, true)?.refused;
  const look = useCallback(() => void canvas.look().then(() => setError(""), (reason) => setError(String(reason))), [canvas]);
  useEffect(() => {
    const timer = setInterval(look, POLL_MS);
    const last = () => { canvas.touch(); look(); };
    return () => {
      clearInterval(timer);
      last();
      setTimeout(last, SAVE_MS);
    };
  }, [canvas, look]);

  if (refused) return <p role="alert" className="grid flex-1 place-items-center text-sm text-muted-foreground">{error}</p>;
  return <CanvasFrame name={`shared:${id}`} server={LOCAL} open={canvas.open} notice={error}
    onSaved={() => { canvas.touch(); look(); }} />;
}
