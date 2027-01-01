import { randomUUID } from "node:crypto";
import { places, repair } from "./canvasTree.mjs";
import { apply, diff, joinLatest, patches, stamp } from "./jsonPatch.mjs";
import { LiveRoom } from "./liveRoom.mjs";
import { requireThat } from "./plans.mjs";

/** What a canvas is made of and how edits of it join. A change to either raises this, here and in `carbon-canvas`. */
export const canvasVersion = 1;
const MB = 1024 * 1024;
const limits = { body: 8 * MB, small: 4096, log: 4 * MB, edits: 2000, ops: 50000, shown: 30 };
const parts = new Set(["document", "comments", "grids", "assets", "pictures"]);
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);

/** Only what the editor itself writes, or one broken edit would break the canvas for everybody. */
function fits([kind, path, value]) {
  if (!parts.has(path[0])) return false;
  // A list of comments has its order in its own path. Everything else is a part's content, never the part.
  if (path.length === 1) return kind === "o" && path[0] === "comments";
  if (path[0] !== "document" || path[1] !== "nodes") return true;
  if (path.length === 2) return false;
  if (path.length === 3) return kind === "d" || (kind === "s" && plain(value) && value.id === path[2] && (value.parentId == null || typeof value.parentId === "string"));
  return path[3] !== "parentId" || (path.length === 4 && kind === "s" && (value === null || typeof value === "string"));
}

const touched = ops => [...new Set(ops.filter(([kind, path]) => path[1] === "nodes" && path[2] && (kind !== "d" || path.length > 3)).map(([, path]) => path[2]))].slice(0, limits.shown);

/**
 * A canvas, which everyone holds as one JSON document. Edits are lists of changes (`jsonPatch.mjs`) that land in
 * the order they arrive, so where two people change one thing the later one shows, and every copy ends up the same.
 */
export class DocumentRoom extends LiveRoom {
  constructor(house, workspace, id, item) {
    super(house, workspace, id);
    this.epoch = randomUUID();
    this.seq = 0;
    this.log = [];
    this.logged = 0;
    this.edited = false;
    this.keep(item);
    this.value = JSON.parse(item.body);
    this.size = Buffer.byteLength(item.body);
    const times = plain(this.value.written) ? Object.entries(this.value.written) : [];
    this.value.written = Object.fromEntries(times.filter(([, time]) => Number.isFinite(time)));
  }

  keep({ revision, title, body }) { this.known = { revision, title, body }; }

  /** The whole canvas is written each time, so a large one is written less often. */
  pace() {
    const { pause, longest } = this.house.wait;
    const slower = this.size > 2 * MB ? 8 : this.size > MB / 4 ? 3 : 1;
    return { pause: pause * slower, longest: longest * slower };
  }

  content() {
    const body = this.edited ? JSON.stringify(this.value) : this.known.body;
    this.edited = false;
    return { title: this.known.title, body };
  }
  missed() { this.edited = true; }
  unsaved() { return this.edited; }
  mark() { return this.seq; }
  confirm(seq) { this.tell({ t: "saved", item: this.id, epoch: this.epoch, seq, revision: this.known.revision }); }

  joining() {
    return { join: (...texts) => {
      const [base, mine, theirs] = texts.map(text => JSON.parse(text));
      const { value } = joinLatest(base, mine, theirs, { mine: mine.written ?? {}, theirs: theirs.written ?? {} });
      repair(value, new Map());
      return JSON.stringify(value);
    } };
  }
  take(sent, item) {
    this.keep(item);
    if (item.body === sent.body) return;
    const ops = diff(JSON.parse(sent.body), JSON.parse(item.body)).filter(fits);
    if (ops.length) this.land(ops, {});
  }

  asked({ version, epoch, seq }) {
    requireThat(version === canvasVersion, "Update Carbon to edit this canvas with others.", 426);
    return { epoch, seq };
  }
  welcome({ epoch, seq }) {
    const missed = epoch === this.epoch && Number.isSafeInteger(seq) && seq >= this.seq - this.log.length && seq <= this.seq;
    return { seq: this.seq, now: Date.now(), ...(missed ? { edits: this.log.slice(this.log.length - (this.seq - seq)).map(({ edit }) => edit) } : { body: this.value }) };
  }

  edit(seat, { ops, count, now, late, agent }) {
    requireThat(patches(ops) && ops.length > 0 && ops.length <= limits.ops && ops.every(fits) && Number.isSafeInteger(count), "Check the edit.");
    requireThat(agent === undefined || (typeof agent === "string" && agent.trim() && agent.length <= 40), "Check the agent.");
    requireThat(late === undefined || (plain(late) && Number.isFinite(now)), "Check the edit.");
    const grows = Buffer.byteLength(JSON.stringify(ops));
    // Small edits always land, or nobody could make a full canvas smaller.
    if (grows > limits.small && this.size + grows > limits.body) {
      const next = structuredClone(this.value);
      apply(next, ops);
      const size = Buffer.byteLength(JSON.stringify(next));
      requireThat(size <= limits.body, "This canvas is too large to share. Use smaller pictures, or split it in two.", 413);
      this.size = size;
    } else this.size += grows;
    const by = agent && this.visit({ user: seat.person.user, name: seat.person.name, agent: agent.trim() }, { sel: touched(ops) }).seat;
    this.land(ops, { seat, count, late, ahead: Date.now() - now, by });
    seat.count = count;
    return true;
  }

  land(ops, { seat, count, late = {}, ahead, by = seat?.seat }) {
    const before = places(this.value, ops);
    apply(this.value, ops);
    const fix = repair(this.value, before);
    const at = Date.now();
    const { written } = this.value;
    stamp(written, [...ops, ...fix], at);
    // Written while out of reach, so it is as old as it is: something newer may still be on its way from elsewhere.
    const older = Object.fromEntries(Object.entries(late).filter(([key, time]) => Object.hasOwn(written, key) && Number.isFinite(time))
      .map(([key, time]) => [key, Math.min(at, Math.round(time + ahead))]));
    Object.assign(written, older);
    const edit = { seq: ++this.seq, ops: fix.length ? [...ops, ...fix] : ops, at, ...(Object.keys(older).length && { late: older }) };
    this.remember({ ...edit, ...(seat && { from: seat.seat, count }) });
    this.edited = true;
    this.tell({ t: "edit", item: this.id, epoch: this.epoch, ...edit, by }, seat);
    if (seat) this.house.send(seat.connection, { t: "ack", to: seat.seat, item: this.id, epoch: this.epoch, seq: this.seq, count, fix, at, ...(edit.late && { late: older }) });
    this.schedule();
  }

  /** The latest edits, for whoever drops out for a moment. */
  remember(edit) {
    const size = JSON.stringify(edit).length;
    this.log.push({ edit, size });
    this.logged += size;
    while (this.log.length && (this.logged > limits.log || this.log.length > limits.edits)) this.logged -= this.log.shift().size;
  }
}
