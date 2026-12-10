// MiniNet Autonomous Identity System (MAIS) — main-process side.
//
// Principle: an AI gets permission to USE an identity, never to see its secrets.
//
//  - The credential broker (vault-broker.js) runs in its own utility process and holds the master key.
//  - This module asks the broker for a password only at the moment of filling a page that it has verified itself
//    (from the browser process, not from the page): the page and every frame involved belong to the identity's site,
//    over https, the form does not send to another site, no AI-made extension runs there.
//  - While a password sits in a page, that tab (and every tab of the same site) is LOCKED for AI tools, code tools
//    are locked everywhere, and afterwards the filled boxes are emptied. If the page stayed the same document (an
//    app that signs in without loading a new page), the tab stays "tainted" — no page code, screenshots or OCR by an
//    AI — until it loads a new page.
//  - Every tool answer an AI gets is scanned for the passwords used recently (also base64 / URL / HTML forms) and
//    any copy is blanked, as a last line of defence.
//  - AI tools: identities, sign_in, create_account, fill_code. There is no tool that returns a password, and none
//    that changes the vault, its policies, its owner PIN, backups or deletion: those are owner-only, through the
//    browser's own window (checked sender) and, for the risky ones, the owner PIN and a Windows confirmation.
'use strict';
const { app, utilityProcess, safeStorage, webContents, dialog, ipcMain } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

let child = null, seq = 0, ready = null, DIR = null, shellWc = () => null, log = () => {}, ext = null, notifyShell = () => {};
const waiting = new Map();
let state = { setUp: false, open: false, error: null };

/* ================= broker process ================= */
function startBroker() {
  if (child) return;
  child = utilityProcess.fork(path.join(__dirname, 'vault-broker.js'), [], { serviceName: 'MiniNet credential broker', stdio: 'ignore' });
  child.on('message', m => { const w = waiting.get(m.id); if (!w) return; waiting.delete(m.id); clearTimeout(w.t); m.ok ? w.ok(m.result) : w.fail(new Error(m.error)); });
  child.on('exit', code => { child = null; state.open = false; for (const w of waiting.values()) w.fail(new Error('The credential broker stopped')); waiting.clear(); log('credential broker stopped (' + code + ')'); });
}
const MUTATING = new Set(['add', 'generate', 'update', 'remove', 'importBackup', 'policySet', 'create', 'open']);
function broker(op, args = {}, ms = 60000) {
  const p = brokerRaw(op, args, ms);
  if (MUTATING.has(op)) p.then(() => setImmediate(refreshSites), () => {});
  return p;
}
function brokerRaw(op, args = {}, ms = 60000) {
  if (!child) startBroker();
  return new Promise((ok, fail) => { const id = ++seq; const t = setTimeout(() => { waiting.delete(id); fail(new Error('The credential broker did not answer')); }, ms); waiting.set(id, { ok, fail, t }); child.postMessage({ id, op, args }); });
}

/* ================= master key (Windows DPAPI via safeStorage) ================= */
const keyFile = () => path.join(DIR, 'key.bin');
const testMode = () => process.env.MININET_VAULT_TEST === '1' && !app.isPackaged;
function protectionInfo() {
  let backend = 'unknown'; try { backend = safeStorage.getSelectedStorageBackend ? safeStorage.getSelectedStorageBackend() : (process.platform === 'win32' ? 'dpapi' : 'unknown'); } catch {}
  if (process.platform === 'win32') backend = 'Windows DPAPI (this Windows user only)';
  if (testMode() && process.platform === 'linux' && backend === 'basic_text' && safeStorage.setUsePlainTextEncryption) { try { safeStorage.setUsePlainTextEncryption(true); } catch {} }   // headless test runs only
  const usable = safeStorage.isEncryptionAvailable() && (process.platform === 'win32' || process.platform === 'darwin' || backend !== 'basic_text' || testMode());
  return { backend, usable };
}
// key.bin = DPAPI( { installId, user, key } )                      — normal: opens by itself when MiniNet starts
//         = DPAPI( { installId, user, sealed: scrypt-passphrase(key) } ) — strong protection: the owner types a
//           passphrase once per MiniNet start. Then another program running as the same Windows user (including an
//           AI app with a shell on this computer) cannot open the vault file at rest, even with DPAPI.
const SCRYPT = { N: 1 << 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
function wrapKey(installId, key, passphrase) {
  const j = { installId, user: require('os').userInfo().username };
  if (passphrase) {
    const salt = crypto.randomBytes(16), k = crypto.scryptSync(String(passphrase), salt, 32, SCRYPT), iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', k, iv); c.setAAD(Buffer.from('mais/key/' + installId));
    const ct = Buffer.concat([c.update(key), c.final()]); k.fill(0);
    j.sealed = { salt: salt.toString('base64'), iv: iv.toString('base64'), ct: ct.toString('base64'), tag: c.getAuthTag().toString('base64') };
  } else j.key = key.toString('base64');
  return safeStorage.encryptString(JSON.stringify(j));
}
function readKeyFile() { return JSON.parse(safeStorage.decryptString(fs.readFileSync(keyFile()))); }
function unwrapKey(passphrase) {
  const j = readKeyFile();
  if (!j.sealed) return { installId: j.installId, key: Buffer.from(j.key, 'base64'), strong: false };
  if (!passphrase) { const e = new Error('locked'); e.locked = true; throw e; }
  const k = crypto.scryptSync(String(passphrase), Buffer.from(j.sealed.salt, 'base64'), 32, SCRYPT);
  try { const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(j.sealed.iv, 'base64')); d.setAAD(Buffer.from('mais/key/' + j.installId)); d.setAuthTag(Buffer.from(j.sealed.tag, 'base64'));
    return { installId: j.installId, key: Buffer.concat([d.update(Buffer.from(j.sealed.ct, 'base64')), d.final()]), strong: true }; }
  catch { throw new Error('Wrong passphrase'); } finally { k.fill(0); }
}
async function openVault(passphrase) {
  protectionInfo();
  if (!fs.existsSync(keyFile())) { state = { setUp: false, open: false, error: null }; return state; }
  let k = null;
  try {
    k = unwrapKey(passphrase);
    await broker('open', { key: k.key, dir: DIR, installId: k.installId });
    state = { setUp: true, open: true, error: null, strong: k.strong };
  } catch (e) {
    if (e.locked) state = { setUp: true, open: false, locked: true, strong: true, error: null };
    else if (/Wrong passphrase/.test(e.message)) throw e;
    else { state = { setUp: true, open: false, error: e.message }; log('ERROR identity vault ' + e.message); }
  }
  finally { if (k) k.key.fill(0); }
  return state;
}
async function setupVault() {
  const p = protectionInfo();
  if (!p.usable) throw new Error('This computer offers no safe way to protect the vault key (' + p.backend + '), so the vault cannot be turned on.');
  if (fs.existsSync(keyFile())) throw new Error('The vault is already set up');
  fs.mkdirSync(DIR, { recursive: true });
  const installId = crypto.randomBytes(16).toString('hex'), key = crypto.randomBytes(32);
  try {
    fs.writeFileSync(keyFile(), wrapKey(installId, key), { mode: 0o600 });
    await broker('create', { key, dir: DIR, installId });
  } finally { key.fill(0); }
  state = { setUp: true, open: true, error: null };
  return state;
}

/* ================= sites ================= */
const TWO_PART = new Set(('co.uk org.uk ac.uk gov.uk me.uk com.ng org.ng gov.ng edu.ng net.ng name.ng co.za org.za com.au net.au org.au co.jp co.in co.ke com.br com.gh com.mx co.nz com.sg com.tr com.cn com.eg ' +
  'github.io gitlab.io vercel.app netlify.app onrender.com pages.dev workers.dev herokuapp.com web.app firebaseapp.com blogspot.com appspot.com azurewebsites.net cloudfront.net').split(' '));
function isLoopback(h) { return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || /\.localhost$/.test(h); }
function siteOf(host) {
  host = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!host || isLoopback(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) return host;
  const p = host.split('.'); if (p.length <= 2) return host;
  const last2 = p.slice(-2).join('.');
  return TWO_PART.has(last2) ? p.slice(-3).join('.') : last2;
}
function originInfo(u) { try { const x = new URL(u); return { origin: x.origin, host: x.hostname, port: x.port, protocol: x.protocol, site: siteOf(x.hostname) }; } catch { return null; } }
// May this identity be used on this exact page or frame address? (judged from the browser's own view of the address)
function allowedFor(identity, url) {
  const o = originInfo(url); if (!o) return false;
  if (o.protocol === 'https:') return o.site === identity.site;
  if (o.protocol === 'http:' && isLoopback(o.host)) return (identity.origins || []).includes(o.origin);   // local test sites: exact address only
  return false;
}

/* ================= locks, taint and the output scrubber ================= */
const locks = new Map();      // webContents id -> site being signed in
const tainted = new Map();    // webContents id -> site (page kept the same document after a password went in)
const CODE_TOOLS = new Set(['run_js', 'run_skill', 'save_skill', 'save_extension', 'toggle_extension', 'delete_extension', 'upload_file', 'download', 'manage_download']);
const PIXEL_TOOLS = new Set(['screenshot', 'read_screen']);
const OK_WHILE_LOCKED = new Set(['list_tabs', 'wake_list', 'ask_user', 'show_message', 'speak', 'request_permission', 'identities', 'list_accounts', 'check_helpers', 'mission_report', 'list_skills', 'list_extensions', 'list_downloads']);
const navCount = new Map();  // webContents id -> how many new pages (documents) it has loaded
function lock(wc, site) {
  locks.set(wc.id, site);
  const clear = () => { tainted.delete(wc.id); navCount.set(wc.id, (navCount.get(wc.id) || 0) + 1); };
  if (!wc.__mnTaintHook) { wc.__mnTaintHook = true; wc.on('did-navigate', clear); wc.once('destroyed', () => { locks.delete(wc.id); tainted.delete(wc.id); navCount.delete(wc.id); }); }
}
function unlock(wc) { locks.delete(wc.id); }
function siteOfWc(wc) { try { return originInfo(wc.getURL()).site; } catch { return ''; } }
// called by the AI tool layer before every tool call
function guard(name, wc) {
  if (OK_WHILE_LOCKED.has(name)) return;
  if (locks.size) {
    if (CODE_TOOLS.has(name)) throw new Error('A sign-in is going on right now; page code, extensions, uploads and downloads are paused until it finishes (a few seconds). Try again in a moment.');
    if (wc) {
      const s = siteOfWc(wc);
      if (locks.has(wc.id) || [...locks.values()].includes(s)) throw new Error('This tab (or another tab of the same site) is signing in right now. Wait for sign_in to finish, then carry on.');
    }
  }
  if (wc && tainted.has(wc.id) && (CODE_TOOLS.has(name) || PIXEL_TOOLS.has(name))) throw new Error('A password was typed into this page and the page has not loaded a new page since, so page code, screenshots and screen reading are off here. Use snapshot/read_text/click, or call reload (or go to another page) to switch them back on.');
}
// fingerprints of passwords used recently (never the passwords): a salted hash per form, its length and first 2 characters
const SALT = crypto.randomBytes(16);
const prints = [];
const fp = s => crypto.createHmac('sha256', SALT).update(s).digest('base64');
function remember(secret) {
  if (!secret || secret.length < 4) return;
  const forms = new Set([secret, encodeURIComponent(secret), Buffer.from(secret, 'utf8').toString('base64'), Buffer.from(secret, 'utf8').toString('base64').replace(/=+$/, ''), JSON.stringify(secret).slice(1, -1),
    secret.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'), [...secret].reverse().join(''), Buffer.from(secret, 'utf8').toString('hex')]);
  for (const f of forms) prints.push({ len: f.length, pre: f.slice(0, 2), h: fp(f), until: Date.now() + 2 * 3600e3 });
}
function scrubText(s) {
  if (!prints.length || typeof s !== 'string') return s;
  const now = Date.now(); for (let i = prints.length - 1; i >= 0; i--) if (prints[i].until < now) prints.splice(i, 1);
  let out = s, hit = false;
  for (const p of prints) {
    if (out.length < p.len) continue;
    for (let i = out.indexOf(p.pre); i >= 0 && i <= out.length - p.len; i = out.indexOf(p.pre, i + 1)) {
      if (fp(out.substr(i, p.len)) === p.h) { out = out.slice(0, i) + '•'.repeat(8) + out.slice(i + p.len); hit = true; }
    }
  }
  if (hit) log('identity: a saved password showed up in a tool answer and was blanked');
  return out;
}
function scrub(r) {
  if (!prints.length || !r) return r;
  if (typeof r === 'string') return scrubText(r);
  if (r.content) return { ...r, content: r.content.map(c => c && c.type === 'text' ? { ...c, text: scrubText(c.text) } : c) };
  return r;
}

/* ================= page work (runs from the browser process) ================= */
const SCAN = `(() => {
  const vis = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.05 && !e.disabled; };
  const lab = e => ((e.labels && e.labels[0] && e.labels[0].innerText) || e.getAttribute('aria-label') || e.placeholder || e.name || e.id || '').trim().replace(/\\s+/g, ' ').slice(0, 60);
  document.querySelectorAll('[data-mn-vf]').forEach(e => e.removeAttribute('data-mn-vf'));
  let n = 0; const fields = [];
  for (const e of document.querySelectorAll('input')) {
    if (!vis(e) || e.readOnly) continue;
    const t = (e.type || 'text').toLowerCase(), ac = (e.getAttribute('autocomplete') || '').toLowerCase(), nm = ((e.name || '') + ' ' + (e.id || '') + ' ' + lab(e)).toLowerCase();
    let kind = null;
    if (t === 'password') kind = /new-password/.test(ac) || /\\b(new|confirm|repeat|again|create|choose|retype|re-enter|verify)\\b/.test(nm) ? 'new-password' : 'password';
    else if (/one-time-code/.test(ac) || (t !== 'email' && /(otp|2fa|mfa|totp|one.?time|verification|security code|auth[a-z]* code|\\bcode\\b|\\btoken\\b|\\bpin\\b)/.test(nm))) kind = 'otp';
    else if (['email', 'text', 'tel', ''].includes(t) && (/username|email/.test(ac) || /(user|e-?mail|login|phone|account|identifier|handle)/.test(nm))) kind = 'username';
    if (!kind) continue;
    const ref = 'f' + (++n); e.setAttribute('data-mn-vf', ref);
    const f = e.form;
    fields.push({ ref, kind, label: lab(e), maxLength: e.maxLength > 0 ? e.maxLength : 0, hasValue: !!e.value,
      form: f ? { action: f.hasAttribute('action') ? f.action : '', method: (f.getAttribute('method') || '').toLowerCase() } : null });
  }
  const said = [...document.querySelectorAll('[role=alert],[aria-live=assertive],[aria-live=polite],.error,.errors,.flash-error,.alert,.invalid-feedback,.form-error')]
    .filter(vis).map(e => (e.innerText || '').trim()).filter(Boolean).join(' / ').slice(0, 300);
  return { fields, said };
})()`;
const FILL = (ref, value) => `(() => { const e = document.querySelector('[data-mn-vf="${ref}"]'); if (!e) return 'gone';
  e.focus(); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(e, ${JSON.stringify(value)});
  e.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' })); e.dispatchEvent(new Event('change', { bubbles: true }));
  e.setAttribute('data-mn-vault', '1'); return e.value.length === ${value.length} ? 'ok' : 'rejected'; })()`;
const SUBMIT = ref => `(() => { const e = document.querySelector('[data-mn-vf="${ref}"]'); if (!e) return 'gone';
  const vis = x => { const r = x.getBoundingClientRect(), s = getComputedStyle(x); return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none' && !x.disabled; };
  const words = /^(sign ?in|log ?in|login|continue|next|submit|verify|confirm|sign ?up|register|create( an| my)? account|join( now)?|get started|done|proceed|send)$/i;
  const txt = b => (b.innerText || b.value || b.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ');
  const f = e.form;
  let b = f && [...f.querySelectorAll('button, input[type=submit], input[type=image]')].find(x => vis(x) && ((x.type || '').toLowerCase() === 'submit' || words.test(txt(x))));
  if (!b) { const near = (e.closest('form, [role=form], [role=dialog], main, section') || document); b = [...near.querySelectorAll('button, [role=button], input[type=submit]')].find(x => vis(x) && words.test(txt(x))); }
  if (b) { b.click(); return 'pressed "' + txt(b).slice(0, 30) + '"'; }
  if (f && f.requestSubmit) { f.requestSubmit(); return 'sent the form'; }
  return 'enter'; })()`;
const CLEAN = `(() => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; let n = 0;
  for (const e of document.querySelectorAll('[data-mn-vault], input[type=password]')) { if (e.value) { set.call(e, ''); e.dispatchEvent(new Event('input', { bubbles: true })); n++; } e.removeAttribute('data-mn-vault'); }
  document.querySelectorAll('[data-mn-vf]').forEach(e => e.removeAttribute('data-mn-vf')); return n; })()`;

const frames = wc => { try { return wc.mainFrame.framesInSubtree.filter(f => !f.detached); } catch { return [wc.mainFrame]; } };
// a frame can be swapped out at any moment by a page load ("Object has been destroyed"): always a rejected promise, never a throw
const fjs = (f, code, ms = 15000) => { let t, run; try { run = f.executeJavaScript(code, true); } catch (e) { return Promise.reject(new Error('the page changed while signing in')); } return Promise.race([run, new Promise((_, no) => { t = setTimeout(() => no(new Error('the page did not answer in time')), ms); })]).finally(() => clearTimeout(t)); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function settle(wc, ms = 12000) {
  const t0 = Date.now(); await sleep(400);
  while (Date.now() - t0 < 1500 && !wc.isLoading()) await sleep(100);
  while (wc.isLoading() && Date.now() - t0 < ms) await sleep(150);
  await sleep(700);
}
function enter(wc) { for (const type of ['keyDown', 'char', 'keyUp']) wc.sendInputEvent({ type, keyCode: type === 'char' ? '\r' : 'Enter' }); }

// Can a password for `identity` go into this page at all? Checked from the browser's own view of every address.
function pageProblem(wc, identity) {
  const top = wc.getURL();
  if (!allowedFor(identity, top)) {
    const o = originInfo(top);
    return `this page is ${o ? o.origin : 'not a web page'}, but the saved sign-in is for ${identity.site}` + (o && o.protocol === 'http:' ? ' (and the page is not secure https)' : '') + '. Passwords only go to the site they belong to.';
  }
  if (ext) {
    // extensions whose code was put into THIS page (MiniNet keeps untrusted ones out of sites with saved sign-ins,
    // so this only happens to a page that was open before its sign-in was saved: a reload fixes it)
    const inPage = new Set(wc.__mnInjected || []);
    const risky = ext.list().filter(e => inPage.has(e.id) && e.hasJs && !extTrusted(e));
    if (risky.length) return `browser extension(s) ${risky.map(e => '"' + e.name + '"').join(', ')} put code into this page, and it could read a password. Reload the page (MiniNet keeps untrusted extensions off sites with saved sign-ins) and call again.`;
  }
  return null;
}
function formProblem(field, identity) {
  if (!field.form) return null;
  if (field.form.method === 'get') return 'the form would put the password into the page address (method GET)';
  if (field.form.action && /^https?:/i.test(field.form.action) && !allowedFor(identity, field.form.action)) { const o = originInfo(field.form.action); return 'the form sends what is typed to another site (' + (o ? o.host : field.form.action) + ')'; }
  return null;
}
async function scanAll(wc, identity) {
  const found = [], ignored = [];
  for (const f of frames(wc)) {
    let url = ''; try { url = f.url; } catch { continue; }
    let r; try { r = await fjs(f, SCAN, 8000); } catch { continue; }
    if (!r || !r.fields.length) continue;
    if (!allowedFor(identity, url)) { if (r.fields.some(x => /password/.test(x.kind))) ignored.push(originInfo(url) ? originInfo(url).origin : 'an embedded frame'); continue; }
    found.push({ frame: f, url, ...r });
  }
  return { found, ignored };
}
async function fillField(wc, slot, field, value) {
  // the frame must still show the same address it showed when it was checked (no redirect in between)
  let now = ''; try { now = slot.frame.url; } catch {}
  if (now !== slot.url) throw new Error('the page changed address while signing in, so nothing was typed there');
  const r = await fjs(slot.frame, FILL(field.ref, value), 8000);
  if (r !== 'ok') throw new Error(r === 'gone' ? 'the box disappeared before it could be filled' : 'the page did not accept the typed value');
}
async function cleanAll(wc, identity) {
  let n = 0;
  for (const f of frames(wc)) { try { if (allowedFor(identity, f.url)) n += await fjs(f, CLEAN, 5000) || 0; } catch {} }
  return n;
}

/* sites with saved sign-ins: untrusted extensions are kept off them */
let siteCache = new Set(), originCache = new Set();
async function refreshSites() { try { if (!state.open) { siteCache = new Set(); originCache = new Set(); return; } const l = await broker('list'); siteCache = new Set(l.map(i => i.site)); originCache = new Set(l.flatMap(i => i.origins || [])); await policy(); } catch {} }
function protectsUrl(url) { const o = originInfo(url); if (!o) return false; if (o.protocol === 'https:') return siteCache.has(o.site); if (o.protocol === 'http:' && isLoopback(o.host)) return originCache.has(o.origin); return false; }
function extTrusted(e) { return (e.author === 'MiniNet' && e.id === 'reading-ruler') || (((policyCache || {}).trustedExtensions) || []).includes(e.id); }

/* ================= policy and permissions ================= */
let policyCache = null;
async function policy() { policyCache = await broker('policyGet'); return policyCache; }
const highRisk = (site, pol) => (pol.askAlwaysSites || []).some(w => w && site.includes(String(w).toLowerCase()));
const askedRecently = new Map();   // agent|identity -> time the owner said yes to a "ask" identity
// tools: { prompt(key, op, args), waitShort(p), WAITING }
async function permit(agentName, identity, action, T) {
  if (agentName === 'owner') return;
  const pol = await policy();
  if (pol.agents !== '*' && !(Array.isArray(pol.agents) && pol.agents.includes(agentName))) throw new Error(`The owner has not allowed ${agentName} to use saved identities.`);
  if (action === 'sign_in') {
    if (pol.aiSignIn === 'off' || identity.aiUse === 'off') throw new Error(`The owner keeps "${identity.label}" for themself: AIs may not sign in with it. Use ask_user.`);
    if (identity.agents && identity.agents !== '*' && !identity.agents.includes(agentName)) throw new Error(`The owner allowed only ${identity.agents.join(', ')} to use "${identity.label}".`);
    const needAsk = pol.aiSignIn === 'ask' || identity.aiUse === 'ask' || highRisk(identity.site, pol);
    const k = agentName + '|' + identity.id;
    if (needAsk && !(askedRecently.get(k) > Date.now() - 12 * 3600e3)) {
      const r = await T.waitShort(T.prompt(agentName + ':idsign:' + identity.id, 'ask', { client: agentName, question: `${agentName} wants to sign in to ${identity.site} as ${identity.username || identity.label} with your saved password (it types it without seeing it). Allow?`, options: ['Allow', 'Allow for 12 hours', 'No'] }));
      if (r === T.WAITING) throw new Error('Waiting for the owner to allow this sign-in in MiniNet Browser — call sign_in again in a moment.');
      const a = String(r && r.answer || ''); if (!/^allow/i.test(a)) throw new Error('The owner did not allow this sign-in.');
      if (/12/.test(a)) askedRecently.set(k, Date.now());
    }
    return;
  }
  if (action === 'create') {
    if (pol.aiCreateAccounts === 'off') throw new Error('The owner does not let AIs create accounts. Use ask_user.');
    if (pol.aiCreateAccounts === 'ask' || highRisk(identity.site, pol)) {
      const r = await T.waitShort(T.prompt(agentName + ':idcreate:' + identity.site + ':' + identity.username, 'ask', { client: agentName, question: `${agentName} wants to create an account on ${identity.site}` + (identity.username ? ` as ${identity.username}` : '') + '. MiniNet makes a strong password, saves it in your vault and types it in; the AI never sees it. Allow?', options: ['Allow', 'No'] }));
      if (r === T.WAITING) throw new Error('Waiting for the owner to allow creating this account — call create_account again in a moment.');
      if (!/^allow/i.test(String(r && r.answer || ''))) throw new Error('The owner did not allow creating this account.');
    }
  }
}

/* ================= sign in / create account ================= */
async function chooseIdentity(url, idOrUser) {
  const o = originInfo(url); if (!o) throw new Error('Open the website first.');
  const all = await broker('list');
  let c = all.filter(i => i.status !== 'retired' && allowedFor(i, url));
  if (idOrUser) c = c.filter(i => i.id === idOrUser || i.username === idOrUser || i.label === idOrUser);
  if (!c.length) throw new Error(idOrUser ? `No saved identity "${idOrUser}" for ${o.site}. Call identities to see what is saved.` : `No saved sign-in for ${o.site}. Call identities to see the saved sites, or create_account to make one.`);
  if (c.length > 1) throw new Error(`Several identities are saved for ${o.site}: ` + c.map(i => `${i.id} (${i.username || i.label})`).join(', ') + '. Pass identity: <id> to choose one.');
  return c[0];
}
// one locked run: fill what the page asks for (username, password, authenticator code), press its button, repeat
async function run(wc, identity, who, { mode = 'sign_in', submit = true, rules } = {}) {
  await policy();
  const prob = pageProblem(wc, identity); if (prob) throw new Error('Not typed: ' + prob);
  const steps = [];
  let ignoredNote = '', filledSecret = false, lastSaid = '', success = false;
  lock(wc, identity.site);
  const navsBefore = navCount.get(wc.id) || 0;
  try {
    let retries = 0;
    for (let round = 0; round < 5; round++) {
      if (wc.isLoading()) await settle(wc);
      const pp = pageProblem(wc, identity); if (pp) { steps.push('stopped: ' + pp); break; }
      try {
      const { found, ignored } = await scanAll(wc, identity);
      if (ignored.length) ignoredNote = 'Ignored password boxes from other sites embedded in the page: ' + [...new Set(ignored)].join(', ') + '.';
      lastSaid = found.map(f => f.said).filter(Boolean).join(' / ');
      const pick = kinds => { for (const s of found) { const fl = s.fields.filter(f => kinds.includes(f.kind)); if (fl.length) return { slot: s, fields: fl }; } return null; };
      const newPw = pick(['new-password']) || (mode === 'create' ? pick(['password']) : null);
      const pw = mode === 'create' ? newPw : pick(['password']);
      const user = pick(['username']);
      const otp = pick(['otp']);
      let did = null, submitRef = null, slot = null;
      if (pw) {
        slot = pw.slot;
        for (const f of pw.fields) { const fp2 = formProblem(f, identity); if (fp2) throw new Error('Not typed: ' + fp2 + '.'); }
        const u = user && user.slot === slot ? user.fields.find(f => !f.hasValue) : null;
        if (u && identity.username) { await fillField(wc, slot, u, identity.username); steps.push('typed the username into "' + u.label + '"'); }
        if (mode === 'create' && pw.fields[0].maxLength && pw.fields[0].maxLength < 20 && !identity.__regen) { await broker('regenerate', { id: identity.id, rules: { ...(rules || {}), length: pw.fields[0].maxLength } }); identity.__regen = true; }
        const secret = await broker('secret', { id: identity.id, field: 'password' });
        remember(secret);
        try { for (const f of pw.fields) await fillField(wc, slot, f, secret); } finally { /* the only copy here goes out of scope now */ }
        filledSecret = true;
        steps.push(mode === 'create' ? `typed a new strong password (saved in the vault) into ${pw.fields.length} box${pw.fields.length > 1 ? 'es' : ''}` : 'typed the saved password');
        did = 'password'; submitRef = pw.fields[pw.fields.length - 1].ref;
      } else if (otp && mode === 'sign_in') {
        const pol = await policy();
        if (identity.hasTotp && (who === 'owner' || pol.authenticatorCodes !== 'off')) {
          slot = otp.slot;
          const code = await broker('secret', { id: identity.id, field: 'totp' });
          await fillField(wc, slot, otp.fields[0], code);
          steps.push('typed the 6-digit authenticator code'); did = 'otp'; submitRef = otp.fields[0].ref;
        } else { steps.push(identity.hasTotp ? 'the page asks for a code; the owner switched automatic authenticator codes off' : 'the page asks for a code that is not in the vault (use fill_code with source "email" if it was emailed, or ask_user)'); break; }
      } else if (user && mode === 'sign_in' && identity.username) {
        slot = user.slot; const u = user.fields[0];
        if (formProblem(u, identity)) throw new Error('Not typed: ' + formProblem(u, identity) + '.');
        await fillField(wc, slot, u, identity.username); steps.push('typed the username'); did = 'username'; submitRef = u.ref;
      } else break;
      if (!submit) break;
      const how = await fjs(slot.frame, SUBMIT(submitRef), 8000).catch(() => 'enter');
      if (how === 'enter') enter(wc);
      steps.push(how === 'enter' ? 'pressed Enter' : how);
      await settle(wc);
      // a site that moved to a page of another site while signing in: stop typing anything else
      if (!allowedFor(identity, wc.getURL())) { steps.push('the page moved on to ' + (originInfo(wc.getURL()) || {}).host); success = did !== 'username'; break; }
      const again = await scanAll(wc, identity);
      const stillPw = again.found.some(s => s.fields.some(f => /password/.test(f.kind)));
      lastSaid = again.found.map(f => f.said).filter(Boolean).join(' / ');
      if (did === 'password' && !stillPw) success = true;
      if (did === 'otp' && !again.found.some(s => s.fields.some(f => f.kind === 'otp'))) { success = true; break; }
      if (did === 'password' && stillPw) break;   // wrong password or the site wants something else: stop, report what it says
      } catch (e) {
        // the page loaded a new page in the middle of a step: look again (twice at most); anything else stops
        if (/changed|destroyed|disappeared/i.test(e.message) && retries++ < 2) { await settle(wc); continue; }
        throw e;
      }
    }
  } finally {
    let emptied = 0;
    if (filledSecret) emptied = await cleanAll(wc, identity).catch(() => 0);
    // the password went into a page that is still the same document (an app that signs in without loading a new page,
    // or a sign-in that failed): its own code may still hold the password, so AIs get no page code or pixels there
    if (filledSecret && (navCount.get(wc.id) || 0) === navsBefore) tainted.set(wc.id, identity.site);
    unlock(wc);
    if (emptied) steps.push('emptied ' + emptied + ' password box' + (emptied > 1 ? 'es' : '') + ' that still held it');
  }
  return { steps, success, said: lastSaid, ignoredNote };
}

/* ================= AI tools ================= */
function installTools(TOOLS, T) {
  const text = T.text;
  const needOpen = () => { if (!state.open) throw new Error(state.locked ? 'The identity vault is locked (strong protection): the owner unlocks it once in MiniNet → Passwords after starting MiniNet. Use ask_user to ask them.' : state.setUp ? 'The identity vault could not be opened on this computer: ' + (state.error || '') : 'The owner has not turned on the identity vault yet (MiniNet → Passwords). Use ask_user.'); };
  Object.assign(TOOLS, {
    identities: {
      level: 'browser',
      description: 'List the sign-ins (identities) saved in the owner\'s vault that you may use: site, username, whether a password / authenticator is saved and whether you may use it. You never see passwords: use sign_in to log in with one, create_account to make a new account with a new saved password, fill_code for codes.',
      schema: { site: { type: 'string', description: 'Optional: only this site, e.g. github.com' } },
      run: async a => {
        if (!state.open) { const b = await broker('status').then(() => 'running', e => 'not running: ' + e.message); return text({ vault: state.locked ? 'locked until the owner unlocks it in MiniNet → Passwords (strong protection)' : state.setUp ? 'cannot open: ' + state.error : 'not turned on (the owner turns it on in MiniNet → Passwords)', identities: [], credential_broker: b }); }
        const pol = await policy();
        const list = (await broker('list', a.site ? { site: siteOf(String(a.site).replace(/^https?:\/\//, '').split('/')[0]) } : {}));
        return text({ identities: list.map(i => ({ identity: i.id, site: i.site, username: i.username, label: i.label, status: i.status, has_password: i.hasPassword, has_authenticator: i.hasTotp,
          you_may_sign_in: pol.aiSignIn !== 'off' && i.aiUse !== 'off' ? (pol.aiSignIn === 'ask' || i.aiUse === 'ask' || highRisk(i.site, pol) ? 'yes, after the owner allows it' : 'yes') : 'no', last_used: i.lastUsed ? new Date(i.lastUsed).toISOString() : null })),
          creating_accounts: pol.aiCreateAccounts === 'auto' ? 'allowed' : pol.aiCreateAccounts === 'ask' ? 'allowed after the owner says yes' : 'not allowed', email_codes: pol.emailCodes === 'fill' ? 'typed into the page for you, never shown' : 'shown to you' });
      }
    },
    sign_in: {
      level: 'browser',
      description: 'Sign in on the page open in the tab with a sign-in saved in the owner\'s vault. MiniNet checks the page really belongs to that site, types the username and password itself (you never see them), presses the sign-in button, handles a username-first step and an authenticator code, and tells you what happened. Open the site\'s login page first. If several identities exist for the site, pass identity.',
      schema: { identity: { type: 'string', description: 'Identity id or username from identities (only needed when the site has several)' }, submit: { type: 'boolean', description: 'Press the sign-in button (default true)' }, ...T.TAB },
      run: async (a, client) => {
        needOpen();
        const { wc } = await T.tabWC(a.tab);
        const identity = await chooseIdentity(wc.getURL(), a.identity);
        try { await permit(client, identity, 'sign_in', T); }
        catch (e) { await broker('audit', { who: client, action: 'sign-in refused', site: identity.site, identity: identity.id, label: identity.label, result: e.message }); throw e; }
        let r;
        try { r = await run(wc, identity, client, { mode: 'sign_in', submit: a.submit !== false }); }
        catch (e) { await broker('audit', { who: client, action: 'sign-in stopped', site: identity.site, identity: identity.id, label: identity.label, result: e.message }); throw e; }
        await broker('touch', { id: identity.id, ok: r.success }).catch(() => {});
        await broker('audit', { who: client, action: 'sign-in', site: identity.site, identity: identity.id, label: identity.label, result: (r.success ? 'looks signed in. ' : 'not confirmed. ') + r.steps.join('; ') });
        T.notify({ type: 'log', text: `${client} signed in to ${identity.site} as ${identity.username || identity.label} (password typed by MiniNet)` });
        return text({ identity: identity.id, site: identity.site, username: identity.username, done: r.steps, looks_signed_in: r.success, page_says: r.said || undefined, page_now: T.displayUrl(wc.getURL()), title: wc.getTitle(),
          note: [r.ignoredNote, tainted.has(wc.id) ? 'The page signed in without loading a new page, so page code and screenshots stay off in this tab until it loads a new page (reload is fine).' : ''].filter(Boolean).join(' ') || undefined });
      }
    },
    create_account: {
      level: 'browser',
      description: 'Finish a sign-up form on the page with a NEW strong password that MiniNet makes, saves in the owner\'s vault and types in itself (you never see it). First fill the other boxes yourself (name, email, username, tick the terms box if the owner agreed), then call this; it fills the password and confirm-password boxes and presses the sign-up button. Later, sign_in logs in with it. Creating an account needs the owner\'s OK unless they allowed it in advance.',
      schema: { username: { type: 'string', description: 'The email or username the account is created with (as typed into the form)' }, label: { type: 'string' }, password_rules: { type: 'object', description: 'Optional site rules, e.g. {"length": 16, "symbols": false}', properties: { length: { type: 'integer' }, symbols: {} } }, identity: { type: 'string', description: 'Only to try again after the site rejected the form: the identity id returned the first time' }, submit: { type: 'boolean', description: 'Press the sign-up button (default true)' }, ...T.TAB },
      required: ['username'],
      run: async (a, client) => {
        needOpen();
        const { wc } = await T.tabWC(a.tab);
        const o = originInfo(wc.getURL());
        if (!o || !(o.protocol === 'https:' || (o.protocol === 'http:' && isLoopback(o.host)))) throw new Error('Open the site\'s sign-up page (https) first.');
        let identity;
        if (a.identity) { identity = (await broker('list')).find(i => i.id === a.identity); if (!identity || !allowedFor(identity, wc.getURL())) throw new Error('No pending identity ' + a.identity + ' for this site.'); }
        else {
          const draft = { site: o.site, username: String(a.username), origins: [o.origin], label: a.label || (String(a.username) + ' @ ' + o.site) };
          try { await permit(client, draft, 'create', T); } catch (e) { await broker('audit', { who: client, action: 'create refused', site: o.site, label: draft.label, result: e.message }); throw e; }
          const prob = pageProblem(wc, draft); if (prob) throw new Error('Not created: ' + prob);
          identity = await broker('generate', { origins: [o.origin], site: o.site, username: String(a.username), label: draft.label, rules: a.password_rules || {}, createdBy: client });
        }
        let r;
        try { r = await run(wc, identity, client, { mode: 'create', submit: a.submit !== false, rules: a.password_rules }); }
        catch (e) { await broker('audit', { who: client, action: 'create stopped', site: identity.site, identity: identity.id, label: identity.label, result: e.message }); throw new Error(e.message + ` (the new password is kept as pending identity ${identity.id}; pass identity: "${identity.id}" to try again)`); }
        if (!r.steps.some(s => /new strong password/.test(s))) throw new Error('No password box for a new account was found on this page. Open the sign-up form first.' + (r.ignoredNote ? ' ' + r.ignoredNote : ''));
        if (r.success) await broker('touch', { id: identity.id, ok: true }).catch(() => {});
        await broker('audit', { who: client, action: 'account created', site: identity.site, identity: identity.id, label: identity.label, result: (r.success ? 'site accepted it. ' : 'not confirmed yet. ') + r.steps.join('; ') });
        T.notify({ type: 'log', text: `${client} created an account on ${identity.site} (${identity.username}); its password is in your vault` });
        return text({ identity: identity.id, site: identity.site, username: identity.username, done: r.steps, looks_created: r.success, page_says: r.said || undefined, page_now: T.displayUrl(wc.getURL()),
          next: r.success ? 'The account password is saved in the vault. Use sign_in to log in with it later.' : 'Check the page (snapshot). If the site asks to fix something, fix it and call create_account again with identity: "' + identity.id + '".' });
      }
    },
    fill_code: {
      level: 'browser',
      description: 'Type a sign-in code into the page without showing it to you: source "authenticator" uses the authenticator saved with the identity (2-step codes), source "email" reads the code the site just emailed to the owner\'s Gmail (from that same site only, last 15 minutes). The code box must be on screen.',
      schema: { source: { type: 'string', enum: ['authenticator', 'email'] }, identity: { type: 'string' }, from: { type: 'string', description: 'email only: sender name if it differs from the site' }, gmail: { type: 'string' }, submit: { type: 'boolean', description: 'Press the button after (default true)' }, ...T.TAB },
      required: ['source'],
      run: async (a, client) => {
        const { wc } = await T.tabWC(a.tab);
        if (a.source === 'authenticator') {
          needOpen();
          const identity = await chooseIdentity(wc.getURL(), a.identity);
          if (!identity.hasTotp) throw new Error('No authenticator is saved for ' + (identity.username || identity.label) + '. The owner can add it in Passwords.');
          await permit(client, identity, 'sign_in', T);
          const r = await run(wc, identity, client, { mode: 'sign_in', submit: a.submit !== false });
          await broker('audit', { who: client, action: 'authenticator code', site: identity.site, identity: identity.id, label: identity.label, result: r.steps.join('; ') });
          return text({ done: r.steps, looks_signed_in: r.success, page_says: r.said || undefined, page_now: T.displayUrl(wc.getURL()) });
        }
        const got = await T.findEmailCode(a, client);
        if (!got || !got.code) return text(got && got.note ? { code_typed: false, note: got.note } : { code_typed: false });
        const typed = await fillCode(wc, got.code, a.submit !== false);
        if (state.open) await broker('audit', { who: client, action: 'email code', site: siteOfWc(wc), result: typed.ok ? 'typed' : typed.why }).catch(() => {});
        return text({ code_typed: typed.ok, from: got.from, gmail: got.gmail, done: typed.steps, page_now: T.displayUrl(wc.getURL()), note: typed.ok ? undefined : typed.why });
      }
    }
  });
  for (const n of ['identities', 'sign_in', 'create_account', 'fill_code']) TOOLS[n].vault = true;
}
// type an emailed code into this page's code box (it came from the same site — checked by the email lookup)
async function fillCode(wc, code, submit) {
  remember(code);
  const top = originInfo(wc.getURL()), site = top ? top.site : '';
  if (!top || !(top.protocol === 'https:' || (top.protocol === 'http:' && isLoopback(top.host)))) return { ok: false, why: 'The page is not a secure (https) page, so the code was not typed.', steps: [] };
  for (const f of frames(wc)) {
    const o = originInfo(f.url);
    if (!o || o.site !== site || o.protocol !== top.protocol) continue;   // only the site's own frames, never an embedded stranger
    let r; try { r = await fjs(f, SCAN, 8000); } catch { continue; }
    const box = (r.fields || []).filter(x => x.kind === 'otp');
    if (!box.length) continue;
    lock(wc, site);
    try {
      const slot = { frame: f, url: f.url }, steps = [];
      if (box.length >= code.length && box.every(b => b.maxLength === 1)) { for (let i = 0; i < code.length; i++) await fillField(wc, slot, box[i], code[i]); }
      else await fillField(wc, slot, box[0], code);
      steps.push('typed the ' + code.length + '-digit code');
      if (submit) { const how = await fjs(f, SUBMIT(box[box.length - 1].ref), 8000).catch(() => 'enter'); if (how === 'enter') enter(wc); steps.push(how === 'enter' ? 'pressed Enter' : how); await settle(wc); }
      return { ok: true, steps };
    } finally { unlock(wc); }
  }
  return { ok: false, why: 'No code box was found on the page. Click the box where the code goes (or open the code step) and call again.', steps: [] };
}

/* ================= owner side (only from MiniNet's own window) ================= */
const offers = new Map();   // id -> { wcId, origin, site, username, password, isNew, t }
function fromShell(e) { const s = shellWc(); return !!(s && e.sender === s && e.senderFrame === s.mainFrame); }
async function ownerVerified(pin, why) {
  const st = await broker('status');
  if (st.hasPin) { const r = await broker('checkPin', { pin }); if (!r.ok) throw new Error('Wrong PIN'); }
  const w = shellWc(); const parent = w && require('electron').BrowserWindow.fromWebContents(w);
  const r = await dialog.showMessageBox(parent, { type: 'warning', buttons: ['Yes', 'Cancel'], defaultId: 1, cancelId: 1, title: 'MiniNet Passwords', message: why, detail: 'Only continue if you asked for this yourself.' });
  if (r.response !== 0) throw new Error('Cancelled');
}
async function ownerOp(op, a = {}) {
  switch (op) {
    case 'status': { const p = protectionInfo(); let st = {}; if (state.open) st = await broker('status'); return { ...state, protection: p.backend + (state.strong ? ' + your passphrase' : ''), protectionUsable: p.usable, hasPin: !!st.hasPin, count: st.count || 0, policy: st.policy || null }; }
    case 'unlock': { if (state.open) return ownerOp('status'); await openVault(a.passphrase); if (state.open) await broker('audit', { who: 'owner', action: 'unlocked', result: 'strong protection' }); return ownerOp('status'); }
    case 'strong': {   // turn strong protection on (a.passphrase) or off (a.passphrase empty, a.current = the current one)
      if (!state.open) throw new Error('Open the vault first');
      const cur = readKeyFile(); let k;
      if (cur.sealed) { k = unwrapKey(a.current); } else { k = unwrapKey(); }
      try {
        if (a.passphrase) { if (String(a.passphrase).length < 10) throw new Error('The passphrase needs at least 10 characters'); await ownerVerified(a.pin, 'Ask for a passphrase every time MiniNet starts? Without it your AIs cannot sign in until you unlock the vault. If you forget it, only a backup file brings your sign-ins back.'); }
        else await ownerVerified(a.pin, 'Turn strong protection off? The vault will open by itself again when MiniNet starts.');
        fs.writeFileSync(keyFile() + '.tmp', wrapKey(k.installId, k.key, a.passphrase || null), { mode: 0o600 }); fs.renameSync(keyFile() + '.tmp', keyFile());
      } finally { k.key.fill(0); }
      state.strong = !!a.passphrase;
      await broker('audit', { who: 'owner', action: a.passphrase ? 'strong protection on' : 'strong protection off' }); return ownerOp('status');
    }
    case 'setup': { await setupVault(); if (a.policy) await broker('policySet', { policy: a.policy }); if (a.pin) await broker('setPin', { pin: a.pin }); await broker('audit', { who: 'owner', action: 'setup', result: 'policies set' }); return ownerOp('status'); }
    case 'list': return state.open ? broker('list') : [];
    case 'add': {
      const o = originInfo(/^https?:\/\//.test(a.url || '') ? a.url : 'https://' + String(a.url || '').trim());
      if (!o || !o.host || !/\./.test(o.host) && !isLoopback(o.host)) throw new Error('Type the website address, e.g. github.com');
      const m = await broker('add', { origins: [o.origin], site: o.site, username: a.username || '', password: a.password || '', totp: a.totp || '', label: a.label || '', aiUse: a.aiUse || 'auto', createdBy: 'owner' });
      await broker('audit', { who: 'owner', action: 'identity added', site: m.site, identity: m.id, label: m.label }); return m;
    }
    case 'update': { const m = await broker('update', a); await broker('audit', { who: 'owner', action: 'identity changed', site: m.site, identity: m.id, label: m.label, result: Object.keys(a).filter(k => k !== 'id' && k !== 'password' && k !== 'totp').join(', ') + (a.password ? ' password' : '') + (a.totp !== undefined ? ' authenticator' : '') }); return m; }
    case 'remove': { const m = await broker('get', { id: a.id }); await ownerVerified(a.pin, `Delete the saved sign-in "${m.label}" (${m.site})? This cannot be undone unless you have a backup.`); const r = await broker('remove', { id: a.id }); await broker('audit', { who: 'owner', action: 'identity deleted', site: m.site, identity: m.id, label: m.label }); return r; }
    case 'reveal': { const m = await broker('get', { id: a.id }); await ownerVerified(a.pin, `Show the password for "${m.label}" (${m.site}) on screen?`); await broker('audit', { who: 'owner', action: 'password shown', site: m.site, identity: m.id, label: m.label }); return { password: await broker('secret', { id: a.id, field: 'password' }) }; }
    case 'policy': { const cur = await broker('policyGet'); const loosen = a.policy && ((a.policy.aiCreateAccounts === 'auto' && cur.aiCreateAccounts !== 'auto') || (a.policy.emailCodes === 'show' && cur.emailCodes !== 'show') || (a.policy.trustedExtensions && a.policy.trustedExtensions.length > (cur.trustedExtensions || []).length));
      if (loosen) await ownerVerified(a.pin, 'Give AIs more freedom with your identities (create accounts without asking / see email codes / trust an extension)?');
      const p = await broker('policySet', { policy: a.policy || {} }); policyCache = p; await broker('audit', { who: 'owner', action: 'policy changed', result: JSON.stringify(a.policy).slice(0, 280) }); return p; }
    case 'setPin': { const st = await broker('status'); if (st.hasPin) { const r = await broker('checkPin', { pin: a.oldPin }); if (!r.ok) throw new Error('Wrong current PIN'); } const r = await broker('setPin', { pin: a.pin }); await broker('audit', { who: 'owner', action: a.pin ? 'PIN set' : 'PIN removed' }); return r; }
    case 'audit': return broker('auditRead', { n: a.n || 200 });
    case 'export': {
      await ownerVerified(a.pin, 'Save an encrypted backup of all your saved sign-ins? Keep the passphrase safe: without it the backup cannot be opened.');
      const w = shellWc(); const parent = w && require('electron').BrowserWindow.fromWebContents(w);
      const r = await dialog.showSaveDialog(parent, { title: 'Save vault backup', defaultPath: 'MiniNet-identities-' + new Date().toISOString().slice(0, 10) + '.mnbackup', filters: [{ name: 'MiniNet identity backup', extensions: ['mnbackup'] }] });
      if (r.canceled || !r.filePath) throw new Error('Cancelled');
      fs.writeFileSync(r.filePath, await broker('exportBackup', { passphrase: a.passphrase }, 120000));
      await broker('audit', { who: 'owner', action: 'backup saved', result: path.basename(r.filePath) }); return { saved: r.filePath };
    }
    case 'import': {
      await ownerVerified(a.pin, 'Load sign-ins from a backup file into this vault?');
      const w = shellWc(); const parent = w && require('electron').BrowserWindow.fromWebContents(w);
      const r = await dialog.showOpenDialog(parent, { title: 'Open vault backup', filters: [{ name: 'MiniNet identity backup', extensions: ['mnbackup'] }], properties: ['openFile'] });
      if (r.canceled || !r.filePaths[0]) throw new Error('Cancelled');
      const res = await broker('importBackup', { blob: fs.readFileSync(r.filePaths[0], 'utf8'), passphrase: a.passphrase, replace: false }, 120000);
      await broker('audit', { who: 'owner', action: 'backup loaded', result: res.added + ' added' }); return res;
    }
    case 'matches': { const wc = webContents.fromId(+a.wcId); if (!wc || !state.open) return []; const u = wc.getURL(); return (await broker('list')).filter(i => allowedFor(i, u)).map(i => ({ id: i.id, label: i.label, username: i.username, hasTotp: i.hasTotp })); }
    case 'fill': {
      const wc = webContents.fromId(+a.wcId); if (!wc) throw new Error('That tab is gone');
      const identity = (await broker('list')).find(i => i.id === a.id); if (!identity) throw new Error('No such identity');
      const r = await run(wc, identity, 'owner', { mode: 'sign_in', submit: !!a.submit });
      await broker('audit', { who: 'owner', action: 'filled', site: identity.site, identity: identity.id, label: identity.label, result: r.steps.join('; ') });
      return { steps: r.steps };
    }
    case 'offer': {
      const o = offers.get(a.id); if (!o) throw new Error('That offer expired');
      offers.delete(a.id);
      if (a.answer === 'never') { await broker('neverAdd', { site: o.site }); return { ok: true }; }
      if (a.answer !== 'save') return { ok: true };
      if (!state.open) throw new Error('Turn on the vault first');
      const same = (await broker('list', { site: o.site })).find(i => i.username === o.username);
      const m = same ? await broker('update', { id: same.id, password: o.password }) : await broker('add', { origins: [o.origin], site: o.site, username: o.username, password: o.password, createdBy: 'owner (saved while typing)', aiUse: 'auto' });
      o.password = null;
      await broker('audit', { who: 'owner', action: same ? 'password updated' : 'password saved', site: m.site, identity: m.id, label: m.label }); return m;
    }
    case 'undoAutoSave': {
      const at = autoSaved.get(a.id); if (!at || Date.now() - at > 30 * 60e3) throw new Error('That sign-in can only be removed in Passwords now');
      const m = await broker('get', { id: a.id }); await broker('remove', { id: a.id }); autoSaved.delete(a.id);
      await broker('audit', { who: 'owner', action: 'automatic save undone', site: m.site, identity: m.id, label: m.label }); return { ok: true };
    }
    case 'trustedExtensions': return { extensions: ext ? ext.list().filter(e => e.hasJs && !(e.author === 'MiniNet' && e.id === 'reading-ruler')).map(e => ({ id: e.id, name: e.name, author: e.author, matches: e.matches })) : [] };
    default: throw new Error('Unknown vault operation ' + op);
  }
}
// The owner's sign-ins are saved BY THEMSELVES (policy autoSave, on by default): when the owner signs in or signs up by
// typing a password, MiniNet waits until the site accepted it (the password box is gone), then saves or updates it —
// a mistyped password is never saved over a good one. With autoSave off, the owner is asked first (an offer card).
const lastUser = new Map();   // wcId|site -> { u, t }: the username typed on a username-first page
const autoSaved = new Map();  // identity id -> time saved by itself (the owner may undo it from the card)
const pendingCaps = new Map();   // wcId|site|username -> the newest typed sign-in waiting for the site's answer
const prettySite = s => String(s || '').replace(/\.(com|ng|org|net|io|co|app|dev|ai|tv|me)(\.[a-z]{2})?$/i, '').replace(/^./, c => c.toUpperCase());
const PW_VISIBLE = `(() => [...document.querySelectorAll('input[type=password]')].some(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; }))()`;
function saveWhenAccepted(wc, cap) {
  const key = wc.id + '|' + cap.site + '|' + cap.username;
  const old = pendingCaps.get(key); if (old) old.password = null;   // a newer attempt replaces the earlier (wrong) one
  pendingCaps.set(key, cap);
  const t0 = Date.now(), startUrl = wc.getURL();
  const done = () => { if (pendingCaps.get(key) === cap) pendingCaps.delete(key); cap.password = null; };
  const tick = async () => {
    if (pendingCaps.get(key) !== cap || !cap.password) return;   // replaced by a newer attempt
    if (wc.isDestroyed()) return done();
    let pw = true; try { pw = await wc.executeJavaScriptInIsolatedWorld(999, [{ code: PW_VISIBLE }]); } catch {}
    const here = wc.getURL();
    // accepted = the site no longer shows a password box (it moved on to the account, a code step or a welcome page)
    if (!wc.isLoading() && !pw && siteOf((originInfo(here) || {}).host) === cap.site) {
      try {
        const same = (await broker('list', { site: cap.site })).find(i => i.username === cap.username);
        if (same && same.hasPassword && await broker('same', { id: same.id, password: cap.password }).catch(() => false)) return done();
        const m = same ? await broker('update', { id: same.id, password: cap.password })
          : await broker('add', { origins: [cap.origin], site: cap.site, username: cap.username, password: cap.password, label: prettySite(cap.site) + (cap.username ? ' · ' + cap.username : ''), createdBy: cap.isNew ? 'owner (saved by itself when signing up)' : 'owner (saved by itself when signing in)', aiUse: 'auto' });
        if (!same) autoSaved.set(m.id, Date.now());
        await broker('audit', { who: 'owner', action: same ? 'password updated by itself' : 'password saved by itself', site: m.site, identity: m.id, label: m.label });
        log('vault: ' + (same ? 'updated' : 'saved') + ' the sign-in for ' + m.site + ' by itself');
        notifyShell('vault-saved', { id: m.id, site: m.site, username: m.username, label: m.label, update: !!same });
      } catch (e) { log('ERROR vault auto-save ' + e.message); }
      return done();
    }
    // the site loaded a page that again asks for the password (e.g. "Wrong password"): this attempt was refused
    if (!wc.isLoading() && pw && here !== startUrl) return done();
    if (Date.now() - t0 > 60e3) return done();   // never accepted: nothing is saved
    setTimeout(tick, 1200);
  };
  setTimeout(tick, 1500);
}
function onCapture(e, d) {
  if (!state.open || !d) return;
  let url = ''; try { url = e.senderFrame.url; } catch {}
  const o = originInfo(url); if (!o || !(o.protocol === 'https:' || (o.protocol === 'http:' && isLoopback(o.host)))) return;
  let top = ''; try { top = e.sender.getURL(); } catch {}
  if (!top || siteOf((originInfo(top) || {}).host) !== o.site) return;   // only first-party sign-in forms
  if (d.userOnly) { if (d.username) lastUser.set(e.sender.id + '|' + o.site, { u: String(d.username).slice(0, 200), t: Date.now() }); return; }
  if (!d.password) return;
  if (!d.username) { const lu = lastUser.get(e.sender.id + '|' + o.site); if (lu && Date.now() - lu.t < 15 * 60e3) d.username = lu.u; }
  for (const x of offers.values()) if (x.site === o.site && x.username === d.username && x.password === d.password) return;   // same submit seen twice
  const wc = e.sender;
  Promise.all([broker('neverList'), policy().catch(() => ({}))]).then(async ([never, pol]) => {
    if (never.includes(o.site)) return;
    if (pol.autoSave !== false) return saveWhenAccepted(wc, { origin: o.origin, site: o.site, username: String(d.username || '').slice(0, 200), password: String(d.password).slice(0, 500), isNew: !!d.isNew });
    const list = await broker('list', { site: o.site });
    const same = list.find(i => i.username === String(d.username || ''));
    if (same && same.hasPassword && await broker('same', { id: same.id, password: String(d.password) }).catch(() => false)) return;
    const id = crypto.randomBytes(6).toString('hex');
    offers.set(id, { wcId: e.sender.id, origin: o.origin, site: o.site, username: String(d.username || '').slice(0, 200), password: String(d.password).slice(0, 500), isNew: !!d.isNew, t: Date.now() });
    setTimeout(() => { const x = offers.get(id); if (x) { x.password = null; offers.delete(id); } }, 3 * 60e3);
    notifyShell('vault-offer', { id, site: o.site, username: String(d.username || '').slice(0, 200), update: !!same });
  }).catch(() => {});
}

function init(opts) {
  DIR = path.join(opts.userData, 'identity');
  shellWc = opts.shellWc || shellWc; log = opts.log || log; ext = opts.ext || null; notifyShell = opts.notifyShell || notifyShell;
  ipcMain.handle('vault', async (e, op, a) => { if (!fromShell(e)) throw new Error('Not allowed'); return ownerOp(op, a || {}); });
  ipcMain.on('mn-capture', onCapture);
  ready = openVault().then(async s => {
    // always on: the first time, the vault turns itself on (key protected by this Windows user's DPAPI)
    if (!s.setUp && !s.error && process.env.MININET_VAULT_NO_AUTO !== '1' && protectionInfo().usable) {
      try { s = await setupVault(); await broker('audit', { who: 'MiniNet', action: 'vault turned on by itself', result: protectionInfo().backend }); log('identity vault turned on by itself'); }
      catch (e) { log('ERROR vault auto-on ' + e.message); }
    }
    if (s.open) { log('identity vault open'); refreshSites(); }
    return s;
  });
  app.on('will-quit', () => { try { if (child) child.kill(); } catch {} });
  return ready;
}
async function emailCodesPrivate() { if (!state.open) return false; try { return (await policy()).emailCodes === 'fill'; } catch { return false; } }
module.exports = { _autoSaved: autoSaved, init, emailCodesPrivate, protectsUrl, extTrusted, watching: () => locks.size > 0 || tainted.size > 0, installTools, guard, scrub, scrubText, siteOf, allowedFor, ownerOp, broker, whenReady: () => ready, state: () => state, isLocked: () => locks.size > 0, fillCode, _test: { locks, tainted, prints, offers, remember, restart: async () => { await broker('close'); state = { setUp: true, open: false }; return openVault(); }, keyFileJson: () => readKeyFile() } };
