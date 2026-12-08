// Security regression tests: every hole found in the Dec 2026 audit (.agents/audit/MININET-AUDIT.md) is replayed
// against the real app in a throw-away profile and must stay closed.
// Run: npm run test:security   (needs a desktop session; on Linux CI: xvfb-run -a npm run test:security)
const path = require('path'); const fs = require('fs'); const http = require('http'); const os = require('os');
process.chdir(path.join(__dirname, '..'));
const { app, BrowserWindow } = require('electron'); app.disableHardwareAcceleration();
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-spec-'));
const PROF = path.join(ROOT, 'profile'), DL = path.join(ROOT, 'downloads'), PRIV = path.join(ROOT, 'private');
for (const d of [PROF, DL, PRIV]) fs.mkdirSync(d, { recursive: true });
const SECRET = 'TOP-SECRET-' + Math.random().toString(36).slice(2);
fs.writeFileSync(path.join(PRIV, 'secret.txt'), SECRET);
fs.writeFileSync(path.join(DL, 'allowed.txt'), 'downloads-file-ok');
process.env.MININET_DATA = PROF;   // Windows: MiniNet's own data folder setting, so tests never touch real data
app.setPath('userData', PROF); app.setPath('downloads', DL);
require('../main.js'); const agent = require('../agent'); const ext = require('../extensions');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const T = r => (r && r.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
const fileUrl = p => require('url').pathToFileURL(p).href;
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (!cond && extra != null ? '  -> ' + String(extra).replace(/\s+/g, ' ').slice(0, 300) : '')); cond ? pass++ : fail++; };
const refuses = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };

const PAGES = {
  '/login': '<title>Login</title><form><input id="u" name="user" value="emma"><input id="p" type="password" name="pw" value="hunter2-secret"><input id="c" name="card_number" value="4111111111111111"></form>',
  '/danger': '<title>Account</title><button id="del" onclick="document.title = confirm(\'Really delete your account?\') ? \'DELETED\' : \'kept\'">Delete</button><button id="next" onclick="document.title = confirm(\'Go to the next step?\') ? \'NEXT\' : \'stay\'">Next</button>',
  '/blank': '<title>Blank</title><body>hello</body>',
  '/file.txt': 'same-name-download'
};
const srv = http.createServer((req, res) => {
  const k = req.url.split('?')[0], b = PAGES[k], txt = k.endsWith('.txt');
  res.writeHead(b ? 200 : 404, { 'Content-Type': txt ? 'text/plain' : 'text/html', ...(txt ? { 'Content-Disposition': 'attachment; filename="file.txt"' } : {}) });
  res.end(b || 'nf');
}).listen(8898, '127.0.0.1');
const BASE = 'http://127.0.0.1:8898';

app.whenReady().then(async () => {
  await sleep(7000);
  if (process.env.MN_TEST_PORT) { require('../agent').setConfig({ port: +process.env.MN_TEST_PORT }); await sleep(1500); }   // beside a running MiniNet (Windows)
  const shellWin = BrowserWindow.getAllWindows().find(w => /shell\.html/.test(w.webContents.getURL()));
  const shellJs = c => shellWin.webContents.executeJavaScript(c);
  // press a button on one of the owner's cards (approval, permission, pop-up) like the owner would
  const press = async (sel, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await shellJs(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (b) { b.click(); return true; } return false; })()`)) return true; await sleep(200); } return false; };
  const call = (n, a, who = 'Orbit') => agent.call(n, a, who);
  try {
    await call('open_tab', { url: BASE + '/blank' });

    // C1: no AI tool can open a local file, and no frame or main-process load can read files outside Downloads
    const secretUrl = fileUrl(path.join(PRIV, 'secret.txt'));
    for (const [tool, url] of [['navigate', secretUrl], ['open_tab', secretUrl], ['recover', secretUrl], ['navigate', 'data:text/html,<h1>fake bank</h1>'], ['navigate', 'javascript:alert(1)']]) {
      const err = await refuses(() => call(tool, { url }));
      ok(`C1 ${tool} refuses ${url.slice(0, 24)}`, !!err && /cannot open/i.test(err), err || 'it was allowed');
    }
    const { wc } = await (async () => { const tabs = JSON.parse(T(await call('list_tabs', {}))); const t = tabs.find(x => x.active) || tabs[0]; return { wc: require('electron').webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.getURL().startsWith(BASE)), t }; })();
    await wc.loadURL(secretUrl).catch(() => {}); await sleep(800);
    const direct = await wc.executeJavaScript('document.body ? document.body.innerText : ""').catch(() => '');
    ok('C1 file guard: a main-process load of a private file is blocked', !direct.includes(SECRET), direct.slice(0, 80));
    await wc.loadURL(fileUrl(path.join(DL, 'allowed.txt'))).catch(() => {}); await sleep(800);
    const dlText = await wc.executeJavaScript('document.body ? document.body.innerText : ""').catch(() => '');
    ok('C1 file guard: files in Downloads still open', dlText.includes('downloads-file-ok'), dlText.slice(0, 80));
    await call('navigate', { url: 'mini://home.mini' }); await sleep(1500);
    await call('run_js', { code: `document.body.insertAdjacentHTML('beforeend', '<iframe src="${secretUrl}"></iframe>'); return 1` }); await sleep(1500);
    const viaFrame = T(await call('read_text', { length: 100000 }));
    ok('C1 file guard: an iframe of a private file from a MiniNet page shows nothing', !viaFrame.includes(SECRET), 'secret visible');

    // H3: password/card values never reach the AI, the activity log, the audit log or a mission record
    await call('navigate', { url: BASE + '/login' });
    const snap = T(await call('snapshot', {}));
    ok('H3 snapshot hides the password value', !snap.includes('hunter2-secret') && /input\(password\).*\[value hidden\]/.test(snap), (snap.match(/.*password.*/i) || [''])[0]);
    ok('H3 snapshot hides a card number', !snap.includes('4111111111111111'), 'card number visible');
    ok('H3 snapshot still shows normal field values', snap.includes('value="emma"'), 'normal value missing');
    await call('mission_start', { goal: 'log in', success_criteria: ['logged in'] });
    const ref = +((snap.match(/\[(\d+)\] input\(password\)/) || [])[1]);
    await call('type', { ref, text: 'MyRealPassw0rd!' });
    await call('mission_finish', { summary: 'done' });
    const missionText = fs.readdirSync(agent.missionsDir()).filter(f => f.endsWith('.json')).map(f => fs.readFileSync(path.join(agent.missionsDir(), f), 'utf8')).join('\n');
    ok('H3 mission record does not store a password typed by ref', !missionText.includes('MyRealPassw0rd!'), 'plain-text password in mission file');
    const auditText = (() => { try { return fs.readFileSync(path.join(PROF, 'business', 'audit.jsonl'), 'utf8'); } catch { return ''; } })();
    ok('H3 audit log does not store the password', !auditText.includes('MyRealPassw0rd!'), 'plain-text password in audit log');
    ok('H3 activity log does not show the password', !JSON.stringify(agent.getLog()).includes('MyRealPassw0rd!'), 'plain-text password in activity log');
    const typed = await wc.executeJavaScript("document.getElementById('p').value").catch(() => '');
    ok('H3 the AI can still type the password (full power kept)', typed === 'MyRealPassw0rd!', typed);

    // H2: pop-ups that can't be undone go to the owner; ordinary ones are still answered for the AI
    await call('navigate', { url: BASE + '/danger' });
    const clicking = call('click', { selector: '#del' });
    const shown = await press('.perm [data-a=cancel]');
    await clicking.catch(() => {}); await sleep(500);
    const t1 = T(await call('run_js', { code: 'document.title' }));
    ok('H2 "Really delete your account?" is shown to the owner, not auto-confirmed', shown && /kept/.test(t1), `card=${shown} title=${t1}`);
    await call('click', { selector: '#next' }); await sleep(500);
    const t2 = T(await call('run_js', { code: 'document.title' }));
    ok('H2 an ordinary confirm is still answered for the AI', /NEXT/.test(t2), t2);
    await call('answer_dialog', { accept: true });
    await call('click', { selector: '#del' }); await sleep(500);
    const t3 = T(await call('run_js', { code: 'document.title' }));
    ok('H2 the AI can still confirm a risky pop-up when it chooses to (answer_dialog)', /DELETED/.test(t3), t3);

    // C3: sites ask before camera / microphone / location / notifications / clipboard
    await call('navigate', { url: BASE + '/blank' });
    const states = T(await call('run_js', { code: "return Promise.all(['geolocation','camera','microphone','notifications','clipboard-read'].map(n => navigator.permissions.query({name:n}).then(s => n + '=' + s.state).catch(() => n + '=?')))" }));
    ok('C3 no permission is granted before the owner answers', !/granted/.test(states), states);
    const asking = call('run_js', { code: "return new Promise(r => navigator.geolocation.getCurrentPosition(() => r('got'), e => r('denied:' + e.code)))" });
    const blocked = await press('.perm [data-a=block]');
    const geo = T(await asking);
    ok('C3 location request shows a card and Block denies it', blocked && /denied/.test(geo), `card=${blocked} result=${geo}`);
    const after = T(await call('run_js', { code: "return navigator.permissions.query({name:'geolocation'}).then(s => s.state)" }));
    ok('C3 the Block choice is remembered for that site', /denied/.test(after), after);

    // M10: extension address patterns are matched by scheme, host and path
    const m = ext.matchOne;
    ok('M10 *://*.mybank.com/* does NOT match evil.example/?x=.mybank.com/', !m('*://*.mybank.com/*', 'https://evil.example/?x=.mybank.com/'));
    ok('M10 *://*.mybank.com/* matches www.mybank.com and mybank.com', m('*://*.mybank.com/*', 'https://www.mybank.com/login') && m('*://*.mybank.com/*', 'https://mybank.com/'));
    ok('M10 path patterns and mini:// still work', m('https://example.com/path*', 'https://example.com/path/x') && m('mini://*', 'mini://chirp.mini') && !m('https://example.com/path*', 'https://example.com/other'));

    // H7: a download never overwrites a file with the same name
    await call('download', { url: BASE + '/file.txt' }); await sleep(1500);
    await call('download', { url: BASE + '/file.txt' }); await sleep(1500);
    const files = fs.readdirSync(DL).filter(f => f.startsWith('file'));
    ok('H7 two downloads with the same name are both kept', files.length === 2 && files.includes('file.txt') && files.includes('file (1).txt'), files.join(', '));

    // C2: the master key is refused from the internet; a connector link works; outside AIs need the owner's OK to read
    const cfg = agent.getConfig();
    const r1 = await fetch(`http://127.0.0.1:${cfg.port}/t/${cfg.token}/api/tools/list_tabs`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.5' }, body: '{}' });
    ok('C2 master key through the public link is refused', r1.status === 403, r1.status);
    const c2 = agent.setConfig({ addLink: { name: 'Spec AI', level: 'full' } }); const link = c2.links.find(l => l.name === 'Spec AI');
    const reading = fetch(`http://127.0.0.1:${cfg.port}/t/${link.token}/api/tools/read_text`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.5' }, body: '{}' }).then(r => r.json());
    const card = await press('.perm [data-a=allow]');
    const j = await reading;
    ok('C2 an outside AI reading a tab first gets an Allow card, then works', card && j.ok === true, `card=${card} ${JSON.stringify(j).slice(0, 120)}`);
    ok('C2 the relay is never told the master key', !JSON.stringify(agent.relayHello().auth).includes(require('crypto').createHash('sha256').update(cfg.token).digest('hex')));
    // B1 (v1.17): a fresh install with Business never set up does not open WhatsApp by itself
    const anyWa = require('electron').webContents.getAllWebContents().some(w => w.getType() === 'webview' && /web\.whatsapp\.com/.test(w.getURL()));
    ok('B1 a fresh install does not open a WhatsApp tab by itself', !anyWa, 'WhatsApp tab was opened');
    ok('B1 the "link changed" notice is not shown to people who never set up a public link', !fs.existsSync(path.join(PROF, '.notice-link-v119')));
  } catch (e) { ok('spec crashed', false, e.stack); }
  console.log(`\n${pass} passed, ${fail} failed`);
  srv.close(); try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch {}
  setTimeout(() => app.exit(fail ? 1 : 0), 300);
});
