import { describe, expect, it } from "vitest";

import { fitting, standing } from "./agentLogins";
import type { SavedLogin } from "./passwords";

const login = (id: string, rest: Partial<SavedLogin> = {}): SavedLogin => ({
  id, origin: "https://a.test", username: id, provider: null, hasCode: false, url: "", title: "", icon: "",
  agents: "ask", used: 0, agentUsed: 0, created: 0, edited: 0, ...rest,
});
const ids = (logins: SavedLogin[]) => logins.map((l) => l.id);

describe("logins agents use on their own", () => {
  it("never offers a login kept from agents, or one that cannot fill the form", () => {
    const logins = [login("ada"), login("kept", { agents: "never" }), login("google", { provider: "Google" }), login("code", { hasCode: true })];
    expect(ids(fitting({ login: "password" }, logins))).toEqual(["ada", "code"]);
    expect(ids(fitting({ login: "code" }, logins))).toEqual(["code"]);
    expect(fitting({ login: null }, logins)).toEqual([]);
    expect(fitting({}, logins)).toEqual([]);
  });

  it("goes ahead with one standing login and asks between two", () => {
    const signIn = { login: "password", signsIn: true } as const;
    expect(standing(signIn, [login("ada"), login("bot", { agents: "always" })])?.id).toBe("bot");
    expect(standing(signIn, [login("ada")])).toBeNull();
    expect(standing(signIn, [login("a", { agents: "always" }), login("b", { agents: "always" })])).toBeNull();
  });

  it("asks about a form that may do more than sign in", () => {
    const bot = [login("bot", { agents: "always" })];
    expect(standing({ login: "password", signsIn: false }, bot)).toBeNull();
    expect(standing({ login: "password" }, bot)).toBeNull();
  });
});
