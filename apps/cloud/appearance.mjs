import { createHash } from "node:crypto";
import { requireThat } from "./plans.mjs";

export const appearanceSchema = `
  CREATE TABLE IF NOT EXISTS appearance (
    owner TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL DEFAULT 0, preferences TEXT, active TEXT
  );
  CREATE TABLE IF NOT EXISTS wallpapers (
    owner TEXT REFERENCES appearance(owner) ON DELETE CASCADE,
    id TEXT NOT NULL, image TEXT NOT NULL, PRIMARY KEY(owner,id)
  );`;

export const uploadLimit = 7 * 1024 * 1024;

function imageId(image) {
  requireThat(typeof image === "string" && image.length < uploadLimit, "Choose an image up to 5 MB.");
  const [type, encoded] = image.split(",", 2);
  const bytes = Buffer.from(encoded ?? "", "base64");
  const signatures = {
    "data:image/png;base64": "89504e470d0a1a0a",
    "data:image/jpeg;base64": "ffd8ff",
    "data:image/gif;base64": "47494638",
    "data:image/webp;base64": "52494646",
  };
  requireThat(Object.hasOwn(signatures, type) && bytes.length <= 5 * 1024 * 1024 &&
    bytes.toString("hex", 0, 8).startsWith(signatures[type]) &&
    (!type.includes("webp") || bytes.toString("ascii", 8, 12) === "WEBP") &&
    type + "," + bytes.toString("base64") === image, "Choose a PNG, JPEG, GIF or WebP up to 5 MB.");
  return createHash("sha256").update(bytes).digest("hex");
}

export async function appearance(store, owner, data, upload = false) {
  requireThat(data?.owner === owner, "Sign in again to sync appearance.", 403);
  const { op, id } = data;
  if (upload) requireThat(op === "save", "Expected a wallpaper.");
  else requireThat(["read", "write", "list", "get", "remove"].includes(op), "Unknown appearance action.");
  if (op === "get") {
    const row = await store.one("SELECT image FROM wallpapers WHERE owner=? AND id=?", owner, id);
    requireThat(row, "Wallpaper no longer available.", 404);
    return row;
  }
  if (op === "list") return store.all("SELECT id FROM wallpapers WHERE owner=? ORDER BY id", owner);
  if (op === "read") {
    const row = await store.one("SELECT revision,preferences,active FROM appearance WHERE owner=?", owner);
    return row ? { ...row, preferences: JSON.parse(row.preferences) } : { revision: 0, preferences: null, active: null };
  }
  const digest = upload ? imageId(data.image) : null;
  return store.atomic(async () => {
    await store.run("INSERT INTO appearance(owner) VALUES(?) ON CONFLICT(owner) DO NOTHING", owner);
    const row = await store.one("SELECT revision,active FROM appearance WHERE owner=?" + store.lock, owner);
    if (upload) {
      const files = await store.all("SELECT id FROM wallpapers WHERE owner=?", owner);
      if (!files.some(f => f.id === digest)) {
        requireThat(files.length < 10, "Remove a wallpaper before saving another.", 409);
        await store.run("INSERT INTO wallpapers(owner,id,image) VALUES(?,?,?)", owner, digest, data.image);
      }
      return { id: digest };
    }
    if (op === "remove") {
      await store.run("DELETE FROM wallpapers WHERE owner=? AND id=?", owner, id);
      if (row.active === id) await store.run("UPDATE appearance SET active=NULL, revision=revision+1 WHERE owner=?", owner);
      return {};
    }
    const { preferences, active, revision } = data;
    requireThat(revision === row.revision, "Appearance changed on another device.", 409);
    requireThat(active === null || (typeof active === "string" &&
      await store.one("SELECT id FROM wallpapers WHERE owner=? AND id=?", owner, active)), "Select a saved wallpaper.");
    requireThat(preferences && typeof preferences === "object" && !Array.isArray(preferences) &&
      JSON.stringify(preferences).length <= 32768, "Check appearance settings.");
    await store.run("UPDATE appearance SET preferences=?,active=?,revision=revision+1 WHERE owner=?",
      JSON.stringify(preferences), active, owner);
    return { revision: revision + 1 };
  });
}
