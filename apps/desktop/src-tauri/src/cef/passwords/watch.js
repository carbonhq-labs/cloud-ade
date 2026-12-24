// Runs in a world of its own beside the page: it sees the page's fields, and
// the page sees nothing of it. Rust asks `next()` in a loop.
(() => {
  if (globalThis.__carbon) return;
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
  // A field for a two-factor code, some of them drawn as a password.
  const isCode = (el) =>
    ["text", "tel", "number", "password"].includes(el.type) &&
    // A card's "security code" is not one.
    !/cc-/.test(el.autocomplete) &&
    (/one-time-code/.test(el.autocomplete) ||
      /\b(otp|totp|2fa|mfa|tfa)|(two.?factor|authenticat\w+|verification|security).?(code|token)|one.?time.?(code|token|pass)/i.test(
        [el.name, el.id, el.getAttribute("aria-label"), el.placeholder].join(" ").replace(/[_-]/g, " "),
      ));
  const find = () => {
    const inputs = [...document.querySelectorAll("input")].filter(shown);
    const codes = inputs.filter(isCode);
    const secret = inputs.filter((el) => {
      // Remembered, since a "show password" button makes it a text field.
      if (el.type === "password") passwords.add(el);
      return passwords.has(el) && !codes.includes(el) && !/cc-/.test(el.autocomplete);
    });
    const named = inputs.filter((el) => ["text", "email", "tel"].includes(el.type) && !passwords.has(el) && !codes.includes(el));
    if (secret.length) {
      const before = named.filter(
        (el) => el.form === secret[0].form && el.compareDocumentPosition(secret[0]) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
      return { secret, codes, user: before.findLast((el) => /username|email/.test(el.autocomplete)) ?? before.at(-1) };
    }
    // The first step of a sign-in that asks for the password on the next page.
    // Judged on more than an email field, which every newsletter form has.
    const signIn = /log-?in|sign-?in|auth|account|session/i.test(location.pathname + location.hostname);
    const user = named.find(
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
    const username = user?.value.trim() ?? "";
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

  let pressed = false;
  let last = "";
  let left = 0;
  const report = () => {
    const { secret, codes, user } = find();
    const fields = secret.length ? "password" : codes.length ? "code" : user ? "name" : "none";
    const filled = secret.some((el) => el.value);
    // Looked for only after one was pressed: a page can hold a lot of buttons.
    const open = pressed && door();
    const now = `${fields} ${filled} ${open}`;
    if (now === last) return;
    last = now;
    tell({ kind: "fields", fields, filled });
    clearTimeout(left);
    // Only once it has stayed away: a form is often swapped for a spinner
    // and put back with an error.
    if (fields !== "password" && document.readyState === "complete") left = setTimeout(() => tell({ kind: "gone", door: door() }), 1000);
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
  setInterval(() => (pressed || !last.startsWith("none")) && soon(), 1000);
  const loaded = () => {
    soon();
    // Where the last page's sign-in led: a password asked for again is one
    // that was refused.
    setTimeout(() => tell(find().secret.length ? { kind: "refused" } : { kind: "gone", door: door() }), 1000);
  };
  if (document.readyState === "complete") loaded();
  else addEventListener("load", loaded, { once: true });
  soon();

  const set = (el, value) => {
    el.focus();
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
    // Answers what it filled, or null.
    fill: ({ origin, username, password, code }) => {
      if (location.origin !== origin) return null;
      const { secret, codes, user } = find();
      if (!secret.length && codes.length) {
        if (!code) return null;
        // One box for each digit, or one for them all.
        const boxes = [...(codes[0].form ?? document).querySelectorAll("input")].filter((el) => shown(el) && el.maxLength === 1);
        if (codes[0].maxLength === 1 && boxes.length >= code.length) [...code].forEach((digit, i) => set(boxes[i], digit));
        else set(codes[0], code);
        return "code";
      }
      if (!password) return null;
      const target = secret.find((el) => el.autocomplete !== "new-password");
      if (!target && (secret.length || !user)) return null;
      if (user && username) set(user, username);
      if (target) set(target, password);
      return target ? "password" : "name";
    },
    clear: () => {
      for (const el of find().secret) if (el.value) set(el, "");
    },
  };
})();
