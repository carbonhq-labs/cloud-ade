import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const script = readFileSync(new URL("../../src-tauri/src/browser/secret_form.js", import.meta.url), "utf8");

function page() {
  const form = {
    action: "https://example.com/login", method: "post", isConnected: true,
    reportValidity: () => true,
    requestSubmit: () => { submissions.push(input.value); },
  };
  class Input {
    type = "password";
    name = "password";
    id = "";
    autocomplete = "";
    placeholder = "";
    getAttribute() { return null; }
    form = form;
    disabled = false;
    readOnly = false;
    isConnected = true;
    style = {};
    private text = "";
    get value() { return this.text; }
    set value(value: string) { this.text = value; }
    checkVisibility() { return true; }
    setAttribute() {}
    dispatchEvent() {}
  }
  class Button {
    type = "submit";
    disabled = false;
    form = form;
    isConnected = true;
    innerText = "Sign in";
    checkVisibility() { return true; }
    getAttribute() { return null; }
  }
  const input = new Input();
  const button = new Button();
  const submissions: string[] = [];
  const window = {};
  const target = { origin: "https://example.com", fields: [{ name: "PASSWORD", selector: "#password" }], submit: "button" };
  const globals = {
    window, location: { origin: target.origin, protocol: "https:", href: `${target.origin}/login` },
    document: { querySelectorAll: (selector: string) => selector === "#password" ? [input] : [button] },
    HTMLInputElement: Input, HTMLButtonElement: Button, URL, Event,
  };
  const run = (request: object, nonce: string) => runInNewContext(`(${script})(request, nonce)`, { ...globals, request: { sessionId: "session", target, ...request }, nonce });
  return { run, form, input, submissions, globals };
}

type Drawn = { type?: string; name?: string; autocomplete?: string; label?: string };

/// A form of these inputs, with the agent asking for the first `asked.length`.
function form(asked: [name: string, label?: string][], inputs: Drawn[]) {
  const form = { action: "https://a.test/login", method: "post", isConnected: true, reportValidity: () => true, requestSubmit: () => undefined };
  class Input {
    type = "text"; name = ""; id = ""; autocomplete = ""; placeholder = ""; labels: { innerText: string }[] = [];
    form = form; disabled = false; readOnly = false; isConnected = true; style = {}; value = "";
    constructor(drawn: Drawn) {
      const { label, ...rest } = drawn;
      Object.assign(this, rest);
      if (label) this.labels = [{ innerText: label }];
    }
    checkVisibility() { return true; }
    getAttribute() { return null; }
    setAttribute() {}
    dispatchEvent() {}
  }
  Object.defineProperty(Input.prototype, "value", { set(value) { this.typed = value; }, get() { return this.typed; } });
  class Button { type = "submit"; form = form; isConnected = true; innerText = "Go"; checkVisibility() { return true; } getAttribute() { return null; } }
  const drawn = inputs.map((input) => new Input(input));
  for (const input of drawn) delete (input as { value?: string }).value;
  const button = new Button();
  const target = { origin: "https://a.test", fields: asked.map(([name], i) => ({ name, selector: `#${i}` })), submit: "button" };
  const globals = {
    window: {}, location: { origin: target.origin, protocol: "https:", href: "https://a.test/login" },
    document: { querySelectorAll: (selector: string) =>
      selector === "button" ? [button] : selector === "input[type=password]" ? drawn.filter((el) => el.type === "password") : [drawn[Number(selector.slice(1))]] },
    HTMLInputElement: Input, HTMLButtonElement: Button, URL, Event,
  };
  const run = (request: object) => runInNewContext(`(${script})(request, "n")`, { ...globals, request: { target, asked: asked.map(([name, label = ""]) => ({ name, label })), ...request } });
  return { run, drawn: drawn as unknown as { typed?: string; name: string; type: string }[], login: () => run({ action: "prepare" }).login };
}

const USER = { name: "user" };
const PASSWORD = { type: "password", name: "password" };
const OTP = { name: "otp" };

describe("what a saved login may fill", () => {
  it("reads it off the form", () => {
    expect(form([["USERNAME"], ["PASSWORD"]], [USER, PASSWORD]).login()).toBe("password");
    expect(form([["SECRET"]], [PASSWORD, USER]).login()).toBe("password");
    expect(form([["OTP"]], [OTP]).login()).toBe("code");
    expect(form([["ONE_TIME_PASSWORD"]], [{ autocomplete: "one-time-code" }]).login()).toBe("code");
    expect(form([["TOKEN"]], [{ type: "password", label: "Verification code" }]).login()).toBe("code");
  });

  it("leaves anything unclear to the reader", () => {
    const unclear: [asked: [string, string?][], inputs: Drawn[]][] = [
      [[["POSTCODE"]], [{ name: "postcode" }]],
      [[["CODE"]], [{ type: "password", name: "p" }]],
      [[["VALUE", "Your one-time code"]], [{ type: "password", name: "p" }]],
      [[["PIN"]], [{ type: "password", name: "pin" }]],
      [[["newPassword"]], [{ type: "password", name: "newPassword" }]],
      [[["PASSWORD"]], [{ type: "password", autocomplete: "new-password" }]],
      [[["PASSWORD"]], [PASSWORD, { type: "password", name: "p2" }]],
      [[["PASSWORD"], ["CODE"]], [PASSWORD, { name: "code" }]],
      [[["PASSWORD"], ["OTP"]], [PASSWORD, OTP]],
      [[["CARD"]], [{ name: "card" }]],
      [[["USERNAME"]], [USER, PASSWORD]],
      [[["PASSWORD"]], [OTP]],
    ];
    for (const [asked, inputs] of unclear) expect([asked, form(asked, inputs).login()]).toEqual([asked, null]);
  });

  it("fills what was approved, and refuses a form that turned into another", () => {
    const f = form([["USERNAME"], ["PASSWORD"]], [USER, PASSWORD]);
    const prepared = f.run({ action: "prepare" });
    const login = { username: "ada", password: "synthetic" };
    expect(f.run({ action: "submit", prepared, login }).ok).toBe(true);
    expect(f.drawn.map((el) => el.typed)).toEqual(["ada", "synthetic"]);
    f.drawn[1].name = "otp";
    expect(f.run({ action: "submit", prepared, login }).ok).toBe(false);
  });
});

describe("browser secret form approvals", () => {
  it("keeps two approvals valid on the same unchanged document", () => {
    const p = page();
    const first = p.run({ action: "prepare" }, "first-request");
    const second = p.run({ action: "prepare" }, "second-request");
    expect(first.document).toBe(second.document);
    expect(p.run({ action: "submit", prepared: first, values: { PASSWORD: "first-synthetic" } }, "unused").ok).toBe(true);
    expect(p.run({ action: "submit", prepared: second, values: { PASSWORD: "second-synthetic" } }, "unused").ok).toBe(true);
    expect(p.submissions).toEqual(["first-synthetic", "second-synthetic"]);
  });

  it("still refuses a changed form destination before filling", () => {
    const p = page();
    const prepared = p.run({ action: "prepare" }, "request");
    p.form.action = "https://other.example/login";
    expect(p.run({ action: "submit", prepared, values: { PASSWORD: "synthetic" } }, "unused").ok).toBe(false);
    expect(p.input.value).toBe("");
    expect(p.submissions).toEqual([]);
  });

  it("refuses an approval after the document is replaced", () => {
    const p = page();
    const prepared = p.run({ action: "prepare" }, "request");
    p.globals.window = {};
    expect(p.run({ action: "submit", prepared, values: { PASSWORD: "synthetic" } }, "unused").ok).toBe(false);
    expect(p.input.value).toBe("");
  });
});
