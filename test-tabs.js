// Tests for smart tabs: restored tabs sleep, sleeping tabs wake for an AI, AI tabs tidy themselves up, the tab strip
// scrolls and the all-tabs list works. Run: xvfb-run -a node_modules/.bin/electron --no-sandbox --disable-gpu test-tabs.js
const path = require('path'); process.chdir(__dirname);
const fs = require('fs'); const http = require('http');
const { app, BrowserWindow } = require('electron'); app.disableHardwareAcceleration();
const PROF = process.env.MININET_DATA || path.join(require('os').tmpdir(), 'mn-tabs-profile'); fs.rmSync(PROF, { recursive: true, force: true }); fs.mkdirSync(PROF, { recursive: true });
if (process.env.MININET_DATA) fs.writeFileSync(path.join(PROF, 'Local State'), '{}');
app.setPath('userData', PROF);
require('./main.js'); const agent = require('./agent');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0; const ok = (n, c, extra) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (!c && extra ? '  → ' + String(extra).slice(0, 400) : '')); c ? pass++ : fail++; };
const page = n => `<!doctype html><title>Page ${n}</title><h1>Hello from page ${n}</h1>`;
const srv = http.createServer((req, res) => { const m = req.url.match(/\/p(\d+)/); res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(page(m ? m[1] : 0)); }).listen(8898, '127.0.0.1');
const U = n => 'http://127.0.0.1:8898/p' + n;
const shell = () => BrowserWindow.getAllWindows().find(w => /shell\.html/.test(w.webContents.getURL())).webContents;
const sh = code => shell().executeJavaScript(code);

// one MCP session per AI name
const sessions = {};
async function call(who, name, args = {}) {
  const c = agent.getConfig();
  const h = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + c.token };
  if (!sessions[who]) {
    const r = await fetch(`http://127.0.0.1:${c.port}/mcp`, { method: 'POST', headers: h, body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: who, version: '1' } } }) });
    sessions[who] = r.headers.get('mcp-session-id'); await r.text();
  }
  const r = await fetch(`http://127.0.0.1:${c.port}/mcp`, { method: 'POST', headers: { ...h, 'mcp-session-id': sessions[who] }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  const j = await r.json(); const res = j.result || {}; const t = (res.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
  let data = null; try { data = JSON.parse(t); } catch {}
  return { err: !!res.isError || !!j.error, t: t || JSON.stringify(j.error || ''), data };
}
const tabsNow = () => sh(`tabs.map(t => ({ id: t.id, url: t.url, title: t.title, asleep: !!t.asleep, by: t.by || null, mine: !!t.mine, inDom: !!t.wv.isConnected, active: t === active }))`);

app.whenReady().then(async () => {
  await sleep(6000);
  agent.setConfig({ mode: 'auto', ...(process.env.MN_TEST_PORT ? { port: +process.env.MN_TEST_PORT } : {}) });
  try {
    console.log('— restoring a session: only the tab you were on loads');
    await sh(`localStorage.setItem('mb.session', JSON.stringify({ tabs: [${[1, 2, 3, 4].map(n => JSON.stringify(U(n))).join(',')}], info: [1,2,3,4].map(n => ({ title: 'Saved page ' + n })), active: 2 })); localStorage.setItem('mb.settings', JSON.stringify(Object.assign(JSON.parse(localStorage.getItem('mb.settings') || '{}'), { startup: 'restore' }))); true`);
    shell().reload(); await sleep(5000);
    let ts = await tabsNow();
    ok('4 tabs come back', ts.length === 4, JSON.stringify(ts));
    ok('only the active one is loaded', ts.filter(t => !t.asleep).length === 1 && ts.find(t => t.active).url === U(3), JSON.stringify(ts));
    ok('the sleeping ones keep their saved titles (not "New tab")', ts.filter(t => t.asleep).every(t => /Saved page/.test(t.title)), JSON.stringify(ts.map(t => t.title)));
    ok('sleeping tabs have no page running', ts.filter(t => t.asleep).every(t => !t.inDom));

    console.log('— a sleeping tab wakes when an AI uses it');
    const t1 = ts[0].id;
    let r = await call('Claude', 'read_text', { tab: t1 });
    ok('read_text on a sleeping tab wakes it and reads the page', /Hello from page 1/.test(r.t), r.t);
    ts = await tabsNow(); ok('…and it is awake now', !ts.find(t => t.id === t1).asleep);
    r = await call('Claude', 'list_tabs');
    ok('list_tabs tells the AI which tabs are asleep', /asleep/.test(r.t), r.t.slice(0, 300));

    console.log('— clicking a sleeping tab wakes it; idle tabs can be put to sleep');
    await sh(`(() => { const t = tabs[1]; lastHuman = Date.now(); activate(t); return true; })()`); await sleep(1500);
    ts = await tabsNow(); ok('the clicked tab is awake and marked as yours', !ts[1].asleep && ts[1].mine, JSON.stringify(ts[1]));
    const slept = await sh(`tabs.filter(sleepTab).length`);
    ts = await tabsNow(); const aiBusy = await sh(`tabs.filter(t => t.agent).map(t => t.id)`);
    ok('"sleep the others" sleeps every tab except the one on screen and one an AI is working in', slept >= 1 && ts.filter(t => !t.asleep).every(t => t.active || aiBusy.includes(t.id)), JSON.stringify(ts) + ' busy ' + aiBusy);

    console.log('— AI tabs: at most 5 per AI, closed when it finishes');
    const opened = [];
    for (let i = 10; i < 16; i++) { r = await call('Codex', 'open_tab', { url: U(i), background: true }); opened.push(r.data && r.data.opened); }
    await sleep(800);
    ts = await tabsNow();
    const codexTabs = ts.filter(t => t.by === 'Codex');
    ok('an AI that opens 6 tabs keeps only 5', codexTabs.length === 5, JSON.stringify(codexTabs.map(t => t.url)));
    ok('…the oldest one was closed', !ts.some(t => t.id === opened[0]), JSON.stringify(opened));
    ok('AI tabs are marked in the tab strip', (await sh(`document.querySelectorAll('.tab.byai').length`)) === 5);
    // the owner opens one of them: it becomes theirs and is never closed by the tidy-up
    await sh(`(() => { const t = tabs.find(x => x.id === ${opened[3]}); t.mine = true; return true; })()`);
    await call('Codex', 'mission_start', { goal: 'test tidy-up', success_criteria: ['nothing'] });
    r = await call('Codex', 'mission_finish', { summary: 'done' });
    await sleep(3500);
    ts = await tabsNow();
    ok('when the AI finishes, its tabs close by themselves (except one on screen showing its result)', ts.filter(t => t.by === 'Codex' && !t.mine && !t.active).length === 0, JSON.stringify(ts.filter(t => t.by === 'Codex')));
    ok('…but a tab the owner opened stays', ts.some(t => t.id === opened[3]));
    ok('…and other tabs are untouched', ts.filter(t => !t.by).length === 4, JSON.stringify(ts.length));

    console.log('— a tab an AI opened becomes yours when you click into it');
    r = await call('Gemini', 'open_tab', { url: U(40) }); const gt = r.data.opened;
    await call('Gemini', 'click', { tab: gt, text: 'Hello from page 40' }); await sleep(300);
    ok("the AI's own clicks do not make it yours", !(await tabsNow()).find(t => t.id === gt).mine);
    await sleep(2500);
    // (a test window has no real keyboard focus, so the focus the owner's click gives the page is sent directly)
    await sh(`(() => { const t = tabs.find(x => x.id === ${'${gt}'}); t.wv.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); return true; })()`.replace('${gt}', gt)); await sleep(300);
    const gmine = (await tabsNow()).find(t => t.id === gt).mine;
    ok('clicking into the page makes it yours (it will not be tidied away)', gmine, JSON.stringify((await tabsNow()).find(t => t.id === gt)));

    console.log('— a tab an AI asked MiniNet to watch is kept');
    r = await call('Grok', 'open_tab', { url: U(20), background: true }); const wt = r.data.opened;
    r = await call('Grok', 'wake_me', { tab: wt, text: 'never appears', then: 'carry on', minutes: 30 });
    ok('wake_me set', !r.err, r.t);
    await call('Grok', 'mission_start', { goal: 'watch test', success_criteria: ['x'] }); await call('Grok', 'mission_finish', { summary: 'x' }); await sleep(3000);
    ts = await tabsNow(); ok('the watched tab is not closed', ts.some(t => t.id === wt), JSON.stringify(ts.map(t => t.id)));

    console.log('— WhatsApp-style apps use the tab that already has them');
    await sh(`(() => { const t = newTab('about:blank', { background: true }); t.url = 'https://web.whatsapp.com/'; return t.id; })()`);
    const before = (await tabsNow()).length;
    r = await call('Claude', 'open_tab', { url: 'web.whatsapp.com', background: true });
    ok('open_tab on WhatsApp Web reuses the existing tab', r.data && r.data.reused === true && (await tabsNow()).length === before, r.t.slice(0, 200));

    console.log('— the tab strip with many tabs');
    await sh(`(() => { for (let i = 30; i < 70; i++) newTab(${JSON.stringify(U(0))}.replace('p0', 'p' + i), { background: true, asleep: true, title: 'Bulk ' + i }); return true; })()`);
    await sleep(500);
    const strip = await sh(`(() => { const b = document.getElementById('tabs'); return { scroll: b.scrollWidth > b.clientWidth, n: tabs.length, btn: getComputedStyle(document.getElementById('tabListBtn')).display, count: document.getElementById('tabCount').textContent, minW: Math.min(...[...b.children].map(e => e.getBoundingClientRect().width)) }; })()`);
    ok('with 50+ tabs the strip scrolls instead of hiding tabs', strip.scroll && strip.minW >= 100, JSON.stringify(strip));
    ok('the all-tabs button shows how many tabs there are', strip.btn !== 'none' && +strip.count === strip.n, JSON.stringify(strip));
    await sh(`(() => { const last = tabs[tabs.length - 1]; activate(last); return true; })()`); await sleep(400);
    const vis = await sh(`(() => { const b = document.getElementById('tabs').getBoundingClientRect(); const e = document.querySelector('.tab.on').getBoundingClientRect(); return e.left >= b.left - 1 && e.right <= b.right + 1; })()`);
    ok('the active tab is scrolled into view', vis);
    await sh(`openTabList(); true`); await sleep(200);
    const pop = await sh(`({ rows: document.querySelectorAll('#tpList .tpi').length, info: document.getElementById('tpInfo').textContent })`);
    ok('the all-tabs list shows every tab', pop.rows === strip.n, JSON.stringify(pop));
    await sh(`(() => { const q = document.getElementById('tpQ'); q.value = 'Bulk 45'; q.dispatchEvent(new Event('input')); return true; })()`);
    ok('…and searching finds one', (await sh(`document.querySelectorAll('#tpList .tpi').length`)) === 1);
    await sh(`newTab(${JSON.stringify(U(31))}, { background: true, asleep: true }); document.getElementById('tpDup').click(); true`); await sleep(300);
    ok('"Close duplicates" closes the copy', (await sh(`tabs.filter(t => t.url === ${JSON.stringify(U(31))}).length`)) === 1);
  } catch (e) { ok('no crash', false, e.stack); }
  console.log(`\n${pass} passed, ${fail} failed`);
  srv.close(); app.exit(fail ? 1 : 0);
});
