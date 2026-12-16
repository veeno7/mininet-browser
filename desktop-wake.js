// MiniNet Browser — waking the AI DESKTOP APPS on this computer (Claude Desktop and Codex Desktop) inside their own
// existing conversation. Never a website, never a new conversation.
//
//  · which conversation: when an AI asks to be woken, MiniNet notes the conversation it is in —
//      Claude Desktop: the conversation the app is showing while that AI is working in it (its claude.ai/chat/<id>
//      address and its "Stop response" button are visible through Windows accessibility), and the wake_me call itself
//      must be visible in it;
//      Codex Desktop: the thread whose session file (~/.codex/sessions/…/rollout-…-<thread id>.jsonl) holds that
//      very wake_me call.
//  · waking: the app's own link opens exactly that conversation (claude://claude.ai/chat/<id>, codex://threads/<id>),
//    the open conversation is checked again, and the wake-up is put in the app's message box and sent through the
//    accessibility layer (desktop-uia.ps1) — no keyboard, mouse or clipboard is used.
//  · the answer: Codex — from the thread's session file (the turn's final message); Claude — read from the app when
//    its "Stop response" button goes away.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const isWin = process.platform === 'win32';
const LABEL = { claude: 'Claude Desktop', codex: 'Codex Desktop', 'claude-code': 'Claude Code', gemini: 'Gemini' };
const SOFT = new Set(['busy', 'owner_draft', 'not_open', 'timeout', 'needs_signin']);   // try again later without counting a failed try
const sleep = ms => new Promise(r => setTimeout(r, ms));
const alnum = s => String(s || '').replace(/[^A-Za-z0-9]/g, '');
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

/* ---------- the accessibility helper (one PowerShell process, JSON lines) ---------- */
let scriptPath = null, child = null, buf = '', waiting = new Map(), nextId = 1, chain = Promise.resolve();
function setDir(dir) {
  // PowerShell cannot read inside the app package, so the helper script is copied next to MiniNet's data
  const src = path.join(__dirname, 'desktop-uia.ps1'), out = path.join(dir, 'desktop-uia.ps1');
  try { const body = fs.readFileSync(src); if (!fs.existsSync(out) || !fs.readFileSync(out).equals(body)) fs.writeFileSync(out, body); scriptPath = out; } catch { scriptPath = src; }
}
function start() {
  const ps = process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe';
  child = spawn(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], { windowsHide: true });
  buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
      let r; try { r = JSON.parse(line); } catch { continue; }
      const w = waiting.get(r.id); if (w) { waiting.delete(r.id); clearTimeout(w.timer); w.resolve(r); }
    }
  });
  child.stderr.on('data', () => {});
  const me = child;
  child.on('exit', () => { if (child === me) child = null; for (const [id, w] of waiting) { clearTimeout(w.timer); w.reject(new Error('the desktop helper stopped')); waiting.delete(id); } });
  child.on('error', () => {});
}
let askImpl = null;   // tests put a stand-in here
function ask(cmd, args = {}, ms = 45000) {
  if (askImpl) return askImpl(cmd, args);
  if (!isWin) return Promise.reject(new Error('waking desktop apps works on Windows only'));
  const run = () => new Promise((resolve, reject) => {
    if (!scriptPath) setDir(os.tmpdir());
    if (!child) start();
    const id = nextId++;
    const timer = setTimeout(() => { waiting.delete(id); try { child && child.kill(); } catch {} child = null; reject(Object.assign(new Error('the desktop app did not answer in time'), { code: 'timeout' })); }, ms);
    waiting.set(id, { resolve, reject, timer });
    // plain ASCII only (non-ASCII as \uXXXX): the helper's console code page cannot garble emoji or accents
    child.stdin.write(JSON.stringify({ ...args, cmd, id }).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '\n');
  });
  const p = chain.then(run, run); chain = p.catch(() => {}); return p;   // one request at a time
}
const look = (app, tail = 0) => ask('look', { app, tail }).then(r => { if (!r.ok) throw new Error(r.error); return r.state; });

/* ---------- Claude Desktop conversations ---------- */
const CLAUDE_PATH = /^(?:claude:\/\/claude\.ai|https:\/\/claude\.ai)(\/(?:chat|project|code|epitaxy)\/[A-Za-z0-9_-]{8,})\/?(?:[?#].*)?$/i;
function claudeHome(link, title) {
  const m = String(link || '').trim().match(CLAUDE_PATH); if (!m) return null;
  // Claude Desktop shows a Code session opened by claude://claude.ai/code/<id> at claude.ai/epitaxy/<id>: open by /code/
  const p = m[1].replace(/^\/epitaxy\//i, '/code/');
  return { app: 'claude', id: m[1].split('/').pop(), path: p, link: 'claude://claude.ai' + p, title: title ? String(title).replace(/\s+-\s+Claude$/, '') : null };
}

/* ---------- Gemini desktop app chats ---------- */
// The Gemini app shows its chat at gemini.google.com/app/<id> (or /devmode/<id> while Developer Mode — the MCP
// connectors — is on). It has no link that opens a chat from outside, so MiniNet writes into the chat only while
// the app is showing it, and otherwise tries again later.
const GEMINI_PATH = /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?((?:app|devmode|gem\/[^/]+)\/([A-Za-z0-9_-]{6,}))\/?(?:[?#].*)?$/i;
function geminiHome(url, title) {
  const m = String(url || '').trim().match(GEMINI_PATH); if (!m) return null;
  return { app: 'gemini', id: m[2], path: '/' + m[1], link: null, title: title && !/^google gemini$/i.test(String(title).trim()) ? String(title).replace(/\s+-\s+Gemini$/, '') : null };
}

/* ---------- Codex Desktop threads ---------- */
const codexHomeDir = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const CODEX_LINK = /^codex:\/\/threads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;
function rollouts() {
  const out = [], root = path.join(codexHomeDir(), 'sessions');
  const walk = (d, depth) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory() && depth < 4) walk(p, depth + 1); else if (e.isFile() && /^rollout-.*\.jsonl$/.test(e.name)) out.push(p); } };
  walk(root, 0); return out;
}
function threadIdOf(file) { const m = path.basename(file).match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i); return m ? m[1].toLowerCase() : null; }
function fileOfThread(id) { return rollouts().find(f => threadIdOf(f) === String(id).toLowerCase()) || null; }
function readTail(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try { const size = fs.fstatSync(fd).size, n = Math.min(size, bytes), b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, size - n); return { size, text: b.toString('utf8') }; } finally { fs.closeSync(fd); }
}
function readFrom(file, from) {
  const fd = fs.openSync(file, 'r');
  try { const size = fs.fstatSync(fd).size; if (size <= from) return { size, text: '' }; const b = Buffer.alloc(size - from); fs.readSync(fd, b, 0, b.length, from); return { size, text: b.toString('utf8') }; } finally { fs.closeSync(fd); }
}
function threadTitle(id) {
  let title = null;
  try { for (const l of fs.readFileSync(path.join(codexHomeDir(), 'session_index.jsonl'), 'utf8').split('\n')) { try { const o = JSON.parse(l); if (o.id === id && o.thread_name) title = o.thread_name; } catch {} } } catch {}
  return title;
}
function lastAgentMessage(file) {
  const { text } = readTail(file, 1.5e6); let last = null;
  for (const l of text.split('\n')) {
    if (!l.includes('task_complete') && !l.includes('agent_message')) continue;
    try { const o = JSON.parse(l), p = o.payload || {}; if (p.type === 'task_complete' && p.last_agent_message) last = p.last_agent_message; else if (p.type === 'agent_message' && p.message) last = p.message; } catch {}
  }
  return last;
}
function codexHome(id) { id = String(id).toLowerCase(); return { app: 'codex', id, link: 'codex://threads/' + id, title: threadTitle(id) }; }

/* ---------- which conversation is this AI in? ---------- */
function appFor(who) { return /codex/i.test(who) ? 'codex' : /claude[ _-]?code/i.test(who) ? 'claude-code' : /claude/i.test(who) ? 'claude' : /gemini/i.test(who) ? 'gemini' : null; }
// key = text of the call being made right now (the wake_me "then", or the mission goal); tool = how the app shows that call
async function find(app, link, key, tool = /wake[ _]?me/i) {
  if (app === 'claude-code') return require('./headless-wake').findClaudeCode(key, String(tool.source).includes('mission') ? 'mission_start' : 'wake_me');
  if (app === 'gemini') {
    if (link) { const h = geminiHome(link); if (!h) throw new Error('chat_url must be your Gemini chat address: https://gemini.google.com/app/<id>'); return { home: h, how: 'the link you gave' }; }
    if (!isWin) throw new Error('MiniNet can only see the Gemini app on Windows.');
    let st = null;
    for (let i = 0; i < 4; i++) {   // the app needs a moment to show the call that is running right now
      st = await look('gemini', 6000);
      if (!st.running || !st.window) throw new Error('The Gemini app is not open on this computer, so MiniNet cannot tell which chat you are in. Pass chat_url = your chat address (https://gemini.google.com/app/<id>).');
      if (geminiHome(st.url) && (tool.test(st.text || '') || st.busy)) break;
      await sleep(900);
    }
    const h = geminiHome(st.url, st.title);
    if (!h) throw new Error(`The Gemini app is showing ${st.url || 'no chat'}, so MiniNet cannot tell which chat you are in. Pass chat_url = https://gemini.google.com/app/<id>.`);
    return { home: h, how: 'the chat the Gemini app is showing, where this call is running' };
  }
  if (link) {
    const h = app === 'codex' ? (String(link).match(CODEX_LINK) && codexHome(String(link).match(CODEX_LINK)[1])) : claudeHome(link);
    if (!h) throw new Error(app === 'codex' ? 'chat_url must be your Codex Desktop thread link: codex://threads/<thread id>' : 'chat_url must be your Claude Desktop conversation link: claude://claude.ai/chat/<id> (or https://claude.ai/chat/<id>)');
    return { home: h, how: 'the link you gave' };
  }
  if (app === 'claude') {
    if (!isWin) throw new Error('MiniNet can only see Claude Desktop on Windows.');
    let st = null;
    for (let i = 0; i < 4; i++) {   // the app needs a moment to show the call that is running right now
      st = await look('claude', 6000);
      if (!st.running) throw new Error('Claude Desktop is not running on this computer, so MiniNet cannot tell which conversation you are in. Pass chat_url = your conversation link (claude://claude.ai/chat/<id>).');
      if (!st.window) throw new Error('Claude Desktop has no open window, so MiniNet cannot see which conversation you are in. Pass chat_url = claude://claude.ai/chat/<id>.');
      if (st.busy && tool.test(st.text || '')) break;
      await sleep(900);
    }
    const h = claudeHome(st.url, st.title);
    if (!h) throw new Error(`Claude Desktop is showing ${st.url || 'no conversation'}, so MiniNet cannot tell which conversation you are in. Pass chat_url = claude://claude.ai/chat/<id>.`);
    if (!(st.busy && tool.test(st.text || ''))) throw new Error(`Claude Desktop is showing the conversation "${h.title || h.id}", but this call is not visible there, so MiniNet will not guess. Pass chat_url = your conversation link (claude://claude.ai/chat/<id>).`);
    return { home: h, how: 'the conversation Claude Desktop is showing, where this call is running' };
  }
  // Codex: the call being made right now is already written in its thread's session file
  const want = alnum(key).slice(0, 80), call = alnum(String(tool.source).includes('mission') ? 'mission_start' : 'wake_me');
  for (let i = 0; i < 8; i++) {
    const now = Date.now(), hits = [];
    for (const f of rollouts()) {
      let st; try { st = fs.statSync(f); } catch { continue; }
      if (now - st.mtimeMs > 20 * 60e3) continue;
      const t = alnum(readTail(f, 600e3).text);
      if (want && t.includes(want) && t.includes(call)) hits.push({ f, at: st.mtimeMs });
    }
    if (hits.length) { hits.sort((a, b) => b.at - a.at); const id = threadIdOf(hits[0].f); return { home: { ...codexHome(id), file: hits[0].f }, how: 'the Codex thread whose session file holds this call' }; }
    await sleep(700);
  }
  throw new Error('MiniNet could not find this call in any Codex thread file, so it cannot tell which thread you are in. Pass chat_url = codex://threads/<your thread id>.');
}

/* ---------- waking ---------- */
function soft(code, msg) { return Object.assign(new Error(msg), { code, soft: SOFT.has(code) }); }
const where = h => `${LABEL[h.app]} conversation "${h.title || h.id}"`;
const idKey = h => '/' + h.id;   // the conversation's own id in the app's address: /chat/<id>, /code/<id>, /epitaxy/<id>…
// marker = text that is only in this wake-up, so a wake-up is never sent twice
async function wake(home, text, marker, depth = 0) {
  const app = home.app;
  let st = await look(app).catch(e => { throw soft('timeout', e.message); });
  const showing = s => s && s.window && (app === 'claude' || app === 'gemini' ? String(s.url || '').includes(idKey(home)) : true);
  const titled = s => app !== 'codex' || !home.title || (s && s.title === home.title);
  if (app === 'gemini') {
    // no link can open a Gemini chat from outside: write only while the app shows this very chat, else try again later
    if (!st || !st.running || !st.window) throw soft('not_open', 'the Gemini app is not open — MiniNet sends the wake-up once it is');
    if (!showing(st)) throw soft('not_open', `the Gemini app is showing another chat, not ${where(home)} — MiniNet sends the wake-up when that chat is open again`);
    const r = await ask('send', { app, text, url: idKey(home), mustNotContain: alnum(marker) }, 60000).catch(e => { throw soft('timeout', e.message); });
    if (r.already) return { already: true, at: Date.now() };
    if (!r.ok) throw soft(r.code || 'error', `${where(home)}: ${r.error}`);
    return { sent: true, title: String(r.title || '').replace(/^Google Gemini$/i, '') || home.title, url: r.url, at: Date.now() };
  }
  if (app === 'codex' || !showing(st) || st.minimized) {
    // the app's own link opens exactly that conversation (and starts the app if it was closed)
    await ask('open', { link: home.link });
    for (let i = 0; i < 30; i++) {
      await sleep(i < 3 ? 1500 : 2000);
      st = await look(app).catch(() => null);
      if (showing(st) && st.composer && titled(st) && (app === 'claude' || i >= 1)) break;
      if (app === 'claude' && showing(st) && st.belongsToChat) break;   // a session view of a chat: the send step goes to the chat
      if (app === 'codex' && showing(st) && st.composer && i >= 6) break;   // a renamed thread: its content is checked below instead
    }
  }
  if (!st || !st.running) throw soft('not_open', `${LABEL[app]} did not start`);
  if (!showing(st)) throw soft('wrong_conversation', `${LABEL[app]} did not open ${where(home)} (it shows ${st.url || st.title || 'nothing'}) — nothing was sent`);
  const expect = { mustNotContain: alnum(marker) };
  if (app === 'claude') { expect.url = idKey(home); expect.followChat = true; }
  else {
    const file = home.file && fs.existsSync(home.file) ? home.file : fileOfThread(home.id);
    if (!file) throw soft('wrong_conversation', `the Codex thread ${home.id} no longer exists — nothing was sent`);
    home.file = file;
    const last = alnum(lastAgentMessage(file));   // the open thread must show this thread's latest answer
    if (last.length >= 12) { const n = Math.min(30, last.length), mid = Math.max(0, Math.floor(last.length / 2) - 15); expect.mustContain = [last.slice(0, n), last.slice(mid, mid + n), last.slice(-n)].join('|'); }
    else if (!titled(st)) throw soft('wrong_conversation', `${LABEL[app]} shows "${st.title}", not ${where(home)} — nothing was sent`);
    if (alnum(readTail(file, 4e6).text).includes(alnum(marker))) return { already: true, file, from: Math.max(0, fs.statSync(file).size - 4e6), at: Date.now() };
    expect.from = fs.statSync(file).size;
  }
  const r = await ask('send', { app, text, ...expect }, 60000).catch(e => { throw soft('timeout', e.message); });
  if (r.already) return { already: true, file: home.file, from: expect.from, at: Date.now() };
  if (!r.ok && r.code === 'moved_to_chat' && depth < 1) {
    // Claude Desktop: the conversation MiniNet had was the session behind a chat — the app opened that chat: from now
    // on the chat is this AI's home (the caller keeps this same object), and the wake-up is written there
    const chat = claudeHome(r.url, r.title);
    if (chat && chat.id !== home.id) { home.fromSession = home.fromSession || home.id; Object.assign(home, { id: chat.id, path: chat.path, link: chat.link, title: chat.title || home.title }); return wake(home, text, marker, depth + 1); }
  }
  if (!r.ok) throw soft(r.code || 'error', `${where(home)}: ${r.error}`);
  return { sent: true, title: String(r.title || '').replace(/\s+-\s+Claude$/, ''), url: r.url, file: home.file, from: expect.from, at: Date.now() };
}

// After sending: wait for the AI's answer. Codex — its thread file; Claude — the app's screen.
async function answer(home, marker, sent, { maxMs = 40 * 60e3, onStart } = {}) {
  const until = Date.now() + maxMs, m = alnum(marker);
  if (home.app === 'codex') {
    let from = sent.from || 0, seen = false, carry = '';
    while (Date.now() < until) {
      await sleep(4000);
      let r; try { r = readFrom(sent.file, from); } catch { continue; }
      from = r.size; const lines = (carry + r.text).split('\n'); carry = lines.pop();
      for (const l of lines) {
        if (!seen && alnum(l).includes(m)) { seen = true; onStart && onStart(); continue; }
        if (!seen) continue;
        try { const o = JSON.parse(l), p = o.payload || {};
          if (p.type === 'task_complete') return { ok: true, reply: p.last_agent_message || '(Codex finished without a message)' };
          if (p.type === 'turn_aborted') return { ok: false, reply: 'the turn was stopped: ' + (p.reason || '') };
        } catch {}
      }
      if (!seen && Date.now() - (sent.at || 0) > 90e3 && sent.at) return { ok: false, reply: 'the wake-up did not appear in the thread file' };
    }
    return { ok: false, reply: 'no answer yet after ' + Math.round(maxMs / 60e3) + ' minutes' };
  }
  let started = false, idle = 0;
  while (Date.now() < until) {
    await sleep(5000);
    let st; try { st = await look(home.app === 'gemini' ? 'gemini' : 'claude', 20000); } catch { continue; }
    if (!String(st.url || '').includes(idKey(home))) { if (started) return { ok: true, reply: `(${LABEL[home.app] || 'The app'} moved to another conversation before MiniNet could read the answer)` }; continue; }
    if (st.busy) { if (!started) { started = true; onStart && onStart(); } idle = 0; continue; }
    if (!started && !alnum(st.text).includes(m)) continue;
    if (++idle < 2) continue;
    const t = String(st.text || ''), at = t.lastIndexOf(marker.slice(-12));
    let reply = at >= 0 ? t.slice(at + 12) : t.slice(-1500);
    // keep the answer itself: drop the app's buttons, timestamps, tool rows and its one-line "Claude responded:" preview
    const NOISE = /^(Copy|Retry|Edit|Share|Give positive feedback|Give negative feedback|Claude is AI and can make mistakes\.|Add files, connectors, and more|Dictate|Microphone|Stop response|Send message|(Opus|Sonnet|Haiku|Fable|Mythos) [\d.]+|Extra|just now|\d+ (seconds?|minutes?|hours?) ago|Claude responded:.*|Claude is responding|(Used|Using) [^.!?]{0,160}|Thought for .{1,20}|Ran \d+ commands?|Linked to .*|Which computer|running|Expand|Copy prompt|Gemini said|Good response|Bad response|Redo|Show more options|Upload & tools|Share screen|Ask Gemini|Open mode picker.*|Dictate.*|Gemini is AI and can make mistakes\.|Open menu for conversation actions\.|Connecting to .*|Let Gemini use .*|Don't allow|Allow once|Always allow|Allow|Review permissions|Choose to let Gemini .*)$/;
    reply = reply.replace(/\uFFFC/g, '').split('\n').map(l => l.trim()).filter(l => l && !NOISE.test(l)).filter((l, i, a) => l !== a[i - 1]).join('\n').trim();
    return { ok: true, reply: reply.slice(0, 3000) };
  }
  return { ok: false, reply: 'no answer yet after ' + Math.round(maxMs / 60e3) + ' minutes' };
}

module.exports = { setDir, appFor, find, wake, answer, look, claudeHome, codexHome, LABEL, _test: { setAsk: f => { askImpl = f; }, alnum, rollouts, threadIdOf, lastAgentMessage, CLAUDE_PATH, CODEX_LINK } };
