function (request, nonce) {
// What an earlier step filled and has yet to send: those very elements, since
// another form can be drawn to look the same in between.
const held = window.__carbonSecretHandoff?.nonce === nonce ? window.__carbonSecretHandoff : null;
if (request.action === 'clear') { held?.clear(); return {ok:true}; }
const target = request.target;
if (location.origin !== target.origin || location.protocol !== 'https:') return {ok:false};
const prepared = request.prepared;
if (request.action !== 'prepare' && (window.__carbonSecretDocument !== prepared.document || location.href !== prepared.url)) return {ok:false};
const find = selector => { const found = document.querySelectorAll(selector); return found.length === 1 ? found[0] : null; };
const button = find(target.submit);
if (!(button instanceof HTMLButtonElement || button instanceof HTMLInputElement) || button.type !== 'submit' || button.disabled || !button.checkVisibility()) return {ok:false};
const form = button.form;
if (!form || form.method.toLowerCase() !== 'post' || new URL(button.getAttribute('formaction') || form.action, location.href).origin !== target.origin) return {ok:false};
const fingerprint = JSON.stringify([form.action, form.method, button.getAttribute('formaction'), button.getAttribute('formmethod')]);
if (request.action !== 'prepare' && prepared.form !== fingerprint) return {ok:false};
const fields = target.fields.map(binding => ({ name:binding.name, el:find(binding.selector) }));
if (fields.some(({el}) => !(el instanceof HTMLInputElement) || !['text','password','email','tel'].includes(el.type) || el.form !== form || el.disabled || el.readOnly || !el.checkVisibility())) return {ok:false};
if (new Set(fields.map(({el}) => el)).size !== fields.length) return {ok:false};
// What a saved login could fill here: 'password', 'code', or null where that
// is not plain. The form decides, and what the agent called its fields may
// only take it back. Kept in step with `isCode` in watch.js.
const spaced = text => text.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[^a-zA-Z0-9]+/g, ' ');
const wordsOf = el => spaced([el.name, el.id, el.getAttribute('aria-label'), el.placeholder, ...[...(el.labels ?? [])].map(label => label.innerText).filter(text => text.length < 40)].join(' '));
const isCode = el => !/cc-/.test(el.autocomplete) && (/one-time-code/.test(el.autocomplete) || /\b(otp|totp|2fa|mfa|tfa)|(two ?factor|authenticat\w+|verification|security) ?(code|token)|one ?time ?(code|token|pass)/i.test(wordsOf(el)));
const partOf = el => isCode(el) ? 'code'
  : el.type === 'password' ? (/cc-|new-password/.test(el.autocomplete) || /\b(new|confirm\w*|repeat|again|retype|pin|code|cvc|cvv|card)\b/i.test(wordsOf(el)) ? null : 'password')
  : /\b(code|pin|passcode|token|captcha|card|cvc|cvv)\b/i.test(wordsOf(el)) ? null : 'username';
const loginKind = () => {
  const parts = fields.map(({el}) => partOf(el));
  if (parts.length === 1 && parts[0] === 'code') return 'code';
  const secrets = [...document.querySelectorAll('input[type=password]')].filter(el => el.form === form && el.checkVisibility() && !isCode(el));
  return parts.length <= 2 && parts.filter(part => part === 'password').length === 1 && parts.every(part => part === 'password' || part === 'username') && secrets.length === 1 ? 'password' : null;
};
const agrees = kind => fields.every(({name,el}) => {
  const asked = request.asked?.find(field => field.name === name);
  const said = spaced(`${name} ${asked?.label ?? ''}`);
  const code = /\b(otp|totp|2fa|mfa|tfa|pin|code|passcode)\b|two ?factor|one ?time/i.test(said);
  if (partOf(el) === 'password') return !code && !/\bnew\b/i.test(said);
  return partOf(el) !== 'code' || code || !/\bpass(word|phrase|wd)?\b/i.test(said);
}) ? kind : null;
// The lines of a sign-in page, whole. A list of other acts would miss the next
// one, and one of safe words can still say "enter the code to reset your
// password", so a line is known only where all of it is something said here.
// `site` stands for the site's own name or a provider's, `@` for an address.
const lines = (() => {
  const site = 'site(?: site)*', any = (...list) => `(?:${list.join('|')})`, signIn = '(?:sign|log) ?(?:in|on)';
  const account = any(`(?:(?:your|my|an?|the|another) )?(?:${site} )?account`, site);
  const code = '(?:(?:\\d+|six) digit )?(?:(?:verification|authentication|security|login|sign in|two factor|2fa|one time|otp|mfa) )?(?:code|passcode|password|token)';
  const field = `(?:(?:your|the|an?) )?(?:primary )?(?:${site} )?` + any('user ?name', 'user id', 'login', 'e ?mail(?: address)?', 'passphrase', '(?:phone|mobile)(?: number)?', 'otp', code);
  const asked = `${field}(?: (?:and|or) ${field})*`, way = any(account, asked, '(?:a )?passkey', 'sso', 'saml', 'single sign on', '(?:a )?security key');
  const legal = any('terms(?: of (?:use|service))?(?: and conditions)?', 'privacy(?: (?:policy|notice|statement))?', 'cookies?(?: (?:policy|notice))?'), ours = `(?:(?:our|the|${site}) )?${legal}`;
  const said = any(
    `(?:or )?(?:please )?${signIn}(?: (?:now|securely))?(?: (?:to|into|with|using|via) ${way})*(?: to continue(?: to ${site})?)?`,
    `(?:or )?continue(?: (?:to ${site}|(?:with|using|via) ${way}))?`, `or (?:${signIn}|continue) with`, `(?:signed|logged|signing|logging) in(?: (?:as (?:@|${site})|to ${site}))?`,
    `(?:welcome|hello|hi)(?: back| again| there)?(?: to ${site})?`,
    `(?:(?:please )?enter )?${asked}(?: from your (?:${site} )?authenticat(?:or|ion) app| (?:we )?sent to (?:@|your (?:e ?mail|phone)))?(?: below)?(?: (?:to|and) (?:${signIn}(?: to ${account})?|continue(?: to ${site})?))?(?: (?:is )?required)?`,
    `forgot(?:ten)?(?: ${asked})?`, '(?:remember (?:me|this (?:device|computer|browser))|(?:keep me|stay) (?:signed|logged) in)(?: (?:for \\d+ days|on this (?:device|computer|browser)))?',
    '(?:show|hide)(?: password)?', 'or', 'and', 'next', 'back', 'go', '(?:verify|submit)(?: code)?', 'required', '\\d+', '@', site, `(?:${site} )?logo`,
    `(?:dont|do not) have an?(?: ${site})? account(?: yet)?`, `new to ${site}`, 'not you', 'need help', '(?:cant|(?:having )?trouble) (?:sign|log)(?:g?ing)? ?in',
    '(?:two|2|multi) ?(?:factor|step) (?:authentication|verification)', '2fa', '(?:incorrect|invalid|wrong) ' + asked, `${asked}(?: you entered)? (?:is|was) (?:incorrect|invalid)`, 'please try again',
    `by (?:signing|logging) in you (?:agree to|accept) ${ours}(?: and(?: acknowledge)? ${ours})*`, `${ours}(?: and ${ours})*`,
    'docs', 'documentation', 'help(?: center)?', '(?:contact )?support', `contact(?: us| ${site} support)?`, `about(?: us| ${site})?`, 'status', 'security', 'blog', 'legal', 'accessibility', 'careers', 'press', 'guidelines', 'faq', 'api', 'english', 'passkey', 'sso',
    'skip to (?:main )?content', '(?:manage cookies|cookie (?:preferences|settings))', 'your privacy choices', 'do not (?:share|sell)(?: or (?:share|sell))? my personal information',
    `(?:copyright )?\\d{4}(?: \\d{4})? ${site}(?: (?:inc|llc|ltd))?`, 'all rights reserved');
  // What another link or button does, so known as one's whole label alone.
  const elsewhere = any(`create (?:an? )?(?:new )?(?:${site} )?account`, 'sign up(?: now| here)?', 'signup', 'register(?: now| here)?', '(?:reset|recover) (?:(?:your|my|the) )?password', 'reset it', '(?:resend|send)(?: me)?(?: an?| the)?(?: new)? code', 'use (?:an? |your )?recovery code', 'more options', '(?:use|try) another (?:account|method|way)', `e ?mail me an? (?:${signIn}|magic) link`);
  return { said: new RegExp(`^${said}$`), elsewhere: new RegExp(`^${elsewhere}$`) };
})();
// `text` cut where one thing said ends and the next begins, or null where it
// holds a price or a picture.
const linesOf = text => {
  const plain = String(text).normalize('NFKC').replace(/['’\p{Cf}]/gu, '');
  if (/\p{Sc}|(?![©®™])\p{Extended_Pictographic}/u.test(plain)) return null;
  const own = location.hostname.split(/[.-]/).filter(word => word.length > 2 && !/^(www|com|org|net|accounts?|login|log|signin|sign|auth|sso|app|security|password|code|the|and|for|you|your|out|new|all)$/.test(word));
  const names = new Set([...own, 'google', 'apple', 'github', 'gitlab', 'bitbucket', 'microsoft', 'facebook', 'slack', 'okta', 'linkedin', 'twitter']);
  return plain.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '@').toLowerCase().split(/[\n\r\t]+|[.?!:;](?=\s|$)|[·•|–—]|\s-\s/)
    .map(line => line.replace(/[^\p{L}\p{M}\p{N}@]+/gu, ' ').trim().split(' ').map(word => names.has(word) ? 'site' : word).join(' ')).filter(Boolean);
};
const known = text => linesOf(text)?.every(line => line.length < 200 && lines.said.test(line)) ?? false;
const CONTROL = 'a[href],button,input[type=submit],input[type=button],input[type=reset],[role=link],[role=button]', HEADING = 'h1,h2,h3,h4,h5,h6,legend,label,[role=heading]';
// The page's text by the row it is on. Each link and button stays apart from
// the text beside it, so that its label speaks for nothing but itself.
const rowsOf = root => {
  const rows = [[]];
  const walk = node => {
    const style = getComputedStyle(node);
    for (const child of node.childNodes) {
      if (child.nodeType === 3 && !/^(hidden|collapse)$/.test(style.visibility)) rows.at(-1).push({ text: /^(pre|break)/.test(style.whiteSpace) ? child.data : child.data.replace(/\s+/g, ' ') });
      if (child.nodeType !== 1) continue;
      const { display } = getComputedStyle(child), apart = !/^(inline|contents)/.test(display);
      // With no box of its own, what is in it still shows.
      if (!child.checkVisibility() && display !== 'contents') continue;
      if (apart) rows.push([]);
      if (child.matches(CONTROL)) rows.at(-1).push({ label: child.innerText || child.value || '', heading: !!(child.closest(HEADING) || child.querySelector(HEADING)) });
      else if (/^(input|img|br)$/.test(child.localName)) rows.at(-1).push({ text: '\n' });
      else walk(child);
      if (apart) rows.push([]);
    }
  };
  walk(root);
  return rows;
};
// A row is one thing said, its links included, or each part is known alone.
const rowKnown = row => {
  if (known(row.map(part => part.text ?? ` ${part.label} `).join(''))) return true;
  const texts = [''];
  for (const part of row) { if (part.label === undefined) texts.push(texts.pop() + part.text); else texts.push(''); }
  return texts.every(known) && row.every(({ label, heading }) => label === undefined || known(label) || (!heading && lines.elsewhere.test(linesOf(label)?.join(' ') ?? '')));
};
// What the page shows beside its text, or null where some of it can't be read
// from here: a frame, a shadow root, a picture that says nothing of itself.
// Rust asks Chromium about closed roots. A choice to make is not a sign-in's.
const shownBy = (form, button) => {
  const filled = fields.map(({el}) => el), texts = [document.title];
  for (const el of document.querySelectorAll('*')) {
    if (!el.checkVisibility() && getComputedStyle(el).display !== 'contents') continue;
    const kind = el.localName;
    if (el.shadowRoot || /^(iframe|frame|object|embed|canvas|video|select|textarea)$/.test(kind) || (kind === 'img' && el.getAttribute('alt') === null)) return null;
    if (kind === 'img' || el.type === 'image') texts.push(el.getAttribute('alt') ?? '');
    if (kind === 'text') texts.push(el.textContent);
    if (kind === 'input') texts.push(el.placeholder, filled.includes(el) || /^(password|checkbox|radio|hidden|submit|button|reset)$/.test(el.type) ? '' : el.value);
    texts.push(...['::before', '::after'].flatMap(at => [...getComputedStyle(el, at).content.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(found => found[1])));
  }
  // And what is tied to the form by id, which can be hidden.
  for (const el of [form, button, ...filled]) {
    texts.push(...['aria-label', 'aria-description', 'title'].map(name => el.getAttribute(name) ?? ''), ...[...(el.labels ?? [])].map(label => label.textContent));
    for (const id of ['aria-labelledby', 'aria-describedby'].flatMap(name => (el.getAttribute(name) ?? '').split(/\s+/).filter(Boolean))) {
      const said = document.getElementById(id);
      if (said && !filled.includes(said)) texts.push(said.textContent, said.value ?? '');
    }
  }
  return texts;
};
// Whether this form plainly signs in and does nothing else, which is all the
// reader agreed to with Always allow. The same password also confirms deleting
// an account or changing its email, and such a form can say "Sign in to …" too,
// so each part has to be one known from signing in: the button's whole label,
// all the page shows, its address and the one it posts to. What is not clear,
// another language included, is for the reader.
const signsIn = () => {
  const label = spaced(button.innerText || button.value || button.getAttribute('aria-label') || '').trim();
  if (!/^(((sign|log) ?(me )?(in|on)|signin|login|logon)( (now|securely|to (your |my )?account|with (your |my |a )?(e ?mail|password)))?|continue|next|verify|submit|go|(verify|submit) code)$/i.test(label)) return false;
  const act = /\b(delet\w*|deactivat\w*|eras\w*|wip(e|es|ing)|destroy\w*|remov\w*|clos(e|es|ing) (your |my |this |the )?account|transfer\w*|withdraw\w*|send money|pay|payments?|purchas\w*|buy|checkout|(place|submit) (your |my |the )?order|authori[sz]\w*|approv\w*|grant\w*|revok\w*|disabl\w*|unlink\w*|cancel (your |my |this |the )?(account|subscription|membership|plan|order)|sudo|re ?auth\w*|confirm (your |it s |that |access|identity|password|delet)\w*|(sign|log)(ing|ging)? ?(me |you )?out|(chang|updat)(e|es|ing) (your |my |this |the )?(e ?mail|pass\w*|phone|mobile|number|address|user ?name|name|account|details|security|plan))\b/i;
  const page = new URL(location.href), to = new URL(button.getAttribute('formaction') || form.action, location.href);
  let sent, shown, named;
  // All the form sends, the button's own name and value with it: one address can
  // sign in, or out, by what a field says. Of what is filled only the value is
  // passed over, and one more entry under its name can't be told from it.
  try { sent = [...new FormData(form, button)]; } catch (_) { return false; }
  const filled = name => fields.filter(({el}) => el.name === name).length;
  if (fields.some(({el}) => sent.filter(([name]) => name === el.name).length > filled(el.name))) return false;
  try { shown = shownBy(form, button); if (!shown?.every(known) || !rowsOf(document.body).every(rowKnown)) return false; } catch (_) { return false; }
  try { named = [...sent.map(([name]) => name), ...sent.filter(([name]) => !filled(name)).map(([, value]) => String(value)), ...fields.map(({el}) => wordsOf(el)), decodeURIComponent(page.pathname + page.hash), decodeURIComponent(to.pathname + to.search)]; } catch (_) { return false; }
  if (named.some(text => act.test(spaced(text)) || /[^\x00-\x7f]/.test(text.replace(/[^\p{L}]/gu, '')))) return false;
  // Rails and others take another verb than POST from a field, whatever it is.
  if ([...sent.map(([name]) => name), ...to.searchParams.keys()].some(name => /^(_method|_?http_?method|x[-_]http[-_]method.*)$/i.test(name))) return false;
  // The last part that names signing in, with nothing but its own steps after it.
  const signsInAt = (url, posted) => {
    const parts = decodeURIComponent(url.pathname).split('/').map(part => spaced(part.replace(/\.(php|aspx?|html?|jsp|do|cgi)$/i, '')).trim().toLowerCase()).filter(Boolean);
    const door = /^((wp )?(log ?(in|on)|sign ?(in|on))|sso|authenticate)$/, session = /^(user )?sessions?$/;
    const at = parts.findLastIndex(part => door.test(part) || session.test(part));
    const steps = parts.slice(at + 1);
    // A settings page about signing in is not one that does.
    if (at < 0 || parts.slice(0, at).some(part => /\b(settings?|security|preferences|profile)\b/.test(part)) || !steps.every(part => /^(new|pass ?word|pwd|challenge|identifier|user ?name|user|e ?mail|verify|verification|otp|totp|mfa|2 ?fa|two ?factor|factor (one|two)|app|code|v ?\d+|submit|callback)$/.test(part))) return false;
    // A page called sessions lists them as often as it starts one.
    return door.test(parts[at]) || ((posted || steps.length > 0) && parts.slice(0, at).every(part => /^(users?|admin|auth|api|v ?\d+)$/.test(part)));
  };
  return signsInAt(page, false) && signsInAt(to, true);
};
if (request.action === 'prepare') {
  window.__carbonSecretDocument ??= nonce;
  return {ok:true,document:window.__carbonSecretDocument,url:location.href,form:fingerprint,label:(button.innerText || button.value || button.getAttribute('aria-label') || '').trim().slice(0,160).replace(/[\ud800-\udbff]$/, ''),login:agrees(loginKind()),signsIn:signsIn()};
}
if (request.alone && !signsIn()) return {ok:false};
if (request.login && loginKind() !== prepared.login) return {ok:false};
const valueOf = (name, el) => request.login ? request.login[partOf(el)] : request.values[name];
if (fields.some(({name,el}) => !valueOf(name, el))) return {ok:false};
const given = held?.given ?? [];
// Once, and only what still holds what was put there: the rest is the reader's.
// `all` is for the step that filled, where nobody can have typed since and
// another value is the page's own spelling of it.
const clear = held?.clear ?? (all => {
  if (window.__carbonSecretHandoff?.given === given) delete window.__carbonSecretHandoff;
  for (const {el, value} of given.splice(0)) {
    if (all === true ? !el.value : el.value !== value) continue;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'');
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
  }
});
const send = () => {
  if (location.origin !== target.origin || window.__carbonSecretDocument !== prepared.document || !form.isConnected || !button.isConnected || fields.some(({el})=>!el.isConnected) || JSON.stringify([form.action,form.method,button.getAttribute('formaction'),button.getAttribute('formmethod')]) !== fingerprint || new URL(button.getAttribute('formaction') || form.action,location.href).origin !== target.origin || (request.alone && !signsIn())
    || (button.getAttribute('formmethod') || form.method).toLowerCase() !== 'post' || !form.reportValidity()) { clear(!held); return {ok:false}; }
  // Unasked, Rust looks for closed roots once more before it says to commit.
  if (request.alone && request.action !== 'commit') Object.defineProperty(window, '__carbonSecretHandoff', { value: { nonce, form, button, given, clear }, configurable: true });
  else { delete window.__carbonSecretHandoff; form.requestSubmit(button); }
  return {ok:true};
};
try {
  if (request.action === 'commit') {
    if (!held || held.form !== form || held.button !== button || given.length !== fields.length || fields.some(({el}, i) => el !== given[i].el || el.value !== given[i].value)) { clear(); return {ok:false}; }
    return send();
  }
  for (const {name,el} of fields) {
    el.style.webkitTextSecurity = 'disc';
    el.setAttribute('data-carbon-secret','');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,valueOf(name, el));
    const put = { el, value: el.value };
    given.push(put);
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
    // As the page writes it, a code in groups for one.
    if (el.value) put.value = el.value;
  }
  return send();
} catch (_) { clear(!held); return {ok:false}; }
}
