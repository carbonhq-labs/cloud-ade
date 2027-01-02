import { setMemberLimit } from "./memberLimits.mjs";
import { field, now, requireThat } from "./plans.mjs";
import { hash, secret } from "./store.mjs";
import { unassign } from "./issues.mjs";
import { address } from "./splitOnboarding.mjs";
import { invitationActivity, recordActivity } from "./settings.mjs";

export function hostedMembers(app, mail, allowed) {
  const { store, billing } = app;
  const { one, all, run, atomic } = store;

  async function invitation(code, user, accept) {
    const token = hash(field(code, "invitation"));
    const w = await one(`SELECT w.* FROM workspaces w JOIN invites i ON w.id=i.workspace
      JOIN invite_targets t ON t.token=i.token WHERE i.token=? AND i.expires>? AND t.email=?` +
      (accept ? " FOR UPDATE OF w" : ""), token, now(), user.email.toLowerCase());
    requireThat(w, "This invitation is invalid, expired or for a different account.", 404);
    await billing.verifiedAccess(w);
    if (!accept) return { name: w.name };
    const used = await run("DELETE FROM invites WHERE workspace=? AND token=? AND expires>?", w.id, token, now());
    requireThat(used.changes, "This invitation is no longer available.", 409);
    const added = await run("INSERT INTO members(workspace,\"user\") VALUES(?,?) ON CONFLICT DO NOTHING", w.id, user.id);
    requireThat(added.changes, "You already belong to this organization.", 409);
    await run("INSERT INTO member_details VALUES(?,?,'member',?)", w.id, user.id, now());
    await recordActivity(store, "join", user.id, {}, w);
    return { id: w.id };
  }

  async function reserve(workspace, actor, input) {
    const emails = [...new Set(field(input, "emails", 4000).split(/[,\s]+/).filter(Boolean).map(address))];
    requireThat(emails.length && emails.length <= 25, "Enter up to 25 email addresses.");
    requireThat(!allowed || emails.every(email => allowed.includes(email)), "Only approved beta accounts can join.", 403);
    const at = now();
    await run("DELETE FROM invites WHERE workspace=? AND expires<=?", workspace, at);
    const { count } = await one(`SELECT COUNT(*) AS count FROM workspace_log
      WHERE workspace=? AND action=? AND created>?`, workspace, invitationActivity, at - 86400);
    requireThat(Number(count) + emails.length <= 100, "Daily invitation limit reached.", 429);
    const existing = await all(`SELECT lower(u.email) AS email FROM members m JOIN "user" u ON u.id=m."user"
      WHERE m.workspace=? UNION SELECT t.email FROM invite_targets t JOIN invites i ON t.token=i.token WHERE i.workspace=?`,
      workspace, workspace);
    const pending = [];
    for (const email of emails) {
      requireThat(!existing.some(row => row.email === email), email + " is already a member or has a pending invitation.", 409);
      const code = secret();
      await run("INSERT INTO invites VALUES(?,?,?)", hash(code), workspace, at + 86400);
      await run("INSERT INTO invite_targets VALUES(?,?)", hash(code), email);
      await recordActivity(store, "invite", actor, { workspace });
      pending.push({ email, code });
    }
    return pending;
  }

  return async (action, user, data) => {
    requireThat(data && typeof data === "object" && !Array.isArray(data), "Check membership fields.");
    if (action === "inspect" || action === "join") {
      return atomic(() => invitation(data.code, user, action === "join"));
    }
    const workspace = field(data.workspace, "workspace");
    const pending = await atomic(async () => {
      const w = await store.access(workspace, user.id, action === "role", true);
      await billing.verifiedAccess(w);
      requireThat(w.owner === user.id || await store.admin(workspace, user.id), "Only admins can manage members.", 403);
      if (action === "invite") return reserve(workspace, user.id, data.emails);
      if (action === "limit") {
        await setMemberLimit(store, w, user.id, data);
        return recordActivity(store, "memberLimit", user.id, { workspace });
      }
      if (action === "revoke") {
        const revoked = await run("DELETE FROM invites WHERE workspace=? AND token=?", workspace, field(data.id, "invitation"));
        requireThat(revoked.changes, "This invitation is no longer available.", 409);
      } else {
        const member = field(data.member, "member");
        requireThat(member !== user.id && member !== w.owner, "You cannot change this member.", 403);
        requireThat(await one('SELECT 1 FROM members WHERE workspace=? AND "user"=?', workspace, member), "Member unavailable.", 404);
        if (action === "role") {
          requireThat(["admin", "member"].includes(data.role), "Choose Member or Admin.");
          await run(`INSERT INTO member_details VALUES(?,?,?,NULL) ON CONFLICT(workspace,member)
            DO UPDATE SET role=excluded.role`, workspace, member, data.role);
        } else {
          requireThat(action === "remove", "Unknown route.", 404);
          requireThat(w.owner === user.id || !await store.admin(workspace, member), "Only owners can remove admins.", 403);
          if (app.team) await run(`DELETE FROM hosted_handoffs WHERE recipient=? AND machine IN
            (SELECT id FROM machines WHERE workspace=?)`, member, workspace);
          // A verified domain must not undo an explicit removal on the next overview.
          await run("INSERT INTO domain_joins VALUES(?,?,?) ON CONFLICT DO NOTHING", workspace, member, now());
          await unassign(store, workspace, member);
          await run("DELETE FROM member_details WHERE workspace=? AND member=?", workspace, member);
          await run('DELETE FROM members WHERE workspace=? AND "user"=?', workspace, member);
        }
      }
      await recordActivity(store, action, user.id, { workspace });
    });
    if (!pending) return {};

    // Release the workspace lock before contacting the mail provider. Only failed addresses need retrying.
    const failures = await Promise.all(pending.map(async ({ email, code }) => {
      try {
        await mail({ email, invitation: `https://carbonhq.sh/open/invite.html#${code}` });
      } catch {
        await run("DELETE FROM invites WHERE workspace=? AND token=?", workspace, hash(code));
        return email;
      }
    }));
    return { failed: failures.filter(Boolean) };
  };
}
