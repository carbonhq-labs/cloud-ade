// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const script = readFileSync("src-tauri/src/browser/secret_form.js", "utf8");
const target = { origin: "https://a.test", fields: [{ name: "PASSWORD", selector: "#p" }], submit: "#b" };

function draw({ above = "", inside = "", label = "Continue", attrs = "" }) {
  document.body.innerHTML = `${above}<form ${attrs} method="post" action="/session">${inside}<input id="p" type="password" name="password"><button type="submit" id="b">${label}</button></form>`;
}
const run = (request: object, nonce = "n") => (0, eval)(`(${script})`)({ target, asked: [{ name: "PASSWORD", label: "" }], ...request }, nonce);
const signsIn = (page: Parameters<typeof draw>[0]) => {
  draw(page);
  const prepared = run({ action: "prepare" });
  expect(prepared.ok).toBe(true);
  return prepared.signsIn;
};

beforeEach(() => {
  const { happyDOM } = window as unknown as { happyDOM: { setURL(url: string): void; settings: { enableIframePageLoading: boolean } } };
  happyDOM.setURL("https://a.test/login");
  happyDOM.settings.enableIframePageLoading = true;
  document.title = "Sign in";
  // Happy DOM draws nothing, so what is hidden is said by its style alone.
  HTMLElement.prototype.checkVisibility = function () { return this.style.display !== "none"; };
});

it("signs in alone on a page that says nothing else", () => {
  for (const above of ["", "<h1>Welcome back</h1><p>Forgot password?</p>", "<p>Don't have an account? <a href='/join'>Sign up</a></p><p>By signing in, you agree to our Terms of Service and Privacy Policy.</p>",
    "<p>Signed in as ada@example.com. Not you? <a href='/out'>Use another account</a></p>", '<img alt="GitHub logo">', '<iframe style="display:none"></iframe>', '<input type="checkbox" value="on"><label>Remember me</label>',
  ]) expect([above, signsIn({ above })]).toEqual([above, true]);
});

it("asks where the page says anything it does not know", () => {
  const closed = "Your account will be permanently closed. This cannot be undone.";
  const pages: Parameters<typeof draw>[0][] = [
    { above: `<p>${closed}</p>` }, { above: "<p>Continuing will charge your card $49.99.</p>" }, { above: "<p>Continue for £5</p>" },
    { label: "Continue — 删除账户" }, { above: "<p>Sua conta será excluída permanentemente.</p>" }, { label: "Continue 🗑" },
    { above: "<p>Enter the verification code to reset your password.</p>" }, { above: "<h1>Reset your password</h1>" }, { above: "<p>Enter the code to <a href='/reset'>reset your password</a>.</p>" },
    { above: "<nav><a href='/reset'>Reset your password</a></nav><h1>Reset your password</h1>" }, { above: "<nav style='display:none'><a href='/reset'>Reset your password</a></nav><p>Reset your password</p>" },
    { above: "<h1><a href='/reset'>Reset your password</a></h1>" }, { attrs: 'title="Reset your password"', above: "<a href='/reset'>Reset your password</a>" },
    { above: "<h1>Verify your email address: other@example.com</h1>", label: "Verify" }, { above: "<p>Password <a href='/x'>Delete account</a></p>" },
    { above: "<p>Enter your password to use other@example.com as your login email.</p>" }, { above: "<p>Enter your password to sign this statement.</p>" },
    { above: "<p>Enter your password to create a new key</p>" }, { above: "<p>Continue to sign out of all other sessions</p>" },
    { above: `<label for="p">${closed}</label>` }, { attrs: `title="${closed}"` },
    { above: `<p id="d" style="display:none">${closed}</p>`, attrs: 'aria-describedby="d"' },
  ];
  for (const page of pages) expect([page, signsIn(page)]).toEqual([page, false]);
});

it("reads what other controls show, and asks where it can't read", () => {
  const pages: Parameters<typeof draw>[0][] = [
    { inside: '<label>Action <input readonly value="Delete account"></label>' }, { above: '<input readonly value="Close account">' },
    { inside: '<select name="action"><option selected label="Delete account" value="1"></option></select>' }, { above: "<textarea>Close account</textarea>" },
    { above: '<img alt="Close account">' }, { above: '<img src="/x.png">' }, { above: "<iframe></iframe>" }, { above: "<canvas></canvas>" }, { above: "<svg><text>Close account</text></svg>" },
    { above: '<input id="d" style="display:none" value="Close account">', attrs: 'aria-describedby="d"' },
  ];
  for (const page of pages) expect([page, signsIn(page)]).toEqual([page, false]);

  for (const display of ["block", "contents"]) {
    draw({ above: "<div id=host></div>" });
    const host = document.getElementById("host")!;
    host.style.display = display;
    host.attachShadow({ mode: "open" }).innerHTML = "<p>Close account</p>";
    // A host with no box of its own answers no in Chromium.
    if (display === "contents") host.checkVisibility = () => false;
    expect([display, run({ action: "prepare" }).signsIn]).toEqual([display, false]);
  }

  draw({ above: "<p id=styled></p>" });
  const real = window.getComputedStyle.bind(window);
  const styles = vi.spyOn(window, "getComputedStyle").mockImplementation((el, at) => at === "::before" && el.id === "styled" ? { content: '"Close account"' } as CSSStyleDeclaration : real(el, at));
  expect(run({ action: "prepare" }).signsIn).toBe(false);
  styles.mockRestore();
});

describe("a sign-in nobody was asked about", () => {
  const sent = vi.fn();
  const login = { password: "synthetic" };
  const step = (action: string, prepared: object, nonce = "n") => run({ action, prepared, login, alone: true }, nonce).ok;
  const start = (page: Parameters<typeof draw>[0] = {}) => {
    draw(page);
    HTMLFormElement.prototype.requestSubmit = sent;
    sent.mockClear();
    const prepared = run({ action: "prepare" });
    expect(prepared.signsIn).toBe(true);
    return { prepared, field: document.querySelector<HTMLInputElement>("#p")! };
  };

  it("fills first, and sends only once told to", () => {
    const { prepared, field } = start();
    expect(step("submit", prepared)).toBe(true);
    expect(field.value).toBe("synthetic");
    expect(sent).not.toHaveBeenCalled();
    expect(step("commit", prepared)).toBe(true);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("sends nothing where a warning appears as it fills, or after", () => {
    for (const when of ["filling", "after"]) {
      const { prepared, field } = start({ above: "<p id=note></p>" });
      const warn = () => { document.getElementById("note")!.textContent = "Your account will be closed"; };
      if (when === "filling") field.addEventListener("input", warn);
      expect([when, step("submit", prepared)]).toEqual([when, when === "after"]);
      warn();
      expect(step("commit", prepared)).toBe(false);
      expect(sent).not.toHaveBeenCalled();
      // As Rust does after any refusal.
      run({ action: "clear" });
      expect(field.value).toBe("");
    }
  });

  it("commits only the form it filled, not another drawn like it", () => {
    const changes: Record<string, (field: HTMLInputElement, form: HTMLFormElement) => void> = {
      "another value": (field) => { field.value = "other"; },
      "another field": (field) => { field.replaceWith(Object.assign(field.cloneNode() as HTMLInputElement, { value: "typed" })); },
      "another address": (_, form) => { form.action = "/account/delete"; },
      "another form around the same field": (_, form) => { const other = form.cloneNode() as HTMLFormElement; form.replaceWith(other); other.append(...form.childNodes); },
      "a copy of it all": (field, form) => { const other = form.cloneNode(true) as HTMLFormElement; other.querySelector("input")!.value = field.value; form.replaceWith(other); },
      "another button": (_, form) => { const button = form.querySelector("button")!; button.replaceWith(button.cloneNode(true)); },
    };
    for (const [name, change] of Object.entries(changes)) {
      const { prepared, field } = start();
      expect(step("submit", prepared)).toBe(true);
      change(field, field.form!);
      expect([name, step("commit", prepared)]).toEqual([name, false]);
      run({ action: "clear" });
      expect(sent).not.toHaveBeenCalled();
      expect([name, field.value]).toEqual([name, name === "another value" ? "other" : ""]);
      if (name === "another field") expect(document.querySelector<HTMLInputElement>("#p")!.value).toBe("typed");
    }
  });

  it("commits once, after a fill of its own", () => {
    const { prepared } = start();
    expect(step("commit", prepared)).toBe(false);
    expect(step("submit", prepared)).toBe(true);
    expect(step("commit", prepared, "another")).toBe(false);
    expect(step("commit", prepared)).toBe(true);
    expect(step("commit", prepared)).toBe(false);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("sends a code the way the page writes it", () => {
    const { prepared, field } = start();
    field.addEventListener("input", () => { field.value = field.value.replace(/^(...)(?=.)/, "$1 "); }, { once: true });
    expect(step("submit", prepared)).toBe(true);
    expect(field.value).toBe("syn thetic");
    expect(step("commit", prepared)).toBe(true);
  });

  it("empties what it filled once, wherever it went, and nothing else", () => {
    const { prepared, field } = start();
    expect(step("submit", prepared)).toBe(true);
    const events = vi.fn();
    field.addEventListener("input", events);
    field.remove();
    run({ action: "clear" }, "another");
    expect(field.value).toBe("synthetic");
    run({ action: "clear" });
    expect(field.value).toBe("");
    field.value = "typed";
    run({ action: "clear" });
    expect(field.value).toBe("typed");
    expect(events).toHaveBeenCalledTimes(1);
  });
});
