import { randomUUID } from "node:crypto";
import { fits, readable, sound, tooDeep, whole } from "./canvasShape.mjs";
import { places, repair } from "./canvasTree.mjs";
import { at, change, diff, joinLatest, patches, stamp } from "./jsonPatch.mjs";
import { LiveRoom } from "./liveRoom.mjs";
import { requireThat } from "./plans.mjs";

/** What a canvas is made of and how edits of it join. A change to either raises this, here and in `carbon-canvas`. */
export const canvasVersion = 1;
const MB = 1024 * 1024;
/** `steps` is what one edit may look through, or a single one could hold up everybody's requests. */
const limits = { body: 8 * MB, log: 4 * MB, edits: 2000, ops: 50000, shown: 30, steps: 64 * MB, walked: 3_000_000 };
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const read = body => whole(JSON.parse(body));
const bytes = value => value === undefined ? 0 : Buffer.byteLength(JSON.stringify(value));
/** At most this many, or the one who asked is refused. */
const allowance = (left, message) => spent => requireThat((left -= spent) >= 0, message, 413);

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
    this.settled = 0;
    this.log = [];
    this.logged = 0;
    this.edited = false;
    this.keep(item);
    this.value = read(item.body);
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
    if (this.edited) this.size = Buffer.byteLength(body);
    this.edited = false;
    return { title: this.known.title, body };
  }
  get weight() { return this.size; }
  missed() { this.edited = true; }
  unsaved() { return this.edited; }
  mark() { return this.seq; }
  confirm(seq) {
    this.settled = seq;
    this.tell({ t: "saved", item: this.id, epoch: this.epoch, seq, revision: this.known.revision });
  }

  joining() {
    return { join: (...texts) => {
      const [base, mine, theirs] = texts.map(read);
      const { value } = joinLatest(base, mine, theirs, { mine: mine.written ?? {}, theirs: theirs.written ?? {} });
      repair(value, new Map());
      return JSON.stringify(value);
    } };
  }
  take(sent, item) {
    this.keep(item);
    if (item.body === sent.body) return;
    const ops = diff(read(sent.body), read(item.body)).filter(fits);
    if (ops.length) this.land(ops, {}, this.make(ops));
  }

  asked({ version, epoch, seq }) {
    requireThat(version === canvasVersion, "Update Carbon to edit this canvas with others.", 426);
    return { epoch, seq };
  }
  welcome({ epoch, seq }) {
    const missed = epoch === this.epoch && Number.isSafeInteger(seq) && seq >= this.seq - this.log.length && seq <= this.seq;
    return { seq: this.seq, now: Date.now(), ...(missed ? { saved: this.settled, edits: this.log.slice(this.log.length - (this.seq - seq)).map(({ edit }) => edit) } : { body: this.value }) };
  }

  edit(seat, { ops, count, now, late, agent }) {
    requireThat(patches(ops) && ops.length > 0 && ops.every(fits) && Number.isSafeInteger(count), "Check the edit.");
    requireThat(ops.reduce((sum, [kind, , removed, placed]) => sum + 1 + (kind === "o" ? removed.length + placed.length : 0), 0) <= limits.ops, "This is too much to change at once.", 413);
    requireThat(ops.every(([, path, ...rest]) => readable(path, 1) && readable(rest, 96 - path.length)), "Check the edit.");
    requireThat(agent === undefined || (typeof agent === "string" && agent.trim() && agent.length <= 40 && agent.isWellFormed()), "Check the agent.");
    requireThat(late === undefined || (plain(late) && Number.isFinite(now)), "Check the edit.");
    const made = this.make(ops, true);
    const by = agent && this.visit({ user: seat.person.user, name: seat.person.name, agent: agent.trim() }, { sel: touched(ops) }).seat;
    this.land(ops, { seat, count, late, ahead: Date.now() - now, by }, made);
    seat.count = count;
    return true;
  }

  /**
   * Makes these changes to the canvas and answers what had to be put right after them. With `check`, a canvas
   * that would grow past what can be saved or that nobody could open is refused, and is as it was.
   */
  make(ops, check = false) {
    const before = places(this.value, ops);
    const undo = [];
    const spend = check ? allowance(limits.steps, "This is too much to change at once.") : undefined;
    let grown = 0;
    try {
      for (const op of ops) {
        const weigh = () => {
          const value = at(this.value, op[1], spend);
          const size = bytes(value) + (value === undefined ? 0 : bytes(op[1].at(-1)) + 2);
          spend(size);
          return size;
        };
        const was = check ? weigh() : 0;
        const back = change(this.value, op, spend);
        if (!back) continue;
        undo.push(back);
        if (check) grown += weigh() - was;
      }
      if (!check) return repair(this.value, before);
      // Whatever makes a full canvas smaller still lands, or nobody could.
      requireThat(grown <= 0 || this.size + grown <= limits.body, "This canvas is too large to share. Use smaller pictures, or split it in two.", 413);
      requireThat(sound(this.value, ops), "Check the edit.");
      const { nodes } = this.value.document;
      if (ops.some(([kind, path]) => kind === "s" && path[1] === "nodes" && (path.length === 3 || path[3] === "parentId"))) {
        requireThat(!tooDeep(nodes ?? {}), "These layers are nested too deep.");
      }
      const fix = repair(this.value, before, allowance(limits.walked, "This is too much to change at once."));
      this.size += grown;
      return fix;
    } catch (error) {
      for (const back of undo.reverse()) back();
      throw error;
    }
  }

  land(ops, { seat, count, late = {}, ahead, by = seat?.seat }, fix) {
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
