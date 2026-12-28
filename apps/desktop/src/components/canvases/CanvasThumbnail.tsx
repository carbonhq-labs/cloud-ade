import { useEffect, useState } from "react";

import { PenNib2Outline18 } from "@/components/icons/nucleo";
import { canvasKey, type CanvasFile } from "@/lib/canvasFile";
import { invoke } from "@/lib/transport";

const drawn = new Map<string, Promise<string | null>>();
/// Those that have arrived, so a card that comes back has its picture from its first frame.
const arrived = new Map<string, string | null>();

const keyOf = (file: CanvasFile, archived: boolean, modified: number) => `${archived}:${canvasKey(file)}:${modified}`;

export function thumbnailArrived(file: CanvasFile, archived: boolean, modified: number) {
  return arrived.has(keyOf(file, archived, modified));
}

/** Asked once per edit: a dashboard refresh keeps every card's picture. */
function picture(file: CanvasFile, archived: boolean, modified: number) {
  const key = keyOf(file, archived, modified);
  let asked = drawn.get(key);
  if (!asked) {
    asked = invoke<string | null>("canvas_thumbnail", { projectPath: file.project, folder: file.folder, name: file.name, archived });
    drawn.set(key, asked);
    asked.then((src) => drawn.has(key) && arrived.set(key, src), () => drawn.delete(key));
    if (drawn.size > 64) {
      const oldest = drawn.keys().next().value!;
      drawn.delete(oldest);
      arrived.delete(oldest);
    }
  }
  return asked;
}

/** A canvas's first page, drawn by its server and fitted to the card. The glyph stands for an empty or unreadable one. */
export default function CanvasThumbnail({ file, archived, modified }: { file: CanvasFile; archived: boolean; modified: number }) {
  const [src, setSrc] = useState(() => arrived.get(keyOf(file, archived, modified)) ?? null);
  const { project, folder, name } = file;
  useEffect(() => {
    let current = true;
    picture({ project, folder, name }, archived, modified).then((next) => current && setSrc(next), () => current && setSrc(null));
    return () => { current = false; };
  }, [project, folder, name, archived, modified]);
  return src
    ? <img src={src} alt="" draggable={false} className="absolute inset-0 size-full object-contain" />
    : <PenNib2Outline18 className="size-6 text-muted-foreground/35" />;
}
