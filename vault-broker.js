// MiniNet Autonomous Identity System (MAIS) — the credential BROKER.
// Runs in its own Electron utility process (no window, no web pages, no AI tools). It is the only place where the
// vault master key lives and where saved passwords / authenticator seeds are decrypted.
//
//  - The vault file is AES-256-GCM encrypted with a random 256-bit master key. The master key itself is wrapped by
//    the main process with Windows DPAPI (Electron safeStorage), which ties it to this Windows user account.
//  - Every secret (password, authenticator seed) is encrypted again on its own, with the identity id + field as
//    associated data, so the index can be held in memory while secrets stay encrypted until the moment of use.
//  - Authenticator seeds never leave this process: only the current 6-digit code does.
//  - The audit log is a hash chain (HMAC with a key derived from the master key), so edits or deletions show.
//
// Protocol (process.parentPort): { id, op, args } -> { id, ok, result | error }
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

let DIR = null, KEY = null, AUDIT_KEY = null, V = null;   // V = decrypted index (secrets inside still encrypted)
const FILE = () => path.join(DIR, 'vault.mnv');
const AUDIT = () => path.join(DIR, 'audit.log');

/* ---------------- crypto helpers ---------------- */
function seal(key, plain, aad) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  if (aad) c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(Buffer.isBuffer(plain) ? plain : Buffer.from(String(plain), 'utf8')), c.final()]);
  return { iv: iv.toString('base64'), ct: ct.toString('base64'), tag: c.getAuthTag().toString('base64') };
}
function open(key, box, aad) {
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
  if (aad) d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(box.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(box.ct, 'base64')), d.final()]);   // throws if anything was changed
}
const hkdf = (info) => Buffer.from(crypto.hkdfSync('sha256', KEY, Buffer.alloc(0), Buffer.from(info), 32));
const sealSecret = (id, field, value) => seal(KEY, value, 'mais/' + id + '/' + field);
const openSecret = (id, field, box) => open(KEY, box, 'mais/' + id + '/' + field);

/* ---------------- passwords and one-time codes ---------------- */
function generatePassword(rules = {}) {
  const len = Math.max(12, Math.min(64, +rules.length || 20));
  const lower = 'abcdefghijkmnpqrstuvwxyz', upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ', digits = '23456789';
  const symbols = rules.symbols === false ? '' : (typeof rules.symbols === 'string' && rules.symbols ? rules.symbols : '!#$%&*+-=?@_');
  const sets = [lower, upper, digits, symbols].filter(Boolean), all = sets.join('');
  const pick = s => s[crypto.randomInt(s.length)];
  const out = sets.map(pick);                       // at least one of every kind the site allows
  while (out.length < len) out.push(pick(all));
  for (let i = out.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [out[i], out[j]] = [out[j], out[i]]; }
  return out.join('');
}
function base32(s) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = '', out = [];
  for (const ch of String(s).toUpperCase().replace(/[\s=-]/g, '')) { const v = A.indexOf(ch); if (v < 0) throw new Error('The authenticator key is not valid (base32 letters A–Z and 2–7).'); bits += v.toString(2).padStart(5, '0'); }
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
function parseTotp(input) {   // a bare base32 key, or an otpauth://totp/... address from a QR code
  const s = String(input || '').trim(); if (!s) return null;
  if (/^otpauth:\/\//i.test(s)) {
    const u = new URL(s); if (u.hostname.toLowerCase() !== 'totp') throw new Error('Only time-based (TOTP) authenticator codes are supported.');
    const q = u.searchParams; base32(q.get('secret') || '');
    return { secret: (q.get('secret') || '').toUpperCase(), digits: +(q.get('digits') || 6), period: +(q.get('period') || 30), algorithm: (q.get('algorithm') || 'SHA1').toUpperCase() };
  }
  base32(s); return { secret: s.toUpperCase().replace(/[\s=-]/g, ''), digits: 6, period: 30, algorithm: 'SHA1' };
}
function totp(cfg, t = Date.now()) {
  const counter = Math.floor(t / 1000 / (cfg.period || 30)), msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac((cfg.algorithm || 'SHA1').replace('SHA', 'sha'), base32(cfg.secret)).update(msg).digest();
  const o = h[h.length - 1] & 15, n = (h.readUInt32BE(o) & 0x7fffffff) % 10 ** (cfg.digits || 6);
  return String(n).padStart(cfg.digits || 6, '0');
}

/* ---------------- the vault file ---------------- */
function blank(installId) {
  return { v: 1, installId, created: Date.now(), identities: [],
    policy: { aiSignIn: 'auto', aiCreateAccounts: 'ask', emailCodes: 'fill', authenticatorCodes: 'auto', askAlwaysSites: ['bank', 'pay', 'wallet', 'crypto', 'exchange', 'broker', 'invest', 'gov', 'tax', 'paystack', 'flutterwave', 'opay', 'kuda', 'moniepoint'], agents: '*', trustedExtensions: [] },
    pin: null, never: [] };
}
function save() {
  const body = seal(KEY, JSON.stringify(V), 'mais/vault/' + V.installId);
  const out = JSON.stringify({ kind: 'mininet-identity-vault', v: 1, installId: V.installId, body });
  const tmp = FILE() + '.tmp';
  fs.writeFileSync(tmp, out, { mode: 0o600 });
  try { if (fs.existsSync(FILE())) fs.copyFileSync(FILE(), FILE() + '.prev'); } catch {}
  fs.renameSync(tmp, FILE());
}
function load(installId) {
  const f = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
  if (f.kind !== 'mininet-identity-vault') throw new Error('Not a MiniNet vault file');
  if (installId && f.installId !== installId) throw new Error('This vault belongs to another MiniNet installation');
  V = JSON.parse(open(KEY, f.body, 'mais/vault/' + f.installId).toString('utf8'));
  return V;
}

/* ---------------- audit log (hash chain) ---------------- */
function lastHash() { try { const l = fs.readFileSync(AUDIT(), 'utf8').trim().split('\n').pop(); return l ? JSON.parse(l).h : 'start'; } catch { return 'start'; } }
function audit(e) {
  const rec = { t: Date.now(), who: String(e.who || '').slice(0, 80), action: String(e.action || '').slice(0, 40), site: String(e.site || '').slice(0, 120), identity: e.identity || null, label: String(e.label || '').slice(0, 120), result: String(e.result || '').slice(0, 300) };
  rec.h = crypto.createHmac('sha256', AUDIT_KEY).update(lastHash() + JSON.stringify(rec)).digest('hex');
  fs.appendFileSync(AUDIT(), JSON.stringify(rec) + '\n', { mode: 0o600 });
}
function auditRead(n = 200) {
  let lines = []; try { lines = fs.readFileSync(AUDIT(), 'utf8').trim().split('\n').filter(Boolean); } catch {}
  let prev = 'start', intact = true, brokenAt = null;
  const recs = lines.map((l, i) => { let r; try { r = JSON.parse(l); } catch { intact = false; brokenAt = brokenAt ?? i; return null; }
    const { h, ...rest } = r; const want = crypto.createHmac('sha256', AUDIT_KEY).update(prev + JSON.stringify(rest)).digest('hex');
    if (want !== h && intact) { intact = false; brokenAt = i; } prev = h; return rest; }).filter(Boolean);
  return { intact, brokenAt, total: recs.length, entries: recs.slice(-n).reverse() };
}

/* ---------------- identities ---------------- */
const meta = i => ({ id: i.id, label: i.label, site: i.site, origins: i.origins, username: i.username, status: i.status, aiUse: i.aiUse, agents: i.agents,
  hasPassword: !!i.pw, hasTotp: !!i.totp, createdBy: i.createdBy, created: i.created, updated: i.updated, lastUsed: i.lastUsed || null, uses: i.uses || 0 });
const find = id => { const i = V.identities.find(x => x.id === id); if (!i) throw new Error('No saved identity ' + id); return i; };
function scryptHash(pin, salt) { return crypto.scryptSync(String(pin), Buffer.from(salt, 'base64'), 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('base64'); }

const OPS = {
  status: () => ({ open: !!V, count: V ? V.identities.length : 0, installId: V && V.installId, hasPin: !!(V && V.pin), policy: V && V.policy }),
  create: ({ key, dir, installId }) => {
    DIR = dir; KEY = Buffer.from(key); AUDIT_KEY = hkdf('mais/audit');
    if (fs.existsSync(FILE())) throw new Error('A vault already exists here');
    fs.mkdirSync(DIR, { recursive: true }); V = blank(installId); save();
    audit({ who: 'owner', action: 'vault-created', result: 'ok' }); return OPS.status();
  },
  open: ({ key, dir, installId }) => {
    DIR = dir; KEY = Buffer.from(key); AUDIT_KEY = hkdf('mais/audit');
    load(installId); return OPS.status();
  },
  list: ({ site } = {}) => V.identities.filter(i => !site || i.site === site).map(meta),
  get: ({ id }) => meta(find(id)),
  add: ({ origins, site, username, password, totp: t, label, aiUse, agents, createdBy, status }) => {
    if (!origins || !origins.length) throw new Error('An identity needs the website address');
    const id = crypto.randomBytes(8).toString('hex');
    const i = { id, origins, site, username: String(username || ''), label: String(label || username || site), status: status || 'active', aiUse: aiUse || 'auto', agents: agents || '*', createdBy: createdBy || 'owner', created: Date.now(), updated: Date.now() };
    if (password) i.pw = sealSecret(id, 'password', password);
    if (t) { const c = parseTotp(t); if (c) i.totp = sealSecret(id, 'totp', JSON.stringify(c)); }
    V.identities.push(i); save(); return meta(i);
  },
  generate: ({ origins, site, username, rules, label, createdBy, aiUse }) => {
    const pw = generatePassword(rules || {});
    return OPS.add({ origins, site, username, password: pw, label, createdBy, aiUse: aiUse || 'auto', status: 'pending' });   // pending until the site accepts it
  },
  regenerate: ({ id, rules }) => { const i = find(id); i.pw = sealSecret(id, 'password', generatePassword(rules || {})); i.updated = Date.now(); save(); return meta(i); },
  update: ({ id, ...f }) => {
    const i = find(id);
    for (const k of ['label', 'username', 'status', 'aiUse', 'agents', 'origins', 'site']) if (f[k] !== undefined) i[k] = f[k];
    if (f.password) i.pw = sealSecret(id, 'password', f.password);
    if (f.totp === '') delete i.totp; else if (f.totp) { const c = parseTotp(f.totp); i.totp = sealSecret(id, 'totp', JSON.stringify(c)); }
    i.updated = Date.now(); save(); return meta(i);
  },
  remove: ({ id }) => { const i = find(id); V.identities = V.identities.filter(x => x !== i); save(); return { removed: id }; },
  touch: ({ id, ok }) => { const i = find(id); i.lastUsed = Date.now(); i.uses = (i.uses || 0) + 1; if (ok && i.status === 'pending') i.status = 'active'; save(); return meta(i); },
  // The ONLY operation that returns a password. The main process calls it right before typing into a verified page
  // and nothing else calls it; AI tools have no way to reach it. Authenticator seeds are never returned: only the code.
  secret: ({ id, field }) => {
    const i = find(id);
    if (field === 'password') { if (!i.pw) throw new Error('No password saved for this identity'); return openSecret(id, 'password', i.pw).toString('utf8'); }
    if (field === 'totp') { if (!i.totp) throw new Error('No authenticator saved for this identity'); return totp(JSON.parse(openSecret(id, 'totp', i.totp).toString('utf8'))); }
    throw new Error('Unknown field');
  },
  // does this identity already hold exactly this password? (for "save password?" offers; answers yes/no only)
  same: ({ id, password }) => { const i = find(id); if (!i.pw) return false; const a = openSecret(id, 'password', i.pw), b = Buffer.from(String(password || ''), 'utf8'); const r = a.length === b.length && crypto.timingSafeEqual(a, b); a.fill(0); b.fill(0); return r; },
  policyGet: () => V.policy,
  policySet: ({ policy }) => { V.policy = { ...V.policy, ...policy }; save(); return V.policy; },
  neverList: () => V.never || [],
  neverAdd: ({ site }) => { V.never = [...new Set([...(V.never || []), site])]; save(); return V.never; },
  setPin: ({ pin }) => { if (pin == null || pin === '') { V.pin = null; save(); return { hasPin: false }; } if (String(pin).length < 4) throw new Error('The PIN needs at least 4 characters'); const salt = crypto.randomBytes(16).toString('base64'); V.pin = { salt, h: scryptHash(pin, salt) }; save(); return { hasPin: true }; },
  checkPin: ({ pin }) => { if (!V.pin) return { ok: true, noPin: true }; const a = Buffer.from(scryptHash(pin || '', V.pin.salt)), b = Buffer.from(V.pin.h); return { ok: a.length === b.length && crypto.timingSafeEqual(a, b) }; },
  audit: e => { audit(e); return true; },
  auditRead: ({ n } = {}) => auditRead(n),
  // Encrypted backup for recovery (new computer, Windows reinstall, lost DPAPI key): everything, sealed with a
  // passphrase only the owner knows (scrypt, N=2^17). It does not depend on this computer or Windows account.
  exportBackup: ({ passphrase }) => {
    if (!passphrase || String(passphrase).length < 10) throw new Error('The backup passphrase needs at least 10 characters');
    const plain = { policy: V.policy, never: V.never || [], identities: V.identities.map(i => ({ ...meta(i), password: i.pw ? openSecret(i.id, 'password', i.pw).toString('utf8') : null, totp: i.totp ? JSON.parse(openSecret(i.id, 'totp', i.totp).toString('utf8')) : null })) };
    const salt = crypto.randomBytes(16);
    const k = crypto.scryptSync(String(passphrase), salt, 32, { N: 1 << 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
    const body = seal(k, JSON.stringify(plain), 'mais/backup'); k.fill(0);
    return JSON.stringify({ kind: 'mininet-identity-backup', v: 1, created: Date.now(), count: plain.identities.length, kdf: { name: 'scrypt', N: 1 << 17, r: 8, p: 1, salt: salt.toString('base64') }, body });
  },
  importBackup: ({ blob, passphrase, replace }) => {
    const f = JSON.parse(blob); if (f.kind !== 'mininet-identity-backup') throw new Error('Not a MiniNet identity backup');
    const k = crypto.scryptSync(String(passphrase || ''), Buffer.from(f.kdf.salt, 'base64'), 32, { N: f.kdf.N, r: f.kdf.r, p: f.kdf.p, maxmem: 256 * 1024 * 1024 });
    let plain; try { plain = JSON.parse(open(k, f.body, 'mais/backup').toString('utf8')); } catch { throw new Error('Wrong passphrase, or the backup file was changed'); } finally { k.fill(0); }
    if (replace) V.identities = [];
    let added = 0;
    for (const x of plain.identities) {
      if (V.identities.some(i => i.site === x.site && i.username === x.username)) continue;
      const m = OPS.add({ origins: x.origins, site: x.site, username: x.username, password: x.password, label: x.label, aiUse: x.aiUse, agents: x.agents, createdBy: x.createdBy, status: x.status });
      if (x.totp) { const i = find(m.id); i.totp = sealSecret(m.id, 'totp', JSON.stringify(x.totp)); }
      added++;
    }
    if (replace && plain.policy) V.policy = plain.policy;
    save(); return { added, total: V.identities.length };
  },
  // for tests only: what is on disk (to prove no secret is stored in the clear)
  rawFile: () => fs.readFileSync(FILE(), 'utf8'),
  close: () => { if (KEY) KEY.fill(0); if (AUDIT_KEY) AUDIT_KEY.fill(0); KEY = AUDIT_KEY = null; V = null; return true; }
};
const NEEDS_OPEN = op => !['create', 'open', 'status', 'close'].includes(op);

function handle(msg) {
  const { id, op, args } = msg || {};
  try {
    if (!OPS[op]) throw new Error('Unknown vault operation ' + op);
    if (NEEDS_OPEN(op) && !V) throw new Error('The vault is not open');
    return { id, ok: true, result: OPS[op](args || {}) };
  } catch (e) { return { id, ok: false, error: e.message }; }
}
if (process.parentPort) process.parentPort.on('message', e => process.parentPort.postMessage(handle(e.data)));
module.exports = { handle, generatePassword, totp, parseTotp, base32 };   // unit tests load it directly
