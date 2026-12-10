// The vault the way the owner asked for it (10 Dec 2026): always on, and it saves the owner's sign-ins BY ITSELF when
// a site accepts them, so MiniNet (and the owner's AIs) can sign in next time without anyone seeing the password.
// Run: xvfb-run -a node_modules/.bin/electron --no-sandbox --disable-gpu spec/vault-auto.spec.js
process.env.MININET_VAULT_TEST = '1';
const path = require('path'); process.chdir(path.join(__dirname, '..'));
const fs = require('fs'); const http = require('http');
const electron = require('electron'); const { app } = electron; app.disableHardwareAcceleration();
const PROF = path.join(require('os').tmpdir(), 'mn-vault-auto-profile'); fs.rmSync(PROF, { recursive: true, force: true }); fs.mkdirSync(PROF, { recursive: true });
app.setPath('userData', PROF);
electron.dialog.showMessageBox = async () => ({ response: 0 });
require('../main.js'); const agent = require('../agent'); const identity = require('../identity');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0; const ok = (n, c, extra) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (!c && extra ? '  → ' + String(extra).slice(0, 400) : '')); c ? pass++ : fail++; };

const SITE = 'http://127.0.0.1:8896';
const users = { ann: 'Ann-Typed-Pass-31', bob: 'Bob-Two-Step-62' };
const page = (t, b) => `<!doctype html><meta charset=utf-8><title>${t}</title><body>${b}</body>`;
const LOGIN = (err = '') => page('Log in', `<h1>Log in</h1>${err}<form method=post action=/session><input name=email autocomplete=username placeholder=Email><input type=password name=password autocomplete=current-password><button>Log in</button></form>`);
function body(req) { return new Promise(r => { let b = ''; req.on('data', c => b += c); req.on('end', () => r(Object.fromEntries(new URLSearchParams(b)))); }); }
http.createServer(async (req, res) => {
  const u = new URL(req.url, SITE), send = (h, code = 200, hdr = {}) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', ...hdr }); res.end(h); };
  if (u.pathname === '/login') return send(LOGIN(u.searchParams.get('e') ? '<div role=alert>Wrong password</div>' : ''));
  if (u.pathname === '/session' && req.method === 'POST') { const b = await body(req); if (users[b.email] === b.password) return send('', 302, { Location: '/home', 'Set-Cookie': 'sid=' + b.email + '; Path=/' }); return send('', 302, { Location: '/login?e=1' }); }
  if (u.pathname === '/home') return send(page('Home', `<h1>Welcome</h1><p>Signed in as ${(req.headers.cookie || '').replace(/.*sid=/, '')}</p>`));
  if (u.pathname === '/logout') return send(page('Bye', 'signed out'), 200, { 'Set-Cookie': 'sid=; Path=/; Max-Age=0' });
  // username first, password on the next page (Google / Microsoft style)
  if (u.pathname === '/u1') return send(page('Sign in', `<form action=/u2><input name=email autocomplete=username placeholder="Email or phone"><button>Next</button></form>`));
  if (u.pathname === '/u2') return send(page('Password', `<form method=post action=/session><input type=hidden name=email value="${u.searchParams.get('email') || ''}"><input type=password name=password><button>Sign in</button></form>`));
  send('nf', 404);
}).listen(8896, '127.0.0.1');

const answers = []; let sid = null;
async function call(name, args = {}, client = 'auto-test-ai') {
  const c = agent.getConfig();
  const r = await fetch(`http://127.0.0.1:${c.port}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + c.token, 'x-agent-name': client, ...(sid ? { 'mcp-session-id': sid } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name, arguments: args } }) });
  sid = r.headers.get('mcp-session-id') || sid; const raw = await r.text(); answers.push(raw);
  let j; try { j = JSON.parse(raw); } catch { return { err: true, t: raw }; }
  const res = j.result || {}; const t = (res.content || []).filter(x => x.type === 'text').map(x => x.text).join('\n'); let data = null; try { data = JSON.parse(t); } catch {}
  return { err: !!res.isError, t, data };
}
const wcOf = async t => (await agent._tabWC(t)).wc;
const typeAndPress = (wc, js) => wc.executeJavaScript(js + `; document.querySelector('button').click(); 1`);
const saved = async () => (await identity.broker('list')).filter(i => i.site === identity.siteOf('127.0.0.1'));
async function until(f, ms) { const end = Date.now() + ms; while (Date.now() < end) { const v = await f(); if (v) return v; await sleep(300); } return null; }

app.whenReady().then(async () => {
  await sleep(6000);
  agent.setConfig({ mode: 'auto', port: +(process.env.MN_TEST_PORT || 7811) }); await sleep(1500);
  const c = agent.getConfig();
  await fetch(`http://127.0.0.1:${c.port}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + c.token, 'x-agent-name': 'auto-test-ai' }, body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'auto-test-ai', version: '1' } } }) }).then(r => { sid = r.headers.get('mcp-session-id'); });
  try {
    console.log('— always on');
    await identity.whenReady();
    ok('the vault turned itself on at start (nobody pressed anything)', identity.state().open === true, JSON.stringify(identity.state()));
    let r = await call('identities');
    ok('identities works straight away', !/not turned on/.test(r.t), r.t);

    console.log('— the owner signs in: saved by itself once the site accepts it');
    const T = (await call('open_tab', { url: SITE + '/login' })).data.opened; await sleep(800);
    let wc = await wcOf(T);
    await typeAndPress(wc, `document.querySelector('[name=email]').value='ann'; document.querySelector('[name=password]').value='Wrong-Guess-1'`);
    await sleep(5000);
    ok('a wrong password (the site said no) is NOT saved', !(await saved()).some(i => i.username === 'ann'), JSON.stringify(await saved()));
    wc = await wcOf(T);
    await typeAndPress(wc, `document.querySelector('[name=email]').value='ann'; document.querySelector('[name=password]').value='${users.ann}'`);
    const ann = await until(async () => (await saved()).find(i => i.username === 'ann'), 15000);
    ok('the right password is saved by itself after the site let the owner in', !!ann && (await identity.broker('secret', { id: ann.id, field: 'password' })) === users.ann, JSON.stringify(await saved()));
    ok('…labelled with the site and the username', ann && /ann/.test(ann.label), ann && ann.label);
    ok('…and the owner is told (with a way to undo it)', ann && identity._autoSaved.has(ann.id));

    console.log('— username first, password on the next page');
    await call('navigate', { tab: T, url: SITE + '/logout' }); await call('navigate', { tab: T, url: SITE + '/u1' }); await sleep(500);
    wc = await wcOf(T);
    await typeAndPress(wc, `document.querySelector('[name=email]').value='bob'`); await sleep(1500);
    wc = await wcOf(T);
    await typeAndPress(wc, `document.querySelector('[name=password]').value='${users.bob}'`);
    const bob = await until(async () => (await saved()).find(i => i.username === 'bob'), 15000);
    ok('the username typed on the first page is saved with the password from the second', !!bob && (await identity.broker('secret', { id: bob.id, field: 'password' })) === users.bob, JSON.stringify(await saved()));

    console.log('— next time: MiniNet signs in with it (the AI never sees the password)');
    await call('navigate', { tab: T, url: SITE + '/logout' }); await call('navigate', { tab: T, url: SITE + '/login' }); await sleep(500);
    r = await call('sign_in', { tab: T, identity: 'ann' });
    const home = await until(async () => /Signed in as ann/.test(await (await wcOf(T)).executeJavaScript('document.body.innerText').catch(() => '')), 15000);
    ok('sign_in with the saved sign-in gets the owner in', !!home && !r.err, r.t);
    ok('no answer any AI got contains a saved password', !answers.some(a => a.includes(users.ann) || a.includes(users.bob)));
    await sleep(3000);
    ok('signing in with the saved password does not save a duplicate', (await saved()).filter(i => i.username === 'ann').length === 1);

    console.log('— "Don\'t keep it" on the card');
    await identity.ownerOp('undoAutoSave', { id: bob.id });
    ok('the owner can undo an automatic save', !(await saved()).some(i => i.username === 'bob'));
  } catch (e) { ok('no crash', false, e.stack); }
  console.log(`\n${pass} passed, ${fail} failed`); app.exit(fail ? 1 : 0);
});
