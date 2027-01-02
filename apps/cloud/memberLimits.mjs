import { field, now, requireThat } from "./plans.mjs";

/** Cloud minutes one member may use in a billing period. No row means no limit, and the owner never has one. */
export const memberLimitSchema = `
  CREATE TABLE IF NOT EXISTS member_limits(
    workspace TEXT NOT NULL, member TEXT NOT NULL, minutes INTEGER NOT NULL CHECK(minutes>0),
    PRIMARY KEY(workspace,member),
    FOREIGN KEY(workspace,member) REFERENCES members(workspace,"user") ON DELETE CASCADE
  );`;

const most = 1_000_000;

/** Weighted seconds each creator used this period, and what their running machines hold on top, as `store.allowance` counts them. */
export async function memberTime(store, w, member = null) {
  const [greatest, least] = store.postgres ? ["greatest", "least"] : ["max", "min"];
  const rows = await store.all(`SELECT m.creator,
      coalesce(sum(${greatest}(0,${least}(u."end",?)-u.started)*u.weight),0) AS used,
      coalesce(sum((u."end"-u.started)*u.weight),0) AS reserved
    FROM usage u JOIN machines m ON m.id=u.machine WHERE u.workspace=? AND u.period=?${member === null ? "" : " AND m.creator=?"}
    GROUP BY m.creator`, now(), w.id, w.period, ...member === null ? [] : [member]);
  return new Map(rows.map(r => [r.creator, { used: Number(r.used), reserved: Number(r.reserved) }]));
}

/** A member's limit with what they used of it, in weighted seconds, or null where nothing limits them. */
export async function memberLimit(store, w, member) {
  if (w.owner === member) return null;
  const row = await store.one("SELECT minutes FROM member_limits WHERE workspace=? AND member=?", w.id, member);
  if (!row) return null;
  return { minutes: row.minutes, used: 0, reserved: 0, ...(await memberTime(store, w, member)).get(member) };
}

export const spent = limit => !!limit && limit.used >= limit.minutes * 60;

const resets = w => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }).format(w.expires * 1000);

export function limitMessage(w, limit) {
  const minutes = `${limit.minutes.toLocaleString("en-US")} Cloud minute${limit.minutes === 1 ? "" : "s"}`;
  return spent(limit) ? `You have used your ${minutes} for this month. They reset on ${resets(w)}.`
    : `Your running threads hold the rest of your ${minutes} for this month. Stop one, or wait until ${resets(w)}.`;
}

/** Refuses a start with less than a minute left. Machines are billed by reservation, so those count too. */
export function requireTime(w, limit, weight = 1) {
  const left = limit ? Math.floor((limit.minutes * 60 - limit.reserved) / weight) : Infinity;
  requireThat(left >= 60, limit && limitMessage(w, limit), 402);
  return left;
}

/** Sets or, with `minutes: null`, removes one member's limit. The caller has checked that `uid` manages the workspace. */
export async function setMemberLimit(store, w, uid, data) {
  const member = field(data.member, "member");
  requireThat(member !== uid && member !== w.owner, "You cannot limit this member.", 403);
  requireThat(await store.one('SELECT 1 FROM members WHERE workspace=? AND "user"=?', w.id, member), "Member unavailable.", 404);
  requireThat(w.owner === uid || !await store.admin(w.id, member), "Only the owner can limit an admin.", 403);
  const { minutes } = data;
  if (minutes === null) return void await store.run("DELETE FROM member_limits WHERE workspace=? AND member=?", w.id, member);
  requireThat(Number.isSafeInteger(minutes) && minutes >= 1 && minutes <= most, "Enter a limit from 1 to 1,000,000 minutes.");
  await store.run(`INSERT INTO member_limits VALUES(?,?,?) ON CONFLICT(workspace,member) DO UPDATE SET minutes=excluded.minutes`,
    w.id, member, minutes);
}
