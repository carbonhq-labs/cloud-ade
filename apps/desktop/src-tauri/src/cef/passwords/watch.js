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
  const page = () => ({ url: location.origin + location.pathname, title: document.title.slice(0, 200) });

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
  const inputs = () => [...document.querySelectorAll("input, textarea")];
  const marked = (el) => handedOff && el.hasAttribute("data-carbon-secret");
  // Every field seen to hold it, wherever the page put it, and what stood in
  // the others before Carbon filled anything.
  const seen = new WeakSet();
  const before = new WeakMap();
  const flat = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  // As it was filled or as a page rewrites it: in groups, in capitals, with
  // more around it. A short one is in too much by chance.
  const carries = (text) =>
    [...given].some((secret) => {
      const bare = flat(secret);
      return text === secret || (secret.length >= 6 && text.includes(secret)) ||
        (bare.length >= 4 && flat(text) === bare) || (bare.length >= 6 && flat(text).includes(bare));
    });
  // Fields that hold it between them, one after the other.
  const split = (fields) => {
    const found = [];
    for (const bare of [...given].map(flat).filter((secret) => secret.length >= 4)) {
      fields.forEach((_, from) => {
        let run = "";
        for (let to = from; to < fields.length && bare.startsWith(run); to++) {
          run += flat(fields[to].value);
          if (bare.length < 6 ? run === bare : run.startsWith(bare)) return void found.push(...fields.slice(from, to + 1));
          if (!run) return;
        }
      });
    }
    return found;
  };
  // The fields that may hold what Carbon filled. Any of them keeps the tab
  // private, whoever wrote what is in it now.
  const ours = () => {
    const all = inputs().filter((el) => el.value);
    const fresh = all.filter((el) => !/^(submit|button|reset|image|checkbox|radio|file)$/.test(el.type) && (marked(el) || before.get(el) !== el.value));
    for (const el of fresh) if (carries(el.value)) seen.add(el);
    for (const el of split(fresh.filter((el) => el.type !== "hidden"))) seen.add(el);
    return all.filter((el) => given.has(el.value) || marked(el) || seen.has(el));
  };

  // What someone put in a field themselves once Carbon had filled one, which is
  // never taken out. Kept here, where the page can't read it: `text` holds all the
  // letters that are theirs, and `was` what of Carbon's stood there before.
  const typed = new WeakMap();
  const plain = (text) => text.toLowerCase().replace(/[\s\-._/()]+/g, "");
  // Whether each letter is one of theirs, in order. A page may group, cut or
  // capitalise what they typed; anything it adds may be Carbon's.
  const theirs = (el) => {
    const by = typed.get(el);
    if (!by || (by.was !== undefined && (el.value === by.was || carries(el.value)))) return false;
    // One that reads as Carbon's must be what they typed in one piece.
    if (carries(el.value) && !flat(by.text).includes(flat(el.value))) return false;
    let at = 0;
    const text = plain(by.text);
    return [...plain(el.value)].every((letter) => (at = text.indexOf(letter, at) + 1) > 0);
  };
  // Only a person's own events are trusted, and they come before the change.
  const typing = (e, text) => {
    const el = e.target;
    if (!fill || !e.isTrusted || !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
    const now = el.value;
    typed.set(el, !now || theirs(el) ? { text: now + text + now } : { text, was: now });
  };
  // The first and the last are for a page that takes the event and writes the
  // field itself.
  addEventListener("keydown", (e) => e.key?.length === 1 && !e.ctrlKey && !e.metaKey && typing(e, e.key), true);
  addEventListener("beforeinput", (e) => typing(e, e.data ?? e.dataTransfer?.getData("text/plain") ?? ""), true);
  addEventListener("paste", (e) => typing(e, e.clipboardData?.getData("text/plain") ?? ""), true);
  addEventListener("input", ({ target: el, isTrusted }) => {
    if (!fill || !(el instanceof HTMLInputElement) || !el.value) return;
    const again = carries(el.value);
    // Seen as it is filled, before the page rewrites it or drops the mark.
    if (marked(el) || again) seen.add(el);
    if (again && !isTrusted) typed.delete(el);
    // The browser's own autofill sends no `beforeinput`.
    if (!again && isTrusted && el.matches(":autofill")) typed.set(el, { text: el.value });
  }, true);
  const held = () => {
    let some = false;
    for (const el of filledIn) {
      if (!el.value) filledIn.delete(el);
      else if (el.isConnected) some = true;
    }
    if (ours().length) some = true;
    if (some) awaited = false;
    return some || awaited;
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
  new MutationObserver(soon).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "type", "hidden", "disabled"] });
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

  const put = (el, value) => {
    given.add(value);
    filledIn.add(el);
    set(el, value);
  };
  const set = (el, value) => {
    typed.delete(el);
    // Emptying one must not take the caret from where someone is typing.
    if (value) el.focus();
    el.value = value;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertReplacementText" }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const starting = (id) => {
    const already = new Set([...filledIn, ...ours()]);
    for (const el of inputs()) already.has(el) ? before.delete(el) : before.set(el, el.value);
    fill = id;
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
      if (handedOff && handedOff === fill) globalThis.__carbon.clear(fill);
    },
    // Answers what it filled, or null, and whether a secret is in the page.
    fill: ({ id, ...login }) => {
      starting(id);
      const what = fillIn(login);
      return { what, held: held() };
    },
    // The same promise for a hand-off, which fills the form itself.
    expect: ({ id, secret }) => {
      starting(id);
      given.add(secret);
      handedOff = id;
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
