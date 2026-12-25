import { describe, expect, it } from "vitest";

import type { SavedLogin } from "./passwords";
import { addressParts, arrange, loginAccount, loginName } from "./vault";

const at = (text: string) => new Date(text).getTime();
const login = (id: string, rest: Partial<SavedLogin> = {}): SavedLogin => ({
  id, origin: `https://${id}.test`, username: "ada", provider: null, hasCode: false, url: "", title: "", icon: "",
  agents: "ask", used: 0, agentUsed: 0, created: at("2026-08-10T12:00"), edited: 0, ...rest,
});
const all = [
  login("npm", { used: at("2026-12-02T12:00") }),
  login("aws", { title: "Console" }),
  login("vercel", { provider: "Google", username: "", used: at("2026-12-20T12:00") }),
  login("bank", { hasCode: true, used: at("2026-12-09T12:00") }),
];
const base = { find: "", kind: "all", order: "recent", codes: false } as const;
const drawn = (options: Partial<Parameters<typeof arrange>[1]>) =>
  arrange(all, { ...base, ...options }).map(({ title, logins }) => [title, logins.map((l) => l.id)]);

describe("the vault's list", () => {
  it("puts the site on screen first, then goes by month", () => {
    expect(drawn({ site: "https://npm.test" })).toEqual([
      ["Suggestions", ["npm"]],
      ["December 2026", ["vercel", "bank"]],
      ["August 2026", ["aws"]],
    ]);
  });

  it("goes by name when asked", () => {
    expect(drawn({ order: "name" })).toEqual([[null, ["bank", "aws", "npm", "vercel"]]]);
    expect(drawn({ order: "name", site: "https://npm.test" }).map(([title]) => title)).toEqual(["Suggestions", "Everything else"]);
  });

  it("searches the name, the site, the account and the service", () => {
    expect(drawn({ find: "console" })).toEqual([[null, ["aws"]]]);
    expect(drawn({ find: " GOOGLE" })).toEqual([[null, ["vercel"]]]);
    expect(drawn({ find: "bank.test" })).toEqual([[null, ["bank"]]]);
    expect(drawn({ find: "nothing" })).toEqual([]);
  });

  it("narrows to one kind", () => {
    expect(drawn({ kind: "providers" })).toEqual([["December 2026", ["vercel"]]]);
    expect(drawn({ codes: true })).toEqual([["December 2026", ["bank"]]]);
    expect(drawn({ kind: "passwords", order: "name" })).toEqual([[null, ["bank", "aws", "npm"]]]);
  });

  it("names a login by its page, else its site", () => {
    expect(all.map(loginName)).toEqual(["npm.test", "Console", "vercel.test", "bank.test"]);
    expect(loginAccount(all[2])).toBe("Google sign-in");
    expect(loginAccount(login("x", { username: "" }))).toBe("No username");
  });

  it("sets the site apart in an address", () => {
    const origin = "https://www.npmjs.com";
    expect(addressParts(login("n", { origin, url: `${origin}/signup` }))).toEqual({ before: "www.", site: "npmjs.com", after: "/signup" });
    expect(addressParts(login("n", { origin, url: "https://evil.test/signup" })).after).toBe("");
    expect(addressParts(login("n", { origin: "http://localhost:3000", url: "http://localhost:3000/" }))).toEqual({ before: "", site: "localhost:3000", after: "" });
  });
});
