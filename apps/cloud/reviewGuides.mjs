import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { now } from "./plans.mjs";

export const guideSchema = `
  CREATE TABLE IF NOT EXISTS review_guides(
    project TEXT NOT NULL REFERENCES projects ON DELETE CASCADE, pr INTEGER NOT NULL, sha TEXT NOT NULL,
    created BIGINT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(project,pr)
  );`;

/// One guide per pull request, the newest review's, sealed at rest like findings since it
/// summarizes private code.
export function reviewGuides(store, authSecret) {
  const key = hkdfSync("sha256", authSecret, "", "carbon/review-guides/v1", 32);
  const aad = (project, pr, sha) => Buffer.from(JSON.stringify([project, pr, sha]));
  async function save(project, pr, sha, guide) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(project, pr, sha));
    const body = Buffer.concat([cipher.update(JSON.stringify(guide)), cipher.final()]);
    const data = Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64");
    await store.run(`INSERT INTO review_guides(project,pr,sha,created,data) VALUES(?,?,?,?,?)
      ON CONFLICT(project,pr) DO UPDATE SET sha=excluded.sha,created=excluded.created,data=excluded.data`,
    project, pr, sha, now(), data);
  }
  async function read(project, pr) {
    const row = await store.one("SELECT * FROM review_guides WHERE project=? AND pr=?", project, pr);
    if (!row) return null;
    const bytes = Buffer.from(row.data, "base64");
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAAD(aad(project, pr, row.sha));
    cipher.setAuthTag(bytes.subarray(12, 28));
    const guide = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
    return { ...guide, pr, sha: row.sha, created: Number(row.created) };
  }
  return { save, read };
}
