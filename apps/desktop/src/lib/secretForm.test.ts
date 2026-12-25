import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const script = readFileSync(new URL("../../src-tauri/src/browser/secret_form.js", import.meta.url), "utf8");

function page() {
  const form = {
    action: "https://example.com/login", method: "post", isConnected: true, innerText: "", getAttribute: () => null,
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
    document: { title: "Sign in", body: { childNodes: [] }, getElementById: () => null, querySelectorAll: (selector: string) => selector === "#password" ? [input] : selector === "button" ? [button] : [] },
    HTMLInputElement: Input, HTMLButtonElement: Button, URL, Event, getComputedStyle: () => ({ content: "none", visibility: "visible", whiteSpace: "pre" }),
  };
  const run = (request: object, nonce: string) => runInNewContext(`(${script})(request, nonce)`, { ...globals, request: { sessionId: "session", target, ...request }, nonce });
  return { run, form, input, submissions, globals };
}

/// What the button says and what the page around the form does.
type Around = { button?: string; path?: string; action?: string; title?: string; heading?: string; text?: string; sends?: Record<string, string>; named?: { name: string; value: string } };

type Drawn = { type?: string; name?: string; autocomplete?: string; label?: string; placeholder?: string; describedBy?: string };

/// A form of these inputs, with the agent asking for the first `asked.length`.
function form(asked: [name: string, label?: string][], inputs: Drawn[], around: Around = {}) {
  const { button: says = "Go", path = "/login", action = "/login", title = "", heading = "", text = "", sends = {}, named = { name: "", value: "" } } = around;
  const form = { action: `https://a.test${action}`, method: "post", isConnected: true, innerText: "", getAttribute: () => null, reportValidity: () => true, requestSubmit: () => undefined };
  class Input {
    localName = "input"; type = "text"; name = ""; id = ""; autocomplete = ""; placeholder = ""; labels: { innerText: string; textContent: string }[] = []; describedBy = "";
    form = form; disabled = false; readOnly = false; isConnected = true; style = {}; value = "";
    constructor(drawn: Drawn) {
      const { label, ...rest } = drawn;
      Object.assign(this, rest);
      if (label) this.labels = [{ innerText: label, textContent: label }];
    }
    checkVisibility() { return true; }
    getAttribute(name: string) { return name === "aria-describedby" && this.describedBy ? "hint missing" : null; }
    setAttribute() {}
    dispatchEvent() {}
  }
  Object.defineProperty(Input.prototype, "value", { set(value) { this.typed = value; }, get() { return this.typed; } });
  class Button { localName = "button"; type = "submit"; form = form; isConnected = true; innerText = says; checkVisibility() { return true; } getAttribute() { return null; } }
  const drawn = inputs.map((input) => new Input(input));
  for (const input of drawn) delete (input as { value?: string }).value;
  const button = Object.assign(new Button(), named);
  const target = { origin: "https://a.test", fields: asked.map(([name], i) => ({ name, selector: `#${i}` })), submit: "button" };
  const globals = {
    window: {}, location: { origin: target.origin, protocol: "https:", hostname: "a.test", href: `https://a.test${path}` },
    document: { title, body: { childNodes: [{ nodeType: 3, data: `${heading}\n${text}` }] }, getElementById: (id: string) => id === "hint" ? { textContent: drawn[0].describedBy } : null, querySelectorAll: (selector: string) =>
      selector === "button" ? [button] : selector === "*" ? [...drawn, button] : selector.startsWith("a[href]") ? [button] : selector === "input[type=password]" ? drawn.filter((el) => el.type === "password") : [drawn[Number(selector.slice(1))]] },
    HTMLInputElement: Input, HTMLButtonElement: Button, URL, Event, getComputedStyle: () => ({ content: "none", visibility: "visible", whiteSpace: "pre" }),
    // As a browser counts it: the button pressed is sent too, where it has a name.
    FormData: class extends Array<[string, string]> {
      constructor(_: unknown, by: { name: string; value: string }) {
        super();
        for (const input of drawn) if (input.name) this.push([input.name, input.value ?? ""]);
        this.push(...Object.entries(sends));
        if (by.name) this.push([by.name, by.value]);
      }
    },
  };
  const run = (request: object) => runInNewContext(`(${script})(request, "n")`, { ...globals, request: { target, asked: asked.map(([name, label = ""]) => ({ name, label })), ...request } });
  return { run, drawn: drawn as unknown as { typed?: string; name: string; type: string }[], button, login: () => run({ action: "prepare" }).login, signsIn: () => run({ action: "prepare" }).signsIn };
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

describe("what Always allow may answer", () => {
  const signsIn = (around: Around, asked: [string][] = [["PASSWORD"]], inputs: Drawn[] = [PASSWORD]) => form(asked, inputs, around).signsIn();

  it("takes a form that signs in at both ends", () => {
    for (const button of ["Sign in", "Log In", "LOGIN", "Continue", "Log in securely", "Sign in with password"]) expect([button, signsIn({ button })]).toEqual([button, true]);
    const ways = [
      ["/login", "/session"], ["/login", "/sessions"], ["/sign-in/password", "/sign-in/password"], ["/users/sign_in", "/users/sign_in"], ["/wp-login.php", "/wp-login.php"],
      ["/v3/signin/challenge/pwd", "/v3/signin/challenge/pwd"], ["/acme/signIn", "/api/v1/authenticate"], ["/sessions/new", "/sessions"], ["/login", "/login?next=/projects"],
    ];
    for (const [path, action] of ways) expect([path, action, signsIn({ button: "Continue", path, action })]).toEqual([path, action, true]);
    expect(signsIn({ button: "Verify", path: "/sessions/two-factor/app", action: "/sessions/two-factor", text: "Authentication code\nForgot password?" }, [["OTP"]], [OTP])).toBe(true);
    expect(signsIn({ named: { name: "commit", value: "Log in" }, sends: { csrf: "q8Zk2", remember: "1", locale: "en" } })).toBe(true);
  });

  it("leaves a password that confirms something else to the reader", () => {
    const other: Around[] = [
      { button: "Delete account" }, { button: "Confirm" }, { button: "Transfer ownership" }, { button: "Pay now" }, { button: "" },
      { button: "Continue", path: "/account" }, { button: "Continue", path: "/login", action: "/account/delete" },
      { button: "Continue", heading: "Delete your account" }, { button: "Sign in", heading: "Delete your account" },
      { button: "Sign in", text: "Sign in to authorize Example to use your account" }, { button: "Sign in", path: "/sudo" },
      { button: "Log in", title: "Close your account" }, { button: "Verify", path: "/settings/sessions" },
      { button: "Sign in and cancel subscription" }, { button: "Anmelden" },
      { button: "Sign in to change your email", heading: "Change email address", path: "/account/email", action: "/account/email/change" },
      { button: "Sign in to change your email" }, { button: "Sign in", path: "/account/email", action: "/account/email/change" },
      { button: "Sign in", heading: "Change email address" }, { button: "Sign in", path: "/", action: "/x" },
      { button: "Continue", heading: "Sign out of all other sessions", path: "/account/sessions", action: "/account/sessions/end-all" },
      { button: "Continue", path: "/account/sessions/verify", action: "/account/sessions" }, { button: "Continue", path: "/sessions", action: "/sessions" },
      { button: "Sign in", action: "/sessions/end-all" }, { button: "Sign in", action: "/login/email/change" }, { button: "Sign in", action: "/login?action=delete_account" },
      { button: "Sign in", action: "/session?_method=delete" }, { button: "Continue", action: "/session", sends: { _method: "delete" } },
      { button: "Continue", action: "/session", named: { name: "_method", value: "delete" } }, { button: "Continue", action: "/session", named: { name: "do", value: "revoke_all" } },
      { button: "Sign in", sends: { "X-HTTP-Method-Override": "PUT" } }, { button: "Sign in", sends: { intent: "delete-account" } },
      { button: "Sign in", heading: "Keep me on this device, log out elsewhere" }, { button: "Sign in", action: "/%E0%A4%A" },
      { button: "Continue", path: "/settings/sign-in", action: "/settings/sign-in" }, { button: "Sign in", path: "/login#/account/delete" },
    ];
    for (const around of other) expect([around, signsIn(around)]).toEqual([around, false]);
  });

  it("reads the name of what it fills, and refuses another of the same name", () => {
    for (const name of ["delete_account_password", "authorize_payment", "_method"]) expect([name, signsIn({}, [["PASSWORD"]], [{ type: "password", name }])]).toEqual([name, false]);
    expect(signsIn({ named: { name: "password", value: "delete" } })).toBe(false);
    expect(signsIn({ sends: { password: "x" } })).toBe(false);
    expect(signsIn({}, [["PASSWORD"]], [{ type: "password", name: "user[password]", placeholder: "Password to delete your account" }])).toBe(false);
    const f = form([["USERNAME"], ["PASSWORD"]], [USER, { type: "password", name: "user[password]" }], { button: "Sign in" });
    const prepared = f.run({ action: "prepare" });
    expect(prepared.signsIn).toBe(true);
    expect(f.run({ action: "submit", prepared, login: { username: "ada", password: "delete account pay _method" }, alone: true }).ok).toBe(true);
  });

  it("reads all that is said about the form, however long and wherever it stands", () => {
    const warning = "Enter your password below to delete your account permanently";
    const around = { button: "Continue", path: "/login", action: "/session" };
    expect(signsIn({ ...around, text: warning })).toBe(false);
    for (const said of [{ label: warning }, { describedBy: warning }, { label: warning.slice(0, 39) }, { label: warning.slice(0, 41) }]) expect([said, signsIn(around, [["PASSWORD"]], [{ ...PASSWORD, ...said }])]).toEqual([said, false]);
    const plain = "Enter your password to sign in to your account";
    expect(signsIn({ ...around, text: "Welcome back" }, [["PASSWORD"]], [{ ...PASSWORD, label: plain, describedBy: plain }])).toBe(true);
  });

  it("looks again as it submits, for one nobody was asked about", () => {
    const f = form([["PASSWORD"]], [PASSWORD], { button: "Sign in" });
    const prepared = f.run({ action: "prepare" });
    const login = { username: "ada", password: "synthetic" };
    f.button.innerText = "Delete account";
    expect(f.run({ action: "submit", prepared, login, alone: true }).ok).toBe(false);
    expect(f.drawn[0].typed).toBeUndefined();
    expect(f.run({ action: "submit", prepared, login }).ok).toBe(true);
    f.button.innerText = "Sign in";
    expect(f.run({ action: "submit", prepared, login, alone: true }).ok).toBe(true);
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
