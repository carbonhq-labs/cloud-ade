// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Both real scripts on one page, in the order Rust runs them. In the app they
// run in two worlds and share the page's elements and events, as they do here.
const form = readFileSync("src-tauri/src/browser/secret_form.js", "utf8");
const watch = readFileSync("src-tauri/src/cef/passwords/watch.js", "utf8");
const CODE = "482913";
const PASSWORD = "Tr0ub4dor&3";
const SECRET_FIELD = '<input id="p" type="password" name="password">';
const BOXES = [0, 1, 2, 3, 4, 5].map((i) => `<input id="b${i}">`).join("");

type Watcher = { expect(of: { id: number; secret: string }): boolean; fill(of: object): { held: boolean }; clear(id: number): Promise<boolean> };
const watcher = () => (globalThis as unknown as { __carbon: Watcher }).__carbon;
const field = (at = "#p") => document.querySelector<HTMLInputElement>(at)!;
const values = () => [...document.querySelectorAll("input")].map((el) => el.value).join("|");
const run = (request: object) => (0, eval)(`(${form})`)({ target: { origin: "https://a.test", fields: [{ name: "SECRET", selector: "#p" }], submit: "#b" }, asked: [{ name: "SECRET", label: "" }], ...request }, "n");
const spread = (text: string) => [...text].forEach((digit, i) => { field(`#b${i}`).value = digit; });

let fills = 0;
function draw(input = '<input id="p" name="otp">') {
  document.body.innerHTML = `<form method="post" action="/session">${input}<button type="submit" id="b">Continue</button></form>`;
  Reflect.deleteProperty(globalThis, "__carbon");
  (0, eval)(watch);
}
/// Fills with nobody asked. The page then changes, so the send is refused.
async function refuse(secret = CODE, meanwhile = () => {}, before?: () => void) {
  const prepared = run({ action: "prepare" });
  watcher().expect({ id: ++fills, secret });
  if (before) {
    before();
    await vi.advanceTimersByTimeAsync(1);
  }
  const login = { code: secret, password: secret };
  expect(run({ action: "submit", prepared, login, alone: true }).ok).toBe(true);
  expect(field().value).not.toBe("");
  meanwhile();
  document.querySelector("form")!.action = "/account/delete";
  expect(run({ action: "commit", prepared, login, alone: true }).ok).toBe(false);
  run({ action: "clear" });
  // Until the page's changes are told, which a browser does before any key.
  await vi.advanceTimersByTimeAsync(1);
}

/// An event only the browser can send.
function trusted(el: Element, event: Event, init: object = {}) {
  for (const [name, value] of Object.entries({ isTrusted: true, ...init })) Object.defineProperty(event, name, { value });
  return el.dispatchEvent(event);
}
const select = (el: HTMLInputElement, from = 0, to = el.value.length) => el.setSelectionRange(from, to);
/// One edit at the caret, as the browser makes it.
function edit(el: HTMLInputElement, inputType: string, data: string | null, change: (text: string, from: number, to: number) => string) {
  const [from, to] = [el.selectionStart!, el.selectionEnd!];
  if (!trusted(el, new Event("beforeinput", { bubbles: true, cancelable: true }), { data, inputType })) return;
  const left = el.value.length - to;
  el.value = change(el.value, from, to);
  select(el, el.value.length - left, el.value.length - left);
  trusted(el, new Event("input", { bubbles: true }), { data, inputType });
}
const insert = (el: HTMLInputElement, data: string, inputType = "insertText") => edit(el, inputType, data, (text, from, to) => text.slice(0, from) + data + text.slice(to));
const type = (el: HTMLInputElement, text: string) => {
  for (const key of text) if (trusted(el, new Event("keydown", { bubbles: true, cancelable: true }), { key })) insert(el, key);
};
const backspace = (el: HTMLInputElement) => edit(el, "deleteContentBackward", null, (text, from, to) => text.slice(0, from === to ? from - 1 : from) + text.slice(to));
const undoTo = (el: HTMLInputElement, was: string, inputType = "historyUndo") => edit(el, inputType, null, () => was);
const paste = (el: HTMLInputElement, text: string) => {
  if (trusted(el, new Event("paste", { bubbles: true, cancelable: true }), { clipboardData: { getData: () => text } })) insert(el, text, "insertFromPaste");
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

// At once, before the watcher has looked by itself, and as long as Rust waits.
describe.each([0, 5000])("cleaned up after %ims", (wait) => {
  /// Rust's delayed cleanup. Answers whether the tab stays private.
  async function later() {
    await vi.advanceTimersByTimeAsync(wait);
    const held = watcher().clear(fills);
    await vi.advanceTimersByTimeAsync(300);
    return held;
  }

  it("keeps what someone types, pastes, drops or has filled in, and the tab private", async () => {
    const ways: Record<string, () => void> = {
      typed: () => type(field(), "mine 42"),
      pasted: () => paste(field(), "mine 42"),
      dropped: () => insert(field(), "mine 42", "insertFromDrop"),
      autofilled: () => {
        const el = field();
        const matches = el.matches.bind(el);
        vi.spyOn(el, "matches").mockImplementation((at: string) => at === ":autofill" || matches(at));
        trusted(el, new Event("keydown", { bubbles: true }));
        el.value = "mine 42";
        trusted(el, new Event("input", { bubbles: true }));
      },
    };
    for (const [how, put] of Object.entries(ways)) {
      draw();
      await refuse();
      expect([how, field().value]).toEqual([how, ""]);
      put();
      for (let again = 0; again < 5; again++) expect([how, await later(), field().value]).toEqual([how, true, "mine 42"]);
      field().value = "";
      expect([how, await later()]).toEqual([how, false]);
    }
  });

  it("keeps what someone typed where the page then takes the mark off, or puts it back", async () => {
    const off = () => field().removeAttribute("data-carbon-secret");
    const on = () => field().setAttribute("data-carbon-secret", "");
    for (const [during, change] of [[() => {}, off], [() => {}, () => { off(); on(); }], [off, on]]) {
      draw();
      await refuse(CODE, during);
      // A second fill, over the first one's mark.
      document.querySelector("form")!.action = "/session";
      await refuse(CODE, during);
      type(field(), "my own password");
      change();
      await vi.advanceTimersByTimeAsync(1);
      await later();
      expect(field().value).toBe("my own password");
    }
  });

  it("empties a second fill, whatever the page did to the first one's mark", async () => {
    const strip = () => field().removeAttribute("data-carbon-secret");
    const orders: Record<string, [after: () => void, before: () => void, during: () => void]> = {
      "off after the first": [strip, () => {}, () => {}],
      "off before the second": [() => {}, strip, strip],
      "off during the second": [() => {}, () => {}, strip],
      "another change before the second": [() => {}, () => { field().className = "x"; }, strip],
    };
    for (const secret of [CODE, "605721"]) for (const [how, [after, before, during]] of Object.entries(orders)) {
      draw();
      await refuse();
      type(field(), secret);
      after();
      await vi.advanceTimersByTimeAsync(1);
      document.querySelector("form")!.action = "/session";
      await refuse(secret, () => { during(); field().value = grouped(secret); }, before);
      expect([secret, how, field().value]).toEqual([secret, how, grouped(secret)]);
      expect([secret, how, await later(), field().value]).toEqual([secret, how, false, ""]);
    }
  });

  it("keeps the same password typed by hand, also when it is put right in the middle", async () => {
    const ways: Record<string, () => void> = {
      typed: () => type(field(), PASSWORD),
      "a letter added": () => { type(field(), "Tr0b4dor&3"); select(field(), 3, 3); type(field(), "u"); },
      "a letter taken out": () => { type(field(), "Tr0xub4dor&3"); select(field(), 4, 4); backspace(field()); },
      "a letter replaced": () => { type(field(), "Tr0xb4dor&3"); select(field(), 3, 4); type(field(), "u"); },
    };
    for (const [how, put] of Object.entries(ways)) {
      draw(SECRET_FIELD);
      await refuse(PASSWORD);
      put();
      expect([how, field().value]).toEqual([how, PASSWORD]);
      expect([how, await later(), field().value]).toEqual([how, true, PASSWORD]);
    }
  });

  it("keeps what undo and redo bring back, but for Carbon's own", async () => {
    draw();
    await refuse();
    type(field(), "mine42");
    undoTo(field(), "");
    undoTo(field(), "mine42", "historyRedo");
    await later();
    expect(field().value).toBe("mine42");

    draw();
    await refuse();
    type(field(), "mine42");
    select(field());
    backspace(field());
    type(field(), "x");
    undoTo(field(), "mine42");
    await later();
    expect(field().value).toBe("mine42");

    for (const over of ["", "mine"]) {
      draw();
      await refuse(CODE, () => { field().value = "••••••"; });
      select(field());
      backspace(field());
      type(field(), over);
      undoTo(field(), "••••••");
      expect([over, await later(), field().value]).toEqual([over, false, ""]);
    }
  });

  it("keeps what someone types where the page writes it its own way", async () => {
    draw();
    rewriting((text) => grouped(text).toUpperCase());
    await refuse();
    type(field(), "abc123");
    expect(field().value).toBe("ABC 123");
    await later();
    expect(field().value).toBe("ABC 123");

    // One that takes the keys itself, over a mask it draws in the empty field.
    draw();
    await refuse();
    field().value = "___-___";
    field().addEventListener("keydown", (e) => { e.preventDefault(); field().value = field().value.replace("_", (e as KeyboardEvent).key); });
    type(field(), "123");
    await later();
    expect(field().value).toBe("123-___");

    // And one that puts a key in the middle.
    draw();
    await refuse();
    type(field(), "mie");
    field().addEventListener("keydown", (e) => { e.preventDefault(); field().value = "mine"; });
    type(field(), "n");
    await later();
    expect(field().value).toBe("mine");

    draw();
    await refuse();
    field().addEventListener("paste", (e) => { e.preventDefault(); field().value = "MINE"; });
    paste(field(), "mine");
    await later();
    expect(field().value).toBe("MINE");
  });

  it("keeps a new code someone pastes over the boxes Carbon's was split over", async () => {
    for (const code of ["605721", "482014"]) {
      draw(`<input id="p" name="otp">${BOXES}`);
      await refuse(CODE, () => { field().value = ""; spread(CODE); });
      field("#b0").addEventListener("paste", (e) => { e.preventDefault(); spread(code); });
      // The watcher has looked by then, and knows the boxes.
      await vi.advanceTimersByTimeAsync(300);
      select(field("#b0"));
      paste(field("#b0"), code);
      await later();
      expect(values()).toBe(["", ...code].join("|"));
    }
  });

  it("empties what it filled however the page rewrote it", async () => {
    const ways: Record<string, (text: string) => string> = {
      grouped, dashed: (text) => text.replace(/(...)(...)/, "$1-$2"), spaced: (text) => [...text].join(" "), masked: (text) => "•".repeat(text.length), partly: (text) => `****${text.slice(-2)}`,
    };
    for (const [how, rewrite] of Object.entries(ways)) {
      draw();
      // After the hand-off noted what stands there, so only the watcher is left.
      await refuse(CODE, () => { field().removeAttribute("data-carbon-secret"); field().value = rewrite(CODE); });
      expect([how, field().value]).toEqual([how, rewrite(CODE)]);
      expect([how, await later(), field().value]).toEqual([how, false, ""]);
    }
  });

  it("empties it wherever the page moved it, and leaves the fields beside it", async () => {
    const moves: Record<string, () => void> = {
      "another field": () => { field("#other").value = grouped(CODE); field().value = ""; },
      "a new field": () => { const next = document.createElement("input"); next.id = "p"; next.value = grouped(CODE); field().replaceWith(next); },
      "a copy, mark and all": () => { const next = field().cloneNode() as HTMLInputElement; next.value = "••••••"; field().replaceWith(next); },
      "a field that had it in a longer text": () => { field("#had").value = grouped(CODE); },
      "several fields": () => { spread(CODE); field().value = ""; },
      "two fields": () => { field("#b0").value = CODE.slice(0, 3); field("#b1").value = CODE.slice(3); field().value = ""; },
      "several fields, one then typed in": () => { spread(CODE); field().value = ""; type(field("#b1"), "7"); },
    };
    for (const [where, move] of Object.entries(moves)) {
      draw(`<input id="p" name="otp"><input id="other">${BOXES}<input id="mail" type="hidden" value="ada@a.test"><input id="count" type="hidden" value="4"><input id="had" type="hidden" value="no ${CODE}">`);
      await refuse(CODE, () => { if (!where.includes("longer")) field("#had").value = ""; if (!where.includes("then")) move(); });
      if (where.includes("then")) { field().value = ""; move(); }
      expect([where, await later()]).toEqual([where, false]);
      expect([where, values().replace(/^\|+/, "")]).toEqual([where, "ada@a.test|4|"]);
    }
  });

  it("keeps the tab private until the cleanup where the page hid the value at once", async () => {
    draw('<input id="p" name="otp"><input id="other">');
    await refuse(CODE, () => { field("#other").value = grouped(CODE); field().value = ""; });
    expect(await watcher().clear(-1)).toBe(true);
    field("#other").value = "";
    expect(await watcher().clear(-1)).toBe(true);
    expect(await later()).toBe(false);
  });

  it("keeps the tab private over a value the page masked and unmarked", async () => {
    draw();
    await refuse(CODE, () => { void watcher().clear(-1); field().removeAttribute("data-carbon-secret"); field().value = "••••••"; });
    expect(await watcher().clear(-1)).toBe(true);
    expect([await later(), field().value]).toEqual([false, ""]);
  });

  it("keeps the tab private for a fill still to come, whatever is in the page", async () => {
    draw();
    await refuse();
    type(field(), "mine");
    watcher().expect({ id: ++fills, secret: "605721" });
    expect(await watcher().clear(-1)).toBe(true);
    field().value = "";
    expect(await watcher().clear(-1)).toBe(true);
    expect(await later()).toBe(false);
  });

  it("empties a value the page puts back, also under someone's typing", async () => {
    draw();
    await refuse();
    field().value = grouped(CODE);
    expect([await later(), field().value]).toEqual([false, ""]);

    for (const back of [CODE, grouped(CODE), "••••••"]) {
      draw();
      await refuse();
      field().addEventListener("input", () => { field().value = back; }, { once: true });
      type(field(), "9");
      expect([back, field().value]).toEqual([back, back]);
      type(field(), "9");
      expect([back, await later(), field().value]).toEqual([back, false, ""]);
    }

    // Over digits of theirs that hold it in order, but not in one piece.
    draw();
    await refuse();
    type(field(), "48102913");
    field().value = grouped(CODE);
    field().dispatchEvent(new Event("input", { bubbles: true }));
    expect([await later(), field().value]).toEqual([false, ""]);

    // In place of an undo it does not let through.
    draw();
    await refuse();
    type(field(), "mine");
    field().addEventListener("beforeinput", (e) => {
      e.preventDefault();
      field().value = "••••••";
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
    undoTo(field(), "");
    expect([await later(), field().value]).toEqual([false, ""]);

    // One that never lets go of it stays private.
    draw();
    await refuse();
    field().addEventListener("input", () => { field().value = grouped(CODE); });
    field().value = grouped(CODE);
    expect(await later()).toBe(true);
  });

  it("takes an edit of what Carbon filled for Carbon's, unless all of it was replaced", async () => {
    const edits: Record<string, [edit: () => void, left: string, held?: string]> = {
      "added to": [() => type(field(), "99"), ""],
      "cut short": [() => backspace(field()), ""],
      "typed over": [() => { select(field()); type(field(), "mine"); }, "mine"],
      "pasted over": [() => { select(field()); paste(field(), "mine"); }, "mine"],
      "pasted over with the same": [() => { select(field()); paste(field(), CODE); }, ""],
      "the same digit typed over its own": [() => { select(field()); type(field(), "4"); }, "4", "4"],
      "a full box that took no key": [() => { trusted(field(), new Event("keydown", { bubbles: true }), { key: "4" }); }, "", "4"],
    };
    for (const [how, [change, left, holds = grouped(CODE)]] of Object.entries(edits)) {
      draw();
      await refuse(CODE, () => { field().value = holds; });
      change();
      await later();
      expect([how, field().value]).toEqual([how, left]);
    }
  });

  it("takes signs for Carbon's where its secret has them", async () => {
    for (const back of ["-./()_-", "- . / ( ) _ -"]) {
      draw(SECRET_FIELD);
      await refuse("-./()_-");
      field().value = back;
      type(field(), "a");
      await later();
      expect([back, field().value]).toEqual([back, ""]);
    }
  });

  it("believes no event of the page's own", async () => {
    const back = [...CODE].reverse().join("");
    draw();
    await refuse();
    for (const name of ["keydown", "beforeinput", "paste"]) field().dispatchEvent(Object.assign(new Event(name, { bubbles: true }), { key: back, data: back, clipboardData: { getData: () => back } }));
    field().value = back;
    field().dispatchEvent(new Event("input", { bubbles: true }));
    expect([await later(), field().value]).toEqual([false, ""]);
  });

  it("knows a short secret only as it was filled", async () => {
    draw(`${SECRET_FIELD}<input id="moved"><input id="note">`);
    await refuse("ab-1", () => { field("#moved").value = "ab-1"; field("#note").value = "Lab 12"; });
    expect([await later(), values()]).toEqual([false, "||Lab 12"]);
  });

  it("leaves other fields that only contain the value", async () => {
    // There before, one of them edited since: the tab opens as if they were not.
    draw(`<input id="mail" value="ada-tr0ub4dor@a.tst"><input id="kept" value="Tr0ub4dor"><input id="note">${SECRET_FIELD}`);
    field("#mail").type = field("#kept").type = "hidden";
    await refuse("tr0ub4dor", () => { field().value = "TR0UB4DOR"; });
    field("#mail").type = "text";
    select(field("#mail"), 17, 17);
    type(field("#mail"), "e");
    field("#note").focus();
    expect(await later()).toBe(false);
    expect(values()).toBe("ada-tr0ub4dor@a.test|Tr0ub4dor||");
    expect(document.activeElement).toBe(field("#note"));

    // New since the fill: it may hold Carbon's, so the tab stays private.
    draw('<input id="p" name="otp"><input id="order" type="hidden">');
    await refuse(CODE, () => { field("#order").value = "ORD-20482913-7"; });
    expect([await later(), values()]).toEqual([true, "|ORD-20482913-7"]);
    document.querySelector("form")!.action = "/session";
    await refuse();
    expect([await later(), values()]).toEqual([true, "|ORD-20482913-7"]);
  });

  it("forgets a value that was never filled", async () => {
    draw(`<input id="p" name="otp"><input id="guess" type="hidden" value="${CODE}">`);
    const prepared = run({ action: "prepare" });
    watcher().expect({ id: ++fills, secret: CODE });
    document.querySelector("form")!.action = "/account/delete";
    expect(run({ action: "submit", prepared, login: { code: CODE }, alone: true }).ok).toBe(false);
    expect([await later(), field("#guess").value]).toEqual([false, CODE]);
  });

  it("empties what a second sign-in filled, and keeps what someone typed before it", async () => {
    draw(`${SECRET_FIELD}<input id="note" data-carbon-secret>`);
    await refuse(PASSWORD);
    type(field("#note"), "ada@a.test");
    type(field(), PASSWORD);
    document.querySelector("form")!.action = "/session";
    await refuse(PASSWORD, () => { field().value = `${PASSWORD} `; });
    await later();
    expect(values()).toBe("|ada@a.test");
  });
});

it("empties a page someone comes back to, but for what they typed or had filled", async () => {
  for (const mine of ["", "mine"]) {
    draw();
    await refuse(CODE, () => { field().value = mine ? "" : grouped(CODE); });
    type(field(), mine);
    (0, eval)(watch);
    await vi.advanceTimersByTimeAsync(300);
    expect(field().value).toBe(mine);
  }
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 9 });
  draw(`${SECRET_FIELD}<input type="hidden" value="mail-${PASSWORD}">`);
  await refuse(PASSWORD);
  expect(watcher().fill({ id: ++fills, origin: "https://a.test", password: PASSWORD }).held).toBe(true);
  (0, eval)(watch);
  await vi.advanceTimersByTimeAsync(300);
  expect(field().value).toBe(PASSWORD);

  // A click of their own, beside text that held the password before.
  draw(`${SECRET_FIELD}<input type="hidden" value="mail-${PASSWORD}">`);
  expect(watcher().fill({ id: ++fills, origin: "https://a.test", password: PASSWORD }).held).toBe(true);
  field().value = "";
  expect(await watcher().clear(0)).toBe(false);
  Reflect.deleteProperty(HTMLElement.prototype, "offsetWidth");
});

it("leaves alone what was typed in a card, which it is not told of", async () => {
  draw();
  HTMLFormElement.prototype.requestSubmit = () => {};
  const prepared = run({ action: "prepare" });
  expect(run({ action: "submit", prepared, values: { SECRET: CODE } }).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  const held = watcher().clear(0);
  await vi.advanceTimersByTimeAsync(300);
  expect([await held, field().value]).toEqual([false, CODE]);
});

it("empties at once what the page respelled while it was filled", () => {
  draw(`<input id="u" name="user">${SECRET_FIELD}`);
  const target = { origin: "https://a.test", fields: [{ name: "USER", selector: "#u" }, { name: "SECRET", selector: "#p" }], submit: "#b" };
  const asked = [{ name: "USER" }, { name: "SECRET" }];
  const prepared = run({ action: "prepare", target, asked });
  field("#p").addEventListener("input", () => { field("#u").value = "ADA"; document.querySelector("form")!.action = "/x"; }, { once: true });
  expect(run({ action: "submit", target, asked, prepared, values: { USER: "ada", SECRET: PASSWORD } }).ok).toBe(false);
  expect([field("#u").value, field("#p").value]).toEqual(["", ""]);
});
