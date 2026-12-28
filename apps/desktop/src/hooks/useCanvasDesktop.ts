import { flushSync } from "react-dom";

import { isCanvasChat } from "@/lib/canvasChat";
import { useCanvasWindow, waitForCanvasEditor } from "@/lib/canvasWindow";
import { invoke } from "@/lib/transport";
import { canvasKey, type CanvasFile, type useCanvasLibrary } from "./useCanvasLibrary";

/** Answers `carbon canvas view open`: beside the conversation that asked, or in Design. */
export function useCanvasDesktop({ library, visibleSession, design, openBeside }: {
  library: Pick<ReturnType<typeof useCanvasLibrary>, "open" | "setLocation">;
  visibleSession: string | null;
  design: (project: string) => void;
  /** Shows a canvas in a conversation's Design tab; false when that conversation is not here. */
  openBeside: (sessionId: string, file: CanvasFile) => boolean;
}) {
  useCanvasWindow(async ({ project, folder, canvas, session_id: owner }) => {
    if (!canvas) throw Error("Name the canvas to open with --canvas.");
    const file = { project, folder, name: canvas };
    const { canvases } = await invoke<{ canvases: { name: string; folder: string; archived: boolean }[] }>("canvas_library", { projectPath: project });
    if (!canvases.some((f) => !f.archived && f.name === canvas && f.folder === folder)) {
      throw Error("Canvas unavailable. Check --canvas and --folder.");
    }
    if (owner && !isCanvasChat(owner) && flushSync(() => openBeside(owner, file))) {
      if (owner === visibleSession) await waitForCanvasEditor(canvasKey(file), true);
    } else {
      flushSync(() => {
        design(project);
        library.setLocation({ project, folder, archived: false });
        library.open(file);
      });
      await waitForCanvasEditor(canvasKey(file));
    }
    return owner ? { usedCanvas: file, canvasResult: { ok: true } } : undefined;
  });
}
