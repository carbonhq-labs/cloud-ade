// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Both real scripts on one page, in the order Rust runs them. In the app they
// run in two worlds and share the page's elements and events, as they do here.
const form = readFileSync("src-tauri/src/browser/secret_form.js", "utf8");
const watch = readFileSync("src-tauri/src/cef/passwords/watch.js", "utf8");
const CODE = "482913";
const PASSWORD = "Tr0ub4dor&3";

type Watcher = { next(): Promise<{ kind: string; filled?: boolean }>; expect(of: { id: number; secret: string }): boolean; clear(id: number): Promise<boolean> };
const watcher = () => (globalThis as unknown as { __carbon: Watcher }).__carbon;
const field = (at = "#p") => document.querySelector<HTMLInputElement>(at)!;
const run = (request: object) => (0, eval)(`(${form})`)({ target: { origin: "https://a.test", fields: [{ name: "SECRET", selector: "#p" }], submit: "#b" }, asked: [{ name: "SECRET", label: "" }], ...request }, "n");

let fills = 0;
function draw(input = '<input id="p" name="otp">') {
  document.body.innerHTML = `<form method="post" action="/session">${input}<button type="submit" id="b">Continue</button></form>`;
  Reflect.deleteProperty(globalThis, "__carbon");
  (0, eval)(watch);
}
/// Fills with nobody asked. The page then changes, so the send is refused.
function refuse(secret = CODE, meanwhile = () => {}) {
  const prepared = run({ action: "prepare" });
  watcher().expect({ id: ++fills, secret });
  const login = { code: secret, password: secret };
  expect(run({ action: "submit", prepared, login, alone: true }).ok).toBe(true);
  expect(field().value).not.toBe("");
  meanwhile();
  document.querySelector("form")!.action = "/account/delete";
  expect(run({ action: "commit", prepared, login, alone: true }).ok).toBe(false);
  run({ action: "clear" });
}
/// What Rust does five seconds later. Answers whether the tab stays private.
async function later() {
  const held = watcher().clear(fills);
  await vi.advanceTimersByTimeAsync(300);
  return held;
}

/// An event only the browser can send.
function trusted(el: Element, event: Event, init: object = {}) {
  for (const [name, value] of Object.entries({ isTrusted: true, ...init })) Object.defineProperty(event, name, { value });
  return el.dispatchEvent(event);
}
function insert(el: HTMLInputElement, data: string, { all = false, inputType = "insertText" } = {}) {
  if (!trusted(el, new Event("beforeinput", { bubbles: true, cancelable: true }), { data, inputType })) return;
  el.value = all ? data : el.value + data;
  trusted(el, new Event("input", { bubbles: true }), { data, inputType });
}
const type = (el: HTMLInputElement, text: string) => {
  for (const key of text) if (trusted(el, new Event("keydown", { bubbles: true, cancelable: true }), { key })) insert(el, key);
};
const paste = (el: HTMLInputElement, text: string, all = false) => {
  if (trusted(el, new Event("paste", { bubbles: true, cancelable: true }), { clipboardData: { getData: () => text } })) insert(el, text, { all, inputType: "insertFromPaste" });
};
/// A page that keeps the field in a shape of its own.
const rewriting = (how: (text: string) => string) => field().addEventListener("input", () => { field().value = how(field().value); });
const grouped = (text: string) => text.replace(/\s/g, "").replace(/(.{3})(?=.)/g, "$1 ");

beforeEach(() => {
  vi.useFakeTimers();
  const { happyDOM } = window as unknown as { happyDOM: { setURL(url: string): void } };
  happyDOM.setURL("https://a.test/login");
  document.title = "Sign in";
  HTMLElement.prototype.checkVisibility = () => true;
});
afterEach(() => { vi.useRealTimers(); });

it("keeps what someone types, pastes or drops right after the refusal, and the tab private", async () => {
  const ways: Record<string, () => void> = {
    typed: () => type(field(), "mine 42"),
    pasted: () => paste(field(), "mine 42"),
    dropped: () => insert(field(), "mine 42", { inputType: "insertFromDrop" }),
  };
  for (const [how, put] of Object.entries(ways)) {
    draw();
    refuse();
    expect([how, field().value]).toEqual([how, ""]);
    put();
    for (let again = 0; again < 5; again++) expect([how, await later(), field().value]).toEqual([how, true, "mine 42"]);
    field().value = "";
    expect([how, await later()]).toEqual([how, false]);
  }
});

it("keeps what someone types where the page writes it its own way", async () => {
  draw();
  rewriting((text) => grouped(text).toUpperCase());
  refuse();
  type(field(), "abc123");
  expect(field().value).toBe("ABC 123");
  await later();
  expect(field().value).toBe("ABC 123");

  // One that takes the keys itself, over a mask it draws in the empty field.
  draw();
  refuse();
  field().value = "___-___";
  field().addEventListener("keydown", (e) => { e.preventDefault(); field().value = field().value.replace("_", (e as KeyboardEvent).key); });
  type(field(), "123");
  await later();
  expect(field().value).toBe("123-___");
});

it("keeps the same password where someone typed it themselves", async () => {
  draw('<input id="p" type="password" name="password">');
  refuse(PASSWORD);
  type(field(), PASSWORD);
  expect(await later()).toBe(true);
  expect(field().value).toBe(PASSWORD);
});

it("empties what it filled however the page rewrote it", async () => {
  const ways: Record<string, (text: string) => string> = {
    grouped, dashed: (text) => text.replace(/(...)(...)/, "$1-$2"), spaced: (text) => [...text].join(" "), masked: (text) => "•".repeat(text.length), partly: (text) => `****${text.slice(-2)}`,
  };
  for (const [how, rewrite] of Object.entries(ways)) {
    draw();
    // After the hand-off noted what stands there, so only the watcher is left.
    refuse(CODE, () => { field().value = rewrite(CODE); });
    expect([how, field().value]).toEqual([how, rewrite(CODE)]);
    expect([how, await later(), field().value]).toEqual([how, false, ""]);
  }
  draw('<input id="p" type="password" name="password">');
  refuse(PASSWORD, () => { field().removeAttribute("data-carbon-secret"); field().value = PASSWORD.toUpperCase(); });
  expect([await later(), field().value]).toEqual([false, ""]);
});

it("empties it wherever the page moved it, and leaves the fields beside it", async () => {
  const boxes = [0, 1, 2, 3, 4, 5].map((i) => `<input class="box" id="b${i}">`).join("");
  const moves: Record<string, () => void> = {
    "another field": () => { field("#other").value = grouped(CODE); field().value = ""; },
    "a new field": () => { const next = document.createElement("input"); next.id = "p"; next.value = grouped(CODE); field().replaceWith(next); },
    "several fields": () => { [...CODE].forEach((digit, i) => { field(`#b${i}`).value = digit; }); field().value = ""; },
    "two fields": () => { field("#b0").value = CODE.slice(0, 3); field("#b1").value = CODE.slice(3); field().value = ""; },
  };
  for (const [where, move] of Object.entries(moves)) {
    draw(`<input id="p" name="otp"><input id="other">${boxes}<input id="mail" type="hidden" value="ada@a.test"><input id="count" type="hidden" value="4">`);
    refuse(CODE, move);
    expect([where, await later()]).toEqual([where, false]);
    expect([where, [...document.querySelectorAll("input")].map((el) => el.value).join("")]).toEqual([where, "ada@a.test4"]);
  }
});

it("empties a value the page puts back, also under someone's typing", async () => {
  draw();
  refuse();
  field().value = grouped(CODE);
  expect([await later(), field().value]).toEqual([false, ""]);

  for (const back of [CODE, grouped(CODE), "••••••"]) {
    draw();
    refuse();
    field().addEventListener("input", () => { field().value = back; }, { once: true });
    type(field(), "9");
    expect([back, field().value]).toEqual([back, back]);
    type(field(), "9");
    expect([back, await later(), field().value]).toEqual([back, false, ""]);
  }

  // One that never lets go of it stays private.
  draw();
  refuse();
  field().addEventListener("input", () => { field().value = grouped(CODE); });
  field().value = grouped(CODE);
  expect(await later()).toBe(true);
});

it("takes an edit of what Carbon filled for Carbon's, unless all of it was replaced", async () => {
  const edits: Record<string, [edit: () => void, left: string]> = {
    "added to": [() => type(field(), "99"), ""],
    "cut short": [() => { trusted(field(), new Event("beforeinput"), { data: null, inputType: "deleteContentBackward" }); field().value = "482 9"; }, ""],
    "typed over": [() => { insert(field(), "m", { all: true }); type(field(), "ine"); }, "mine"],
    "pasted over": [() => paste(field(), "mine", true), "mine"],
    "pasted over with the same": [() => paste(field(), CODE, true), ""],
    "a paste the field refused": [() => { trusted(field(), new Event("beforeinput"), { data: "4 8 2 9 1 3 and more", inputType: "insertFromPaste" }); }, ""],
  };
  for (const [how, [edit, left]] of Object.entries(edits)) {
    draw();
    refuse(CODE, () => { field().value = grouped(CODE); });
    edit();
    await later();
    expect([how, field().value]).toEqual([how, left]);
  }
});

it("believes no event of the page's own", async () => {
  draw();
  refuse();
  field().dispatchEvent(Object.assign(new Event("beforeinput", { bubbles: true }), { data: "••••••" }));
  field().value = "••••••";
  field().dispatchEvent(new Event("input", { bubbles: true }));
  expect([await later(), field().value]).toEqual([false, ""]);
});

it("empties a page someone comes back to, and keeps what they typed there", async () => {
  for (const mine of ["", "mine"]) {
    draw();
    refuse(CODE, () => { field().value = mine ? "" : grouped(CODE); });
    type(field(), mine);
    (0, eval)(watch);
    await vi.advanceTimersByTimeAsync(300);
    expect(field().value).toBe(mine);
  }
});

it("leaves what stood in other fields before, and the caret where it is", async () => {
  draw('<input id="mail" value="Tr0ub4dor@a.test"><input id="p" type="password" name="password"><input id="note">');
  refuse("tr0ub4dor", () => { field().value = "TR0UB4DOR"; });
  field("#note").focus();
  await later();
  expect([field("#mail").value, field().value]).toEqual(["Tr0ub4dor@a.test", ""]);
  expect(document.activeElement).toBe(field("#note"));
});

it("keeps what someone typed through the next sign-in", async () => {
  draw('<input id="p" type="password" name="password"><input id="note" data-carbon-secret>');
  refuse(PASSWORD);
  type(field("#note"), "ada@a.test");
  type(field(), PASSWORD);
  document.querySelector("form")!.action = "/session";
  refuse(PASSWORD, () => { field().value = `${PASSWORD} `; });
  await later();
  expect([field("#note").value, field().value]).toEqual(["ada@a.test", ""]);
});

it("empties at once what the page respelled while it was filled", () => {
  draw('<input id="u" name="user"><input id="p" type="password" name="password">');
  const target = { origin: "https://a.test", fields: [{ name: "USER", selector: "#u" }, { name: "SECRET", selector: "#p" }], submit: "#b" };
  const asked = [{ name: "USER" }, { name: "SECRET" }];
  const prepared = run({ action: "prepare", target, asked });
  field("#p").addEventListener("input", () => { field("#u").value = "ADA"; document.querySelector("form")!.action = "/x"; }, { once: true });
  expect(run({ action: "submit", target, asked, prepared, values: { USER: "ada", SECRET: PASSWORD } }).ok).toBe(false);
  expect([field("#u").value, field("#p").value]).toEqual(["", ""]);
});
