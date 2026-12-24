import { describe, expect, it } from "vitest";

import { fitting, loginAskedFor, standing } from "./agentLogins";
import type { SavedLogin } from "./passwords";

const asks = (...fields: [name: string, selector: string][]) => ({
  fields: fields.map(([name]) => ({ name, label: name })),
  target: { kind: "browser" as const, origin: "https://a.test", fields: fields.map(([name, selector]) => ({ name, selector })), submit: "button" },
});
const login = (id: string, rest: Partial<SavedLogin> = {}): SavedLogin => ({
  id, origin: "https://a.test", username: id, provider: null, hasCode: false, url: "", title: "", icon: "",
  agents: "ask", used: 0, agentUsed: 0, created: 0, edited: 0, ...rest,
});
const ids = (logins: SavedLogin[]) => logins.map((l) => l.id);

describe("logins agents use on their own", () => {
  it("reads a sign-in from what the agent called its fields", () => {
    expect(loginAskedFor(asks(["USERNAME", "#user"], ["PASSWORD", "#pw"]))).toBe("password");
    expect(loginAskedFor(asks(["SECRET", "input[name=password]"]))).toBe("password");
    expect(loginAskedFor(asks(["OTP", "#otp"]))).toBe("code");
    expect(loginAskedFor(asks(["ONE_TIME_PASSWORD", "#t"]))).toBe("code");
  });

  it("leaves anything else to the reader", () => {
    expect(loginAskedFor(asks(["CARD_NUMBER", "#card"]))).toBeNull();
    expect(loginAskedFor(asks(["PASSWORD", "#a"], ["NEW_PASSWORD", "#b"], ["AGAIN", "#c"]))).toBeNull();
    expect(loginAskedFor({ fields: [{ name: "PASSWORD", label: "" }], target: { kind: "command", command: [] } })).toBeNull();
  });

  it("never offers a login kept from agents, or one that cannot fill the form", () => {
    const logins = [login("ada"), login("kept", { agents: "never" }), login("google", { provider: "Google" }), login("code", { hasCode: true })];
    expect(ids(fitting(asks(["PASSWORD", "#pw"]), logins))).toEqual(["ada", "code"]);
    expect(ids(fitting(asks(["OTP", "#otp"]), logins))).toEqual(["code"]);
  });

  it("goes ahead with one standing login and asks between two", () => {
    expect(standing([login("ada"), login("bot", { agents: "always" })])?.id).toBe("bot");
    expect(standing([login("ada")])).toBeNull();
    expect(standing([login("a", { agents: "always" }), login("b", { agents: "always" })])).toBeNull();
  });
});
