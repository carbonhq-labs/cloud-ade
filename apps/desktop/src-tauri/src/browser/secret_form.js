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
if (request.action === 'prepare') {
  window.__carbonSecretDocument ??= nonce;
  return {ok:true,document:window.__carbonSecretDocument,url:location.href,form:fingerprint,label:(button.innerText || button.value || button.getAttribute('aria-label') || '').trim().slice(0,160),login:agrees(loginKind())};
}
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
  if (location.origin !== target.origin || window.__carbonSecretDocument !== prepared.document || !form.isConnected || !button.isConnected || fields.some(({el})=>!el.isConnected) || JSON.stringify([form.action,form.method,button.getAttribute('formaction'),button.getAttribute('formmethod')]) !== fingerprint || new URL(button.getAttribute('formaction') || form.action,location.href).origin !== target.origin) { clear(); return {ok:false}; }
  if ((button.getAttribute('formmethod') || form.method).toLowerCase() !== 'post' || !form.reportValidity()) { clear(); return {ok:false}; }
  form.requestSubmit(button);
  return {ok:true};
} catch (_) { clear(); return {ok:false}; }
}
