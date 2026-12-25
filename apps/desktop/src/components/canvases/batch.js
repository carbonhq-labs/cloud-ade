import { checkDocument } from "./model.js";

// A name stands alone as the value, or after `property=` and the `@` of a token link.
const reference = /^((?:[\w-]+=)?@?)\{([A-Za-z_][\w-]*)((?:\.[\w-]+)*)\}$/;
// What a reader sees or a component runs may spell a name as words.
const literal = new Set(["name", "text", "markup", "code", "css"]);

function lookup(names, name, path) {
  const named = names.get(name);
  if (!named) throw Error(`No earlier edit is named "${name}".`);
  if (!path && !named.id) throw Error(`The edit named "${name}" returned no ID.`);
  if (!path) return named.id;
  let value = named.data;
  for (const key of path.slice(1).split(".")) {
    const at = [key, names.get(key)?.id].find(k => value != null && k != null && Object.hasOwn(value, k));
    value = at == null ? undefined : value[at];
  }
  if (typeof value !== "string") throw Error(`The edit named "${name}" returned no ID at "${path.slice(1)}".`);
  return value;
}

function withIds(value, names, key) {
  if (literal.has(key)) return value;
  if (Array.isArray(value)) return value.map(item => withIds(item, names));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withIds(v, names, k)]));
  if (typeof value !== "string") return value;
  if (key === "style" || key === "runs") return JSON.stringify(withIds(JSON.parse(value), names));
  const match = reference.exec(value);
  return match ? match[1] + lookup(names, match[2], match[3]) : value;
}

const read = value => JSON.parse(JSON.stringify(value));

/**
 * The document as its file would hand it to the next edit, checked where `touched` says. A new
 * `elements` each time, since the editor's helpers index the array they are given.
 */
function settled(doc, touched) {
  const changed = [];
  const elements = doc.elements.map(layer => {
    if (!touched(layer)) return layer;
    changed.push(read(layer));
    return changed.at(-1);
  });
  const entries = Object.entries(doc).filter(([, value]) => value !== undefined);
  return checkDocument(Object.fromEntries(entries.map(([key, value]) => [key, key === "elements" ? elements : read(value)])), changed);
}

/**
 * Runs edits in order on one document. Yields each with its names filled in and takes back its
 * outcome, so the board can apply one with `await` where QuickJS cannot.
 */
export function* batch(doc, { edits }, inputs) {
  const names = new Map(), results = [];
  let edited = false;
  for (const [index, { name, command }] of edits.entries()) {
    try {
      if (names.has(name)) throw Error(`An earlier edit is already named "${name}".`);
      const args = withIds(command.args, names);
      const before = new Set(doc.elements);
      const outcome = yield { doc, command: { ...command, args }, input: inputs[index], index };
      if (outcome.doc) {
        // An edit replaces the layers it changes, or changes in place the ones it names. Checking
        // those alone names the edit at fault without a full check each time.
        const named = new Set([args.id, args.layer, ...(args.also ?? [])]);
        doc = settled(outcome.doc, l => !before.has(l) || named.has(l.id));
        edited = true;
      }
      // Copied, since a later edit may change what this one returned.
      const data = read(outcome.data);
      results.push(data);
      if (name) names.set(name, { data, id: data.id ?? data.ids?.[0] ?? data.root ?? data.copies?.[0]?.id });
    } catch (error) {
      // QuickJS running out of memory is about the whole document, not this edit.
      if (!(error instanceof Error) || error.name === "InternalError") throw error;
      return { failed: { edit: index, message: error.message } };
    }
  }
  const ids = Object.fromEntries(Array.from(names, ([name, { id }]) => [name, id]));
  return { doc: edited ? doc : undefined, data: { ids, results } };
}
