// Headless end-to-end test of wake-ups: fake AI chat sites are served under their real addresses (claude.ai, chatgpt.com,
// gemini.google.com) and MiniNet must type the wake-up into the right chat box and send it.
const path = require('path'); process.chdir(__dirname);
const fs = require('fs'), http = require('http'), https = require('https');
const { app } = require('electron'); app.disableHardwareAcceleration();
const CERT = process.env.WAKE_CERT_DIR || '/tmp/claude-0/wcert';
app.commandLine.appendSwitch('host-resolver-rules', 'MAP claude.ai 127.0.0.1:8443, MAP chatgpt.com 127.0.0.1:8443, MAP gemini.google.com 127.0.0.1:8443');
app.commandLine.appendSwitch('ignore-certificate-errors'); app.commandLine.appendSwitch('no-proxy-server');
const PROF = '/tmp/claude-0/mn-wake-profile'; fs.rmSync(PROF, { recursive: true, force: true }); fs.mkdirSync(PROF, { recursive: true });
app.setPath('userData', PROF);
require('./main.js'); const agent = require('./agent');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0; const ok = (n, c, extra) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (!c && extra ? '  → ' + String(extra).slice(0, 400) : '')); c ? pass++ : fail++; };
const CHAT = (sendByButton) => `<!doctype html><title>chat</title><style>body{margin:0;font:15px sans-serif;height:100vh} #side{position:absolute;top:10px;left:10px;width:200px} #msgs{padding:20px 240px} #bar{position:fixed;bottom:20px;left:240px;right:40px;display:flex;gap:6px}
  #box{flex:1;min-height:40px;border:1px solid #888;padding:8px} textarea#box{font:15px sans-serif}</style>
  <div id=side><input placeholder="Search chats" style="width:180px"></div><div id=msgs></div>
  <div id=bar>${sendByButton ? '<textarea id=box placeholder="Message ChatGPT"></textarea><button aria-label="Send prompt" id=send>↑</button>' : '<div id=box contenteditable=true role=textbox></div>'}</div>
  <script>const box=document.getElementById('box');const val=()=>box.tagName==='TEXTAREA'?box.value:box.innerText;const clear=()=>{if(box.tagName==='TEXTAREA')box.value='';else box.innerHTML='';};
  const send=()=>{const v=val().trim();if(!v)return;const d=document.createElement('div');d.className='me';d.textContent='YOU: '+v;document.getElementById('msgs').appendChild(d);clear();document.title='sent';};
  ${sendByButton ? "document.getElementById('send').onclick=send;" : "box.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();send();}});"}</script>`;
const PAGES = {
  '/chat/test1': CHAT(false), '/code/session_TEST': CHAT(false), '/c/abc': CHAT(true), '/app': `<!doctype html><title>Sign in</title><p>Sign in to continue</p><a href="#">Sign in</a>`,
  '/flow.html': `<!doctype html><title>Flow</title><div id=s>Generating your video 10%</div><script>let p=10;const t=setInterval(()=>{p+=30;document.getElementById('s').textContent=p<100?'Generating your video '+p+'%':'Your video is ready — Download';if(p>=100)clearInterval(t);},2000);</script>`
};
const handler = (req, res) => { const b = PAGES[req.url.split('?')[0]]; res.writeHead(b ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(b || 'nf'); };
http.createServer(handler).listen(8898, '127.0.0.1');
https.createServer({ key: fs.readFileSync(path.join(CERT, 'key.pem')), cert: fs.readFileSync(path.join(CERT, 'cert.pem')) }, handler).listen(8443, '127.0.0.1');
async function call(name, args = {}, as = 'Claude') {
  const c = agent.getConfig();
  const r = await fetch(`http://127.0.0.1:${c.port}/api/tools/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + c.token, 'x-agent-name': as }, body: JSON.stringify(args) });
  const j = await r.json(); const t = ((j.content || []).filter(x => x.type === 'text').map(x => x.text).join('\n')) || j.error || '';
  let data = null; try { data = JSON.parse(t); } catch {} return { err: !j.ok, t, data };
}
async function until(fn, ms) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(500); } return null; }
async function tabText(urlPart) { const tabs = (await call('list_tabs')).data || []; const t = tabs.find(x => String(x.url).includes(urlPart)); if (!t) return ''; return (await call('read_text', { tab: t.id })).t; }

app.whenReady().then(async () => {
  try {
    await sleep(4000); agent.setConfig({ mode: 'auto' });
    await until(async () => agent.getConfig().running, 20000); console.log('agent ready');
    const tools = (await (await fetch(`http://127.0.0.1:${agent.getConfig().port}/api/tools`, { headers: { authorization: 'Bearer ' + agent.getConfig().token } })).json()).map(t => t.name);
    ok('wake tools are offered to AIs', ['wake_me', 'wake_list', 'wake_cancel'].every(n => tools.includes(n)), tools.join(','));
    const flow = (await call('open_tab', { url: 'http://127.0.0.1:8898/flow.html' })).data.opened;
    // 1) Claude: wake me when the video is ready, in my chat
    let r = await call('wake_me', { tab: flow, gone: 'Generating', then: 'Download the video and put it in CapCut', chat_url: 'https://claude.ai/chat/test1' });
    ok('Claude asks to be woken when "Generating" is gone', r.data && r.data.watching, r.t);
    const woke = await until(async () => { const l = (await call('wake_list')).data; return l && l[0].status === 'woke' ? l[0] : null; }, 40000);
    ok('MiniNet woke Claude once the video was ready', !!woke, JSON.stringify((await call('wake_list')).data));
    const ctext = await until(async () => { const t = await tabText('claude.ai/chat/test1'); return /YOU: ⏰ MiniNet wake-up for Claude/.test(t) ? t : null; }, 15000);
    ok('the wake-up was typed into Claude\'s chat and SENT', !!ctext, await tabText('claude.ai'));
    ok('it carries Claude\'s note', /Download the video and put it in CapCut/.test(ctext || ''));
    // 2) next time Claude's chat is remembered; Claude Code session links work too
    r = await call('wake_me', { seconds: 2, then: 'check the upload', chat_url: 'https://claude.ai/code/session_TEST' });
    ok('Claude Code session link accepted', r.data && /code\/session_TEST/.test(r.data.wake_by), r.t);
    ok('the Claude Code session got its wake-up', !!(await until(async () => /YOU: ⏰ MiniNet wake-up/.test(await tabText('session_TEST')), 25000)));
    // 3) ChatGPT: a site where Enter does not send — MiniNet presses the Send button
    r = await call('wake_me', { seconds: 2, then: 'tell the owner', chat_url: 'https://chatgpt.com/c/abc' }, 'ChatGPT');
    ok('ChatGPT asks to be woken', r.data && r.data.watching, r.t);
    ok('ChatGPT\'s wake-up was sent with the Send button', !!(await until(async () => /YOU: ⏰ MiniNet wake-up for ChatGPT/.test(await tabText('chatgpt.com/c/abc')), 25000)), JSON.stringify((await call('wake_list', {}, 'ChatGPT')).data) + ' | ' + (await tabText('chatgpt.com')).slice(0, 300));
    // 4) Gemini: not signed in → MiniNet says so and tries again later
    r = await call('wake_me', { seconds: 1, then: 'x', chat_url: 'https://gemini.google.com/app' }, 'Gemini');
    const g = await until(async () => { const l = (await call('wake_list', {}, 'Gemini')).data; return l && l[0].status === 'retry' ? l[0] : null; }, 70000);
    ok('a chat without a message box is reported and retried', !!g && /message box|signed in/.test(g.problem || ''), JSON.stringify((await call('wake_list', {}, 'Gemini')).data));
    // 5) safety
    r = await call('wake_me', { seconds: 1, then: 'x', chat_url: 'https://example.com/forum' });
    ok('will not post on non-AI sites', r.err && /AI chat site/.test(r.t), r.t);
  } catch (e) { ok('test crashed', false, e.stack); }
  console.log(`\n${pass} passed, ${fail} failed`);
  app.exit(fail ? 1 : 0);
});
