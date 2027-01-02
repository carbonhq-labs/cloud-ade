/**
 * Keeps the layers of a canvas a tree after edits that were each made without the others. Every copy of the
 * canvas does the same (`patch.rs` in `carbon-canvas`), or the copies would part.
 */

const nodesOf = canvas => canvas?.document?.nodes ?? {};
const layer = path => path[0] === "document" && path[1] === "nodes" ? path[2] : undefined;

/** Where the layers these changes may move stand now. */
export function places(canvas, ops) {
  const nodes = nodesOf(canvas);
  return new Map(ops.flatMap(([kind, path]) => kind === "s" && layer(path) && (path.length === 3 || path[3] === "parentId") && Object.hasOwn(nodes, path[2])
    ? [[path[2], { parentId: nodes[path[2]].parentId ?? null, order: nodes[path[2]].order }]] : []));
}

/**
 * Two people can each put one frame inside the other's, or use a frame that was just deleted. A layer moved
 * there is put back where it stood, which `before` says, and a new one goes with its frame. Answers those changes.
 * `spend` is told of every step taken, and may throw: nothing was changed then.
 */
export function repair(canvas, before, spend) {
  const nodes = nodesOf(canvas);
  const fixes = [];
  const holds = id => id == null || (Object.hasOwn(nodes, id) && nodes[id].kind !== "text");
  const loops = id => {
    let steps = 0;
    let found = false;
    for (let at = nodes[id]?.parentId; !found && at != null && steps < 20000; at = nodes[at]?.parentId, steps++) found = at === id;
    spend?.(steps);
    return found;
  };
  const moved = [];
  try {
    for (let again = true; again;) {
      again = false;
      for (const [id, place] of before) {
        if (!Object.hasOwn(nodes, id) || (nodes[id].parentId ?? null) === place.parentId || (holds(nodes[id].parentId) ? !loops(id) : !holds(place.parentId))) continue;
        moved.push([nodes[id], nodes[id].parentId, nodes[id].order]);
        for (const key of ["parentId", "order"]) { nodes[id][key] = place[key]; fixes.push(["s", ["document", "nodes", id, key], place[key]]); }
        again = true;
      }
      spend?.(before.size);
    }
  } catch (error) {
    for (const [node, parentId, order] of moved.reverse()) Object.assign(node, { parentId, order });
    throw error;
  }
  const children = new Map();
  for (const [id, node] of Object.entries(nodes)) {
    const parent = node?.parentId;
    if (parent != null) children.get(parent)?.push(id) ?? children.set(parent, [id]);
  }
  const orphans = [...children].filter(([parent]) => !holds(parent)).flatMap(([, ids]) => ids);
  for (let id = orphans.pop(); id !== undefined; id = orphans.pop()) {
    if (!Object.hasOwn(nodes, id)) continue;
    delete nodes[id];
    fixes.push(["d", ["document", "nodes", id]]);
    orphans.push(...(children.get(id) ?? []));
  }
  return fixes;
}
