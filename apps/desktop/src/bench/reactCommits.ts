// Counts React commits and the components each one rendered, for the canvas benchmark (#839).
// Stands in for DevTools' global hook, so it must run before react-dom loads; the benchmark's
// entry imports it first. Unlike the render-perf hook it patches no timers, which would cost
// a stack capture per setTimeout and move the numbers it is there to explain.

type Fiber = { type: unknown; flags: number; child: Fiber | null; sibling: Fiber | null; alternate: Fiber | null };

const PERFORMED_WORK = 1;
let commits = 0;
const renders = new Map<string, number>();

function nameOf(type: unknown): string | null {
  if (typeof type === "function") return (type as { displayName?: string; name: string }).displayName || type.name || null;
  if (type && typeof type === "object") {
    const t = type as { displayName?: string; render?: { name?: string }; type?: unknown };
    return t.displayName || t.render?.name || (t.type ? nameOf(t.type) : null);
  }
  return null;
}

/** Walks only what the commit touched: a skipped subtree keeps old fibers, flags included. */
function walk(fiber: Fiber | null) {
  const stack: Fiber[] = [];
  for (let f = fiber; f || stack.length; ) {
    if (!f) f = stack.pop()!;
    const touched = !f.alternate || f.child !== f.alternate.child;
    const name = nameOf(f.type);
    if (name && f.flags & PERFORMED_WORK) renders.set(name, (renders.get(name) ?? 0) + 1);
    if (f.sibling) stack.push(f.sibling);
    f = touched ? f.child : null;
  }
}

const w = window as unknown as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: unknown };
w.__REACT_DEVTOOLS_GLOBAL_HOOK__ ??= {
  supportsFiber: true,
  renderers: new Map(),
  inject: () => 1,
  onScheduleFiberRoot: () => {},
  onCommitFiberRoot: (_id: number, root: { current: Fiber }) => {
    commits++;
    walk(root.current);
  },
  onCommitFiberUnmount: () => {},
  onPostCommitFiberRoot: () => {},
  checkDCE: () => {},
};

export function resetCommits() {
  commits = 0;
  renders.clear();
}

/** Commits since the last reset, and the components rendered most, app parts first. */
export function commitReport(top = 12) {
  const all = [...renders].sort((a, b) => b[1] - a[1]);
  return { commits, components: all.length, top: all.slice(0, top).map(([name, n]) => `${name}×${n}`) };
}
