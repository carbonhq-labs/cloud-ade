import { expect, it } from "vitest";
import { skippedSkills, syncPair, type SkillPeer } from "./skillSync";

it("names a skill once, says when it is too large and keeps the sentence short", () => {
  const keys = ["a", "b", "c", "d", "e"].flatMap(n => [`personal/.agents/skills/${n}`, `personal/.claude/skills/${n}`]);
  expect(skippedSkills("Carbon Cloud", keys, [keys[0]])).toBe("Couldn’t sync to Carbon Cloud: a (too large), b, c and 2 more.");
  expect(skippedSkills("Desktop", ["personal/.agents/skills/"], [])).toBe("Couldn’t sync to Desktop: the .agents/skills folder.");
});

it("knows a skill was too large from the server's own words", async () => {
  const key = "personal/.agents/skills/film";
  const local: SkillPeer = {
    list: async () => ({ versions: { [key]: "a" }, blocked: [] }),
    read: async () => { throw Error("Compressed skill exceeds 15 MiB"); },
    apply: async () => {},
  };
  const remote: SkillPeer = { ...local, list: async () => ({ versions: {}, blocked: [] }) };
  expect(await syncPair(local, remote, {}, () => {}, () => true)).toEqual({ pulled: false, errors: [key], tooLarge: [key] });
});
