// MiniNet Browser — waking an AI WITHOUT its window ("headless"), so missions keep going while the owner is away:
// the screen can be locked, the display off, the app closed.
//
//  · Codex (Codex Desktop or the Codex command line — they share ~/.codex/sessions): Codex's own command line resumes
//    the very same thread: `codex exec resume <thread id> -` with the wake-up on standard input. The turn is written
//    into the same thread file, so the owner sees it in Codex Desktop later.
//  · Claude Code: `claude -p --resume <session id>` in the session's own folder, allowed to use MiniNet's tools only.
//  · Claude Desktop conversations (claude.ai) have no such door: they can only be woken through the app's window.
//
// No shell is ever used: the program is started directly and the wake-up goes in on standard input, so nothing in a
// wake-up (page text, a WhatsApp preview…) can be read as a command.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');

const isWin = process.platform === 'win32';
const running = new Map();   // home id -> { proc, startedAt }
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const NET = /stream disconnected|error sending request|network|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|timed out|dns|offline|connection (?:reset|refused|closed)|503|502|overloaded|rate.?limit|429/i;

function onPath(names) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) for (const n of names) { const p = path.join(d, n); try { if (fs.statSync(p).isFile()) return p; } catch {} }
  return null;
}
function firstFile(list) { for (const p of list) { try { if (p && fs.statSync(p).isFile()) return p; } catch {} } return null; }
function codexExe() {
  if ('MININET_CODEX' in process.env) return firstFile([process.env.MININET_CODEX]);   // set (tests): only that program, never the real one
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return firstFile([isWin && path.join(local, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')]) || onPath(isWin ? ['codex.exe'] : ['codex']);
}
function claudeExe() {
  if ('MININET_CLAUDE' in process.env) return firstFile([process.env.MININET_CLAUDE]);
  return firstFile([path.join(os.homedir(), '.local', 'bin', isWin ? 'claude.exe' : 'claude'), path.join(os.homedir(), '.claude', 'local', isWin ? 'claude.exe' : 'claude')]) || onPath(isWin ? ['claude.exe'] : ['claude']);
}

/* ---------- is the screen locked? (the window way cannot work then) ---------- */
let lockCache = { at: 0, v: false };
function screenLocked() {
  if (!isWin) return Promise.resolve(process.env.MININET_TEST_LOCKED === '1');
  if (Date.now() - lockCache.at < 10e3) return Promise.resolve(lockCache.v);
  return new Promise(ok => execFile('tasklist', ['/FI', 'IMAGENAME eq LogonUI.exe', '/NH'], { windowsHide: true, timeout: 8000 }, (e, out) => {
    const v = !e && /LogonUI\.exe/i.test(String(out)); lockCache = { at: Date.now(), v }; ok(v);
  }));
}

/* ---------- Claude Code sessions ---------- */
const claudeProjects = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
function claudeSessions() {
  const out = [];
  let ds = []; try { ds = fs.readdirSync(claudeProjects(), { withFileTypes: true }); } catch { return out; }
  for (const d of ds) if (d.isDirectory()) { let fs2 = []; try { fs2 = fs.readdirSync(path.join(claudeProjects(), d.name)); } catch {} for (const f of fs2) if (/^[0-9a-f-]{36}\.jsonl$/i.test(f)) out.push(path.join(claudeProjects(), d.name, f)); }
  return out;
}
function tail(file, bytes) { const fd = fs.openSync(file, 'r'); try { const size = fs.fstatSync(fd).size, n = Math.min(size, bytes), b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, size - n); return b.toString('utf8'); } finally { fs.closeSync(fd); } }
function head(file, bytes = 64e3) { const fd = fs.openSync(file, 'r'); try { const b = Buffer.alloc(bytes), n = fs.readSync(fd, b, 0, bytes, 0); return b.slice(0, n).toString('utf8'); } finally { fs.closeSync(fd); } }
const alnum = s => String(s || '').replace(/[^A-Za-z0-9]/g, '');
// which Claude Code session is making this call right now? (its session file already holds the call)
async function findClaudeCode(key, call = 'wake_me') {
  const want = alnum(key).slice(0, 80), c = alnum(call);
  for (let i = 0; i < 8; i++) {
    const hits = [];
    for (const f of claudeSessions()) {
      let st; try { st = fs.statSync(f); } catch { continue; }
      if (Date.now() - st.mtimeMs > 20 * 60e3) continue;
      const t = alnum(tail(f, 600e3));
      if (want && t.includes(want) && t.includes(c)) hits.push({ f, at: st.mtimeMs });
    }
    if (hits.length) {
      hits.sort((a, b) => b.at - a.at); const f = hits[0].f, id = path.basename(f, '.jsonl').toLowerCase();
      let cwd = null; try { for (const l of tail(f, 200e3).split('\n').reverse()) { try { const o = JSON.parse(l); if (o.cwd) { cwd = o.cwd; break; } } catch {} } } catch {}
      return { home: { app: 'claude-code', id, link: 'claude-code://session/' + id, title: 'Claude Code session ' + id.slice(0, 8), file: f, cwd }, how: 'the Claude Code session whose file holds this call' };
    }
    await new Promise(r => setTimeout(r, 700));
  }
  throw new Error('MiniNet could not find this call in any Claude Code session file, so it cannot tell which session you are in.');
}

/* ---------- Codex thread details ---------- */
function codexCwd(file) {
  try { for (const l of head(file).split('\n')) { try { const o = JSON.parse(l); const p = o.payload || {}; if (p.cwd) return p.cwd; } catch {} } } catch {}
  return null;
}

/* ---------- can this AI be woken without its window? ---------- */
function can(home) {
  if (!home) return false;
  if (home.app === 'codex') return !!codexExe();
  if (home.app === 'claude-code') return !!claudeExe();
  return false;
}
const isRunning = home => !!(home && running.has(home.app + ':' + home.id));

// Start the AI's next turn in its own conversation with the wake-up. Resolves when the program has STARTED (so
// MiniNet's timer is not held up); onDone gets { ok, reply, network } when the turn ends.
function wake(home, text, { onStart, onDone, maxMs = 3 * 3600e3 } = {}) {
  const key = home.app + ':' + home.id;
  if (running.has(key)) return Promise.reject(Object.assign(new Error('a background turn is already running in that conversation'), { code: 'busy', soft: true }));
  let exe, args, cwd;
  if (home.app === 'codex') {
    exe = codexExe(); if (!exe) return Promise.reject(new Error('the Codex command line was not found on this computer'));
    // a thread file written in the last few seconds: Codex is in the middle of a turn there — do not run two at once
    if (home.file) { try { if (Date.now() - fs.statSync(home.file).mtimeMs < 8000) return Promise.reject(Object.assign(new Error('Codex is still writing in that thread'), { code: 'busy', soft: true })); } catch {} }
    args = ['exec', 'resume', home.id, '-', '--skip-git-repo-check', '--json'];
    cwd = (home.file && codexCwd(home.file)) || os.homedir();
  } else if (home.app === 'claude-code') {
    exe = claudeExe(); if (!exe) return Promise.reject(new Error('the Claude Code command line was not found on this computer'));
    args = ['-p', '--resume', home.id, '--output-format', 'stream-json', '--verbose', '--allowedTools', 'mcp__mininet-browser'];
    cwd = home.cwd || os.homedir();
  } else return Promise.reject(new Error('this conversation can only be woken through its app window'));
  try { if (!fs.statSync(cwd).isDirectory()) cwd = os.homedir(); } catch { cwd = os.homedir(); }
  return new Promise((resolve, reject) => {
    let p;
    try { p = spawn(exe, args, { cwd, windowsHide: true, env: { ...process.env, NO_COLOR: '1' } }); }
    catch (e) { return reject(e); }
    running.set(key, { proc: p, startedAt: Date.now() });
    let buf = '', errText = '', last = null, ended = false, started = false, failed = null, settled = false;
    // before the 1.5 s mark the caller hears the result directly (resolve/reject); after it, through onDone
    const settle = r => {
      if (settled) return false; settled = true;
      if (!r) resolve({ sent: true, headless: true, pid: p.pid });
      else if (r.ok) resolve({ sent: true, headless: true, done: r });
      else reject(Object.assign(new Error(clip(r.reply, 300)), { network: !!r.network, soft: !!r.network, code: r.network ? 'network' : 'error' }));
      return true;
    };
    const finish = r => { if (ended) return; ended = true; clearTimeout(timer); running.delete(key); if (!settle(r)) onDone && onDone(r); };
    const timer = setTimeout(() => { try { p.kill(); } catch {} finish({ ok: false, reply: 'the background turn ran longer than ' + Math.round(maxMs / 3600e3) + ' hours and was stopped' }); }, maxMs);
    const line = l => {
      let o; try { o = JSON.parse(l); } catch { return; }
      if (!started && (o.type === 'thread.started' || o.type === 'turn.started' || o.type === 'system')) { started = true; onStart && onStart(); }
      if (o.type === 'item.completed' && o.item && o.item.type === 'agent_message') last = o.item.text;
      if (o.type === 'assistant' && o.message && Array.isArray(o.message.content)) { const t = o.message.content.filter(c => c.type === 'text').map(c => c.text).join('\n'); if (t) last = t; }
      if (o.type === 'result') { if (o.is_error) failed = String(o.result || o.subtype || 'error'); else if (o.result) last = o.result; }
      if (o.type === 'turn.failed' || o.type === 'error') failed = String((o.error && o.error.message) || o.message || 'error');
    };
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) line(l); } });
    p.stderr.setEncoding('utf8'); p.stderr.on('data', d => { errText = (errText + d).slice(-4000); });
    p.on('error', e => finish({ ok: false, reply: e.message }));
    p.on('close', code => {
      if (buf.trim()) line(buf.trim());
      const why = failed || (code ? clip(errText, 400) || 'stopped with code ' + code : null);
      finish(why ? { ok: false, reply: why, network: NET.test(why) } : { ok: true, reply: String(last || '(finished without a message)').slice(0, 3000) });
    });
    p.stdin.on('error', () => {});
    p.stdin.end(text);
    setTimeout(() => settle(null), 1500);   // still running after a moment: it has started
  });
}
function stopAll() { for (const [, r] of running) { try { r.proc.kill(); } catch {} } running.clear(); }

module.exports = { can, wake, isRunning, screenLocked, findClaudeCode, codexExe, claudeExe, stopAll, running: () => [...running.keys()], NET };
