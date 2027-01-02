/** What the canvas engine (`design-model`) must find to open a canvas at all. One broken edit would close it for everybody. */
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const text = value => typeof value === "string";
const maybe = is => value => value == null || is(value);
/** A field that may be left out, where the engine still refuses null. */
const left = is => value => value === undefined || is(value);
const number = Number.isFinite;
const integer = value => Number.isSafeInteger(value);
const small = most => value => integer(value) && value >= 0 && value <= most;
const list = is => value => Array.isArray(value) && value.every(is);
const record = is => value => plain(value) && Object.values(value).every(is);
const shape = fields => value => plain(value) && Object.entries(fields).every(([name, is]) => is(value[name]));
const either = (...words) => value => words.includes(value);

const placed = { id: text, parentId: maybe(text), order: number };
const element = shape({ ...placed, namespace: either("html", "svg"), tag: text, attributes: left(record(text)), styles: left(record(text)) });
const words = shape({ ...placed, text });
const layer = value => plain(value) && (value.kind === "element" ? element(value) : value.kind === "text" && words(value));
const condition = value => plain(value) && (value.kind === "keyframes" ? text(value.name) && maybe(text)(value.definition)
  : ["media", "container", "supports"].includes(value.kind) && text(value.query));
const rule = shape({ id: text, selector: text, declarations: left(record(text)), conditions: left(list(condition)), order: number });
const sheet = { id: text, name: text, order: number, ruleOrder: left(list(text)) };
const size = shape({ width: number, height: number });
const thread = shape({ id: text, anchor: text, label: text, status: text, markup: text, createdAt: integer, updatedAt: integer,
  messages: list(shape({ id: text, author: text, body: text, createdAt: integer, editedAt: maybe(integer), agreements: left(list(text)), pictures: left(list(Array.isArray)) })) });
const short = small(65535);
const grid = shape({ kind: left(text), align: left(text), count: left(short), gutter: left(short), margin: left(short), spacing: short, rgb: small(2 ** 32 - 1), opacity: small(255), visible: value => typeof value === "boolean" });
const document = {
  id: text, name: text, roots: list(text), stylesheetOrder: left(list(text)),
  components: left(record(shape({ id: text, name: text, templateRootIds: list(text) }))),
  instances: left(record(shape({ id: text, componentId: text, rootId: text, bindings: left(record(text)), overrides: left(plain), props: left(plain) }))),
  metadata: left(shape({ createdAt: left(number), updatedAt: left(number), page: maybe(size), pageOneName: maybe(text), stageColors: maybe(record(text)), migrationWarnings: maybe(list(text)), layerStates: left(plain) })),
};

const parts = new Set(["document", "comments", "grids", "assets", "pictures"]);

/** Whether a change is one the editor itself could make. A whole part is never replaced, nor what says how to read the canvas. */
export function fits([kind, path, value]) {
  if (!parts.has(path[0])) return false;
  // A list of comments has its order in its own path. Everything else is a part's content, never the part.
  if (path.length === 1) return kind === "o" && path[0] === "comments";
  if (path[0] !== "document") return true;
  if (path[1] === "model" || path[1] === "schemaVersion") return false;
  if (path[1] !== "nodes") return true;
  if (path.length === 2) return false;
  if (path.length === 3) return kind === "d" || (kind === "s" && plain(value) && value.id === path[2]);
  return path[3] !== "id";
}

const held = (holder, key, is) => !plain(holder) ? false : !Object.hasOwn(holder, key) || is(holder[key]);

/** Whether what these changes touched can still be read. Looks at nothing else, since a canvas can hold megabytes. */
export function sound(canvas, ops) {
  const seen = new Set();
  return ops.every(([, [part, ...path]]) => {
    const key = JSON.stringify([part, ...path.slice(0, path[0] === "stylesheets" ? 4 : 2)]);
    if (seen.has(key)) return true;
    seen.add(key);
    if (part === "comments") return path.length ? canvas.comments.every(one => one.id !== path[0] || thread(one)) : list(thread)(canvas.comments);
    if (part === "grids") return held(canvas.grids, path[0], list(grid));
    if (part === "assets") return held(canvas.assets, path[0], shape({ data: text }));
    if (part === "pictures") return held(canvas.pictures, path[0], plain);
    const [field, id, inside, name] = path;
    const { [field]: value } = canvas.document;
    if (field === "nodes") return held(value, id, layer);
    if (field !== "stylesheets") return !Object.hasOwn(document, field) || document[field](value);
    if (!id || (value !== undefined && !plain(value))) return left(record(one => shape(sheet)(one) && left(record(rule))(one.rules)))(value);
    return held(value, id, one => shape(sheet)(one) && (inside === "rules" && name ? held(one.rules, name, rule) : left(record(rule))(one.rules)));
  });
}

/** Whether a strict reader takes this. The engine's stops at 128 levels, with the message around them, and at half a letter. */
export function readable(value, room) {
  if (typeof value === "string") return value.isWellFormed();
  if (value === null || typeof value !== "object") return true;
  return room > 0 && Object.entries(value).every(([key, inner]) => key.isWellFormed() && readable(inner, room - 1));
}

/**
 * A canvas with every part there. The engine leaves out a map that is empty, and two people who each put the first
 * thing in one would replace each other's. Its copies spell it the same way (`spelled` in `live.rs`).
 */
export function whole(canvas) {
  for (const [part, empty] of Object.entries({ comments: [], grids: {}, assets: {}, pictures: {} })) canvas[part] ??= empty;
  const { document, comments } = canvas;
  if (plain(document)) {
    document.metadata ??= {};
    if (plain(document.metadata)) document.metadata.layerStates ??= {};
    for (const one of Object.values(plain(document.instances) ? document.instances : {})) if (plain(one)) one.props ??= {};
  }
  for (const thread of Array.isArray(comments) ? comments : []) for (const message of Array.isArray(thread?.messages) ? thread.messages : []) {
    if (!plain(message)) continue;
    message.agreements ??= [];
    message.pictures ??= [];
  }
  return canvas;
}

/** Whether layers stand deeper than the engine opens them (`MAX_ELEMENT_DEPTH`). */
export function tooDeep(nodes, most = 128) {
  const depths = new Map();
  for (const start of Object.keys(nodes)) {
    const way = [];
    let id = start;
    // A ring is for `repair` to open, so it only has to end here.
    while (id != null && Object.hasOwn(nodes, id) && !depths.has(id) && way.length <= most) { way.push(id); depths.set(id, 0); id = nodes[id].parentId; }
    let depth = depths.get(id) ?? 0;
    while (way.length) {
      depths.set(way.at(-1), ++depth);
      if (nodes[way.pop()].kind !== "text" && depth > most) return true;
    }
  }
  return false;
}
