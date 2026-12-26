// Runs in a world of its own beside the page: it sees the page's fields, and
// the page sees nothing of it. Rust asks `next()` in a loop.
(() => {
  // A page the reader went back to: what was filled in it may still be there.
  if (globalThis.__carbon) return void globalThis.__carbon.again();
  const passwords = new WeakSet();
  const queue = [];
  let wake = null;
  const tell = (event) => {
    queue.push({ origin: location.origin, ...event });
    if (wake) {
      const answer = wake;
      wake = null;
      answer(queue.shift());
    }
  };

  const shown = (el) => !el.disabled && el.offsetWidth > 0 && el.checkVisibility({ visibilityProperty: true });
  // What a field is called, by the page and to the reader.
  const words = (el) =>
    [el.name, el.id, el.getAttribute("aria-label"), el.placeholder,
      // A long label is a sentence about the field, and may name another.
      ...[...(el.labels ?? [])].map((label) => label.innerText).filter((text) => text.length < 40)]
      .join(" ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ");
  // A field for a two-factor code, some of them drawn as a password.
  const isCode = (el) =>
    ["text", "tel", "number", "password"].includes(el.type) &&
    // A card's "security code" is not one.
    !/cc-/.test(el.autocomplete) &&
    (/one-time-code/.test(el.autocomplete) ||
      /\b(otp|totp|2fa|mfa|tfa)|(two.?factor|authenticat\w+|verification|security).?(code|token)|one.?time.?(code|token|pass)/i.test(words(el)));
  const declared = (el) => /username|email/.test(el.autocomplete) || el.type === "email";
  // May hold something secret, so it is never read as a username: that is sent
  // to the pane, and shown.
  const guarded = (el) =>
    isCode(el) || el.hasAttribute("data-carbon-secret") || !["none", ""].includes(getComputedStyle(el).webkitTextSecurity ?? "") ||
    (!declared(el) && /\b(code|pin|passcode|token|captcha)\b/i.test(words(el)));
  const named = (el) => declared(el) || /user|log ?in|e ?mail|account|identi|member|customer|phone|\bid\b/i.test(words(el));
  const find = () => {
    const inputs = [...document.querySelectorAll("input")].filter(shown);
    const codes = inputs.filter(isCode);
    const secret = inputs.filter((el) => {
      // Remembered, since a "show password" button makes it a text field.
      if (el.type === "password") passwords.add(el);
      return passwords.has(el) && !codes.includes(el) && !/cc-/.test(el.autocomplete);
    });
    const texts = inputs.filter((el) => ["text", "email", "tel"].includes(el.type) && !passwords.has(el) && !guarded(el));
    if (secret.length) {
      const before = texts.filter(
        (el) => el.form === secret[0].form && el.compareDocumentPosition(secret[0]) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
      return { secret, codes, user: before.findLast(declared) ?? before.findLast(named) ?? (before.length === 1 ? before[0] : undefined) };
    }
    // The first step of a sign-in that asks for the password on the next page.
    // Judged on more than an email field, which every newsletter form has.
    const signIn = /log-?in|sign-?in|auth|account|session/i.test(location.pathname + location.hostname);
    const user = texts.find(
      (el) =>
        /username/.test(el.autocomplete) ||
        (signIn && [el.name, el.id].some((name) => /^(user(name)?|login|identifier|email)$/i.test(name))),
    );
    return { secret, codes, user };
  };

  // "Continue with Google" and its like, by what the button says: the pages
  // share nothing else. Google's own drawn button is a frame of its own site,
  // out of reach here.
  const SERVICES = ["Google", "GitHub", "GitLab", "Bitbucket", "Apple", "Microsoft", "Facebook", "LinkedIn", "Slack", "Discord", "X", "Twitter", "Okta"];
  const says = new RegExp(`^(?:(?:sign|log) ?(?:in|up|on)|login|signup|continue|register) (?:with|using|via) (${SERVICES.join("|")})$`, "i");
  const BUTTON = "button, a, [role=button], input[type=submit], input[type=button], input[type=image]";
  const serviceOf = (el) => {
    for (const text of [el.innerText, el.getAttribute("aria-label"), el.value, el.title]) {
      if (typeof text !== "string" || text.length > 60) continue;
      const found = says.exec(text.replace(/\s+/g, " ").trim())?.[1].toLowerCase();
      if (found) return SERVICES.find((name) => name.toLowerCase() === found);
    }
  };
  const door = () => [...document.querySelectorAll(BUTTON)].some((el) => serviceOf(el) && shown(el));
  const page = () => ({ url: location.origin + location.pathname, title: document.title.slice(0, 200).replace(/[\ud800-\udbff]$/, "") });

  // Which of several filled fields holds the password to keep: the new one,
  // on a form that asks for the old one first or for the new one twice.
  const chosen = (secret) => {
    const filled = secret.filter((el) => el.value);
    const fresh = filled.find((el) => el.autocomplete === "new-password");
    if (fresh) return fresh.value;
    if (filled.length > 1 && (filled.length > 2 || filled[0].value !== filled[1].value)) return filled[1].value;
    return filled[0]?.value;
  };

  const capture = () => {
    const { secret, user } = find();
    let username = user?.value.trim() ?? "";
    // Nothing says this is a username, and it reads like a code.
    if (user && !named(user) && /^\d{4,8}$/.test(username)) username = "";
    const password = chosen(secret);
    if (password) tell({ kind: "submit", ...page(), username, password });
    else if (!secret.length && username) tell({ kind: "name", username });
  };
  addEventListener("submit", capture, true);
  addEventListener("keydown", (e) => e.key === "Enter" && e.target instanceof HTMLInputElement && capture(), true);
  // Many sign-ins have no form at all, only a button.
  addEventListener(
    "click",
    (e) => {
      const button = e.target instanceof Element && e.target.closest(BUTTON);
      if (!button) return;
      const provider = serviceOf(button);
      if (!provider) return capture();
      pressed = true;
      tell({ kind: "provider", ...page(), provider });
    },
    true,
  );

  // What Carbon put in this page. Looked for by element and by value, shown or
  // not, since a page disables, retypes or replaces a field as it sends it.
  const given = new Set();
  const filledIn = new Set();
  let fill = 0;
  // An approved hand-off is about to fill, from the page's own world.
  let awaited = false;
  let handedOff = 0;
  // Not looked for until it is in the page: a hand-off refused before that
  // would show, by what it emptied, what the value was.
  let coming = "";
  const inputs = () => [...document.querySelectorAll("input, textarea")];
  const marked = (el) => handedOff && el.hasAttribute("data-carbon-secret");
  // Fields seen to hold it, wherever the page put it, and the text of those that
  // had it in them before Carbon filled anything.
  const seen = new WeakSet();
  const already = new WeakMap();
  const flat = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  // Rewritten too, in groups or capitals. A short one is in too much by chance.
  const loose = (texts) => [...texts].map(flat).filter((bare) => bare.length >= 6);
  const carries = (text, secrets = given) => loose(secrets).some((bare) => flat(text).includes(bare));
  // Fields that read as one of these, alone or one after the other.
  const reading = (fields, texts) =>
    loose(texts).flatMap((bare) => fields.flatMap((_, from) => {
      for (let to = from, run = ""; to < fields.length && bare.startsWith(run); ) {
        run += flat(fields[to++].value);
        if (run === bare) return fields.slice(from, to);
      }
      return [];
    }));
  // The fields whose text is, or was made from, what Carbon filled.
  const ours = () => {
    const all = inputs().filter((el) => el.value);
    for (const el of reading(all.filter((el) => already.get(el) !== el.value), given)) seen.add(el);
    // A code someone pasted, which the page spread over its boxes.
    if (!carries(pasted)) for (const el of reading(all, [pasted])) keep(el);
    return all.filter((el) => given.has(el.value) || marked(el) || seen.has(el));
  };

  // What someone put in a field themselves is never taken out. Kept here, where
  // the page can't read it: `text` has all the letters that are theirs, `now`
  // is what stood there as they began, and `clean` says that was theirs too.
  // `stained` where an undo could still bring Carbon's back.
  const typed = new WeakMap();
  const keep = (el, stained) => typed.set(el, { text: el.value, now: el.value, clean: true, stained });
  let pasted = "";
  // What a page may add to group it, but for any that is in a secret.
  const gaps = new Set(" -._/()");
  const plain = (text) => [...gaps].reduce((left, gap) => left.replaceAll(gap, ""), text.toLowerCase());
  const fits = (value, text) => {
    if (text.startsWith(value)) return true;
    const from = plain(text);
    let at = 0;
    for (const letter of plain(value)) if (!(at = from.indexOf(letter, at) + 1)) return false;
    return true;
  };
  // A page may group, cut or capitalise what they typed. Anything it adds may be
  // Carbon's, and so may Carbon's value spelled with letters from all over theirs.
  const theirs = (el) => {
    const by = typed.get(el);
    if (!by || (!by.clean && el.value === by.now)) return false;
    if (carries(el.value) && !(by.clean && flat(by.text).includes(flat(el.value)))) return false;
    return fits(el.value, by.text);
  };
  // Only a person's own events are trusted, and these come before the change.
  // `execCommand`, which a page can call, sends none of them.
  const typing = (e, text) => {
    const el = e.target;
    if (!fill || !e.isTrusted || !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
    const now = el.value;
    // Before the edit makes Carbon's value unlike itself.
    if (typed.get(el)?.now !== now) ours();
    const by = typed.get(el);
    const clean = !now || (by?.clean && by.now === now) || theirs(el);
    // A script's write empties the undo list, so only edits since then count.
    const stained = !clean || (by?.stained && by.now === now);
    typed.set(el, { text: clean ? now + text + now : text, now, clean, stained, undo: !stained && /^history/.test(e.inputType) });
  };
  // The first and the last are for a page that takes the event and writes the
  // field itself.
  addEventListener("keydown", (e) => typing(e, e.key), true);
  addEventListener("beforeinput", (e) => typing(e, e.data ?? ""), true);
  addEventListener("paste", (e) => e.isTrusted && typing(e, (pasted = e.clipboardData.getData("text/plain"))), true);
  // And this one after it, before the page answers: what stands there is theirs.
  addEventListener("input", ({ target: el, isTrusted }) => {
    if (!isTrusted) return;
    const by = typed.get(el);
    // The browser's own autofill sends no `beforeinput`.
    if (by?.undo || el.matches(":autofill") || (by && fits(el.value, by.text) && (by.clean || !carries(el.value)))) keep(el, by?.stained);
  }, true);
  const held = () => {
    let some = false;
    for (const el of filledIn) {
      if (!el.value) filledIn.delete(el);
      else if (el.isConnected) some = true;
    }
    const found = ours();
    some ||= found.some((el) => given.has(el.value) || marked(el));
    if (some && !coming) awaited = false;
    // Inside a longer text it may be the site's own: private, never emptied.
    return some || awaited || found.length > 0 || inputs().some((el) => !already.has(el) && carries(el.value));
  };

  // Greyed out while the page waits for its answer: not signed in yet.
  const sending = () => inputs().some((el) => el.disabled && (el.type === "password" || passwords.has(el)) && el.offsetWidth > 0);

  let pressed = false;
  let last = "";
  let left = 0;
  let heldAt = -Infinity;
  const report = () => {
    const { secret, codes, user } = find();
    const fields = secret.length ? "password" : codes.length ? "code" : user ? "name" : "none";
    if (held()) heldAt = performance.now();
    // A second longer, for a form swapped for a spinner and put back.
    const filled = performance.now() - heldAt < 1000;
    // Looked for only after one was pressed: a page can hold a lot of buttons.
    const open = pressed && door();
    const waiting = sending();
    const now = `${fields} ${filled} ${fill} ${open} ${waiting}`;
    if (now === last) return;
    last = now;
    tell({ kind: "fields", fields, fill, filled });
    clearTimeout(left);
    // Only once it has stayed away: a form is often swapped for a spinner
    // and put back with an error.
    if (fields !== "password" && !waiting && document.readyState === "complete") left = setTimeout(() => tell({ kind: "gone", door: door() }), 1000);
  };
  let due = 0;
  const soon = () => {
    due ||= setTimeout(() => {
      due = 0;
      report();
    }, 200);
  };
  new MutationObserver((changes) => {
    let filled = false;
    for (const { attributeName, target, oldValue } of changes) {
      if (attributeName !== "data-carbon-secret" || !coming) continue;
      // Filled, whatever the page made of it since.
      given.add(coming);
      seen.add(target);
      typed.delete(target);
      // A mark only taken off may be an earlier one, with the fill to come.
      filled ||= oldValue === null || target.hasAttribute(attributeName);
    }
    // From here on a mark that changes is the page's doing.
    if (filled) coming = "";
    soon();
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ["class", "style", "type", "hidden", "disabled", "data-carbon-secret"] });
  addEventListener("input", soon, true);
  // A stylesheet can show or hide a form with nothing in the page changing.
  setInterval(() => (pressed || fill || !/^none.*false$/.test(last)) && soon(), 1000);
  const loaded = () => {
    soon();
    // Where the last page's sign-in led: a password asked for again is one
    // that was refused.
    setTimeout(() => tell(find().secret.length ? { kind: "refused" } : { kind: "gone", door: door() }), 1000);
  };
  if (document.readyState === "complete") loaded();
  else addEventListener("load", loaded, { once: true });
  soon();

  const expecting = (secret) => {
    for (const letter of secret) gaps.delete(letter);
    if (!given.has(secret)) for (const el of inputs()) if (carries(el.value, [secret])) already.set(el, el.value);
  };
  const put = (el, value) => {
    expecting(value);
    given.add(value);
    filledIn.add(el);
    set(el, value);
  };
  const set = (el, value) => {
    // Emptying one must not take the caret from where someone is typing.
    if (value) el.focus();
    el.value = value;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertReplacementText" }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  globalThis.__carbon = {
    next: () =>
      new Promise((done) => {
        wake?.(null);
        wake = null;
        if (queue.length) done(queue.shift());
        else wake = done;
      }),
    again: () => {
      last = "";
      soon();
      // Rust gave up on emptying this page when it was left.
      if (handedOff === fill) globalThis.__carbon.clear(fill);
    },
    // Answers what it filled, or null, and whether a secret is in the page.
    fill: ({ id, ...login }) => {
      fill = id;
      const what = fillIn(login);
      return { what, held: held() };
    },
    // The same promise for a hand-off, which fills the form itself.
    expect: ({ id, secret }) => {
      expecting(secret);
      coming = secret;
      handedOff = fill = id;
      awaited = true;
      soon();
      return true;
    },
    // Takes out what is left of one fill, and nothing someone typed. Answers
    // whether the page may still hold any of it.
    clear: async (id) => {
      if (id !== fill) return held();
      awaited = false;
      for (const el of new Set([...filledIn, ...ours()])) if (el.value && !theirs(el)) set(el, "");
      // A page may put its own copy back.
      await new Promise((done) => setTimeout(done, 200));
      return held();
    },
  };
  const fillIn = ({ origin, username, password, code }) => {
    if (location.origin !== origin) return null;
    const { secret, codes, user } = find();
    if (!secret.length && codes.length) {
      if (!code) return null;
      // One box for each digit, or one for them all.
      const boxes = [...(codes[0].form ?? document).querySelectorAll("input")].filter((el) => shown(el) && el.maxLength === 1);
      if (codes[0].maxLength === 1 && boxes.length >= code.length) [...code].forEach((digit, i) => {
        filledIn.add(boxes[i]);
        set(boxes[i], digit);
      });
      else put(codes[0], code);
      return "code";
    }
    if (!password) return null;
    const target = secret.find((el) => el.autocomplete !== "new-password");
    if (!target && (secret.length || !user)) return null;
    if (user && username) set(user, username);
    if (target) put(target, password);
    return target ? "password" : "name";
  };
})();
