import type { Document, Layer } from "../document";
import { inFlow } from "./doc";

type Drawn = { layer: Layer; doc: Document; childMap: Map<string | null, Layer[]>; editing: string | null; api?: unknown };

/**
 * Whether a layer would draw as it did: the same layer, the same layers under it, and the same of
 * what it reads from the document, which is the tokens and whether its parent lays it out. Compared
 * by the document's identity instead, a drop that moved one layer drew every layer on the page again.
 */
export function drawsAlike(a: Drawn, b: Drawn) {
  if (a.layer !== b.layer || a.editing !== b.editing || a.api !== b.api || a.doc.tokens !== b.doc.tokens) return false;
  if (a.doc === b.doc) return a.childMap === b.childMap || sameSubtree(a.childMap, b.childMap, a.layer.id);
  return inFlow(a.doc, a.layer) === inFlow(b.doc, b.layer) && sameSubtree(a.childMap, b.childMap, a.layer.id);
}

function sameSubtree(a: Map<string | null, Layer[]>, b: Map<string | null, Layer[]>, id: string): boolean {
  const x = a.get(id) ?? [],
    y = b.get(id) ?? [];
  return x.length === y.length && x.every((layer, i) => layer === y[i] && sameSubtree(a, b, layer.id));
}
