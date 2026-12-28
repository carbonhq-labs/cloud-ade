import { createContext, useContext, useEffect, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { listenLocalRequest } from "./transport";

/// `carbon canvas view open`, the one canvas command the window answers.
export type WindowRequest = { session_id?: string; project: string; folder: string; canvas: string | null };

/// Whether an editor is a conversation's Design tab rather than the Design workspace's.
export const EmbeddedCanvas = createContext(false);

type Handler = (request: WindowRequest) => unknown;

export function useCanvasWindow(handler: Handler) {
  const latest = useRef(handler);
  useLayoutEffect(() => {
    latest.current = handler;
  });
  useEffect(() => {
    const off = listenLocalRequest<WindowRequest>("canvas-command", (request) => flushSync(() => latest.current(request)));
    return () => {
      void off.then((remove) => remove());
    };
  }, []);
}

type EditorStatus = { key: string; ready: boolean; error: string };
const editors = new Map<boolean, EditorStatus>();
const updates = new Set<() => void>();

export function useEditorStatus(key: string, ready: boolean, error: string, shown: boolean) {
  const embedded = useContext(EmbeddedCanvas);
  useLayoutEffect(() => {
    if (!shown) return;
    const status = { key, ready, error };
    editors.set(embedded, status);
    for (const notify of updates) notify();
    return () => {
      if (editors.get(embedded) === status) editors.delete(embedded);
    };
  }, [key, ready, error, embedded, shown]);
}

/** Settles once the canvas is drawn, so an agent hears a canvas that cannot open as an error. */
export function waitForCanvasEditor(key: string, embedded = false) {
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: string) => {
      clearTimeout(timeout);
      updates.delete(check);
      if (error) reject(Error(error));
      else resolve();
    };
    const check = () => {
      const editor = editors.get(embedded);
      if (editor?.key !== key) return;
      if (editor.error) finish(editor.error);
      else if (editor.ready) finish();
    };
    const timeout = setTimeout(() => finish("The target canvas did not finish opening."), 15000);
    updates.add(check);
    check();
  });
}
