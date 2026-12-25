function (request, nonce) {
const target = request.target;
if (location.origin !== target.origin || location.protocol !== 'https:') return {ok:false};
const prepared = request.prepared;
if (request.action === 'submit' && (window.__carbonSecretDocument !== prepared.document || location.href !== prepared.url)) return {ok:false};
const find = selector => { const found = document.querySelectorAll(selector); return found.length === 1 ? found[0] : null; };
const button = find(target.submit);
if (!(button instanceof HTMLButtonElement || button instanceof HTMLInputElement) || button.type !== 'submit' || button.disabled || !button.checkVisibility()) return {ok:false};
const form = button.form;
if (!form || form.method.toLowerCase() !== 'post' || new URL(button.getAttribute('formaction') || form.action, location.href).origin !== target.origin) return {ok:false};
const fingerprint = JSON.stringify([form.action, form.method, button.getAttribute('formaction'), button.getAttribute('formmethod')]);
if (request.action === 'submit' && prepared.form !== fingerprint) return {ok:false};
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
// The words of a sign-in page. A list of other acts would miss the next one,
// and every other language, so what the page says has to be all from here. A
// word that could name another act stays out, and is known in a phrase alone.
const WORDS = new Set(`2fa a about account accounts address again am an and another any apple are as at authentication authenticator authy available back bitbucket browser by can cant
  code company conditions contact content continue cookie cookies correct digit docs documentation does doesnt dont each email emails english enter
  facebook factor faq faster fields for forgot forgotten from github gitlab google guidelines have having hello help here hi home how i id identifier if
  in incorrect into invalid is it language legal linkedin log logged logging login logo logon main me microsoft mobile my name navigation no not of okta
  on one only or our page passcode passkey passphrase password passwords please policies policy press privacy problem problems protected provider
  recaptcha remember required saml secure securely see service session show sign signed signin signing site slack sso statement status step still submit
  terms that the their then this time to token too trouble try twitter two use user username using verification verify via visible we welcome what with
  work x yet you your`.split(/\s+/));
const PHRASES = /\b(do not (share|sell)( or (share|sell))? my personal information|your privacy choices|manage cookies|cookie (preferences|settings)|(reset|recover) (your |my |the )?password|(magic|sign ?in|log ?in) link|remember this (device|computer)|all rights reserved|by (signing|logging) in|you agree to|(send|resend|get)( me)?( a| the)?( new)? code|report a (bug|vulnerability)|new to|(create|make)( an?)?( new)? account|sign up|authenticat(or|ion) app|security key|phone number|keep me|skip to( main)? content|toggle (password|navigation)|contact support|contact \w+ support|(use|enter) (a |your )?recovery code|more options)\b/gi;
const known = text => {
  const plain = String(text).normalize('NFKC').replace(/['’]/g, '');
  if (/\p{Sc}|(?![©®™])\p{Extended_Pictographic}/u.test(plain)) return false;
  const rest = plain.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, ' ').replace(/\s+/g, ' ').replace(PHRASES, ' ');
  return (rest.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).every(word => /^\d+$/.test(word) || WORDS.has(word) || location.hostname.split(/[.-]/).includes(word));
};
// Takes up room with nothing in it to say why: a closed shadow root, which
// can't be asked for. Width says little, being 0 in a tab that is off screen,
// and less than 6px is no line of text.
const hollow = el => {
  if (!/-|^(article|aside|blockquote|div|footer|h[1-6]|header|main|nav|p|section|span)$/.test(el.localName) || el.innerText?.trim() || [...el.children].some(child => child.checkVisibility())) return false;
  const box = getComputedStyle(el), px = name => parseFloat(box[name]) || 0;
  if (box.display === 'inline') return el.offsetWidth > 1;
  return el.offsetHeight - px('paddingTop') - px('paddingBottom') - px('borderTopWidth') - px('borderBottomWidth') > 5 && (el.localName.includes('-') || String(el.computedStyleMap().get('height')) === 'auto');
};
// All the page puts in front of the reader, or null where some of it can't be
// read from here: a frame, a shadow root, a picture that says nothing of itself.
const shownBy = (form, button) => {
  const filled = fields.map(({el}) => el), texts = [document.title, document.body.innerText];
  for (const el of document.querySelectorAll('*')) {
    if (!el.checkVisibility()) continue;
    const kind = el.localName;
    if (el.shadowRoot || /^(iframe|frame|object|embed|canvas|video)$/.test(kind) || (kind === 'img' && el.getAttribute('alt') === null)) return null;
    if (kind === 'img' || el.type === 'image') texts.push(el.getAttribute('alt') ?? '');
    if (kind === 'text') texts.push(el.textContent);
    if (/^(input|textarea)$/.test(kind)) texts.push(el.placeholder, filled.includes(el) || /^(password|checkbox|radio|hidden)$/.test(el.type) ? '' : el.value);
    if (kind === 'select') texts.push(...[...el.selectedOptions].map(option => option.textContent));
    const styled = ['::before', '::after'].flatMap(at => [...getComputedStyle(el, at).content.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(found => found[1]));
    texts.push(...styled);
    if (!styled.length && hollow(el)) return null;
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
  try { shown = shownBy(form, button); } catch (_) { return false; }
  if (!shown?.every(known)) return false;
  try { named = [...sent.map(([name]) => name), ...sent.filter(([name]) => !filled(name)).map(([, value]) => String(value)), ...fields.map(({el}) => wordsOf(el)), ...shown, decodeURIComponent(page.pathname + page.hash), decodeURIComponent(to.pathname + to.search)]; } catch (_) { return false; }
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
  return {ok:true,document:window.__carbonSecretDocument,url:location.href,form:fingerprint,label:(button.innerText || button.value || button.getAttribute('aria-label') || '').trim().slice(0,160),login:agrees(loginKind()),signsIn:signsIn()};
}
if (request.alone && !signsIn()) return {ok:false};
if (request.login && loginKind() !== prepared.login) return {ok:false};
const valueOf = (name, el) => request.login ? request.login[partOf(el)] : request.values[name];
if (fields.some(({name,el}) => !valueOf(name, el))) return {ok:false};
const clear = () => { for (const {el} of fields) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,''); el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); } };
try {
  for (const {name,el} of fields) {
    el.style.webkitTextSecurity = 'disc';
    el.setAttribute('data-carbon-secret','');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,valueOf(name, el));
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
  }
  if (location.origin !== target.origin || window.__carbonSecretDocument !== prepared.document || !form.isConnected || !button.isConnected || fields.some(({el})=>!el.isConnected) || JSON.stringify([form.action,form.method,button.getAttribute('formaction'),button.getAttribute('formmethod')]) !== fingerprint || new URL(button.getAttribute('formaction') || form.action,location.href).origin !== target.origin || (request.alone && !signsIn())) { clear(); return {ok:false}; }
  if ((button.getAttribute('formmethod') || form.method).toLowerCase() !== 'post' || !form.reportValidity()) { clear(); return {ok:false}; }
  form.requestSubmit(button);
  return {ok:true};
} catch (_) { clear(); return {ok:false}; }
}
