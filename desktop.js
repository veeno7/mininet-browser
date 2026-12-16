// MiniNet Browser — the whole laptop for AIs with a Full link: see the entire screen and use the mouse, keyboard
// and windows of any program (not just browser tabs). Pictures come from Electron's own screen capture; mouse and
// keyboard go through desktop-input.ps1 (Windows SendInput). The owner chose: on for Full links, no asking.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

let dir = null, child = null, buf = '', waiting = new Map(), nextId = 1, chain = Promise.resolve();
const MAX_W = 1366;   // pictures are at most this wide; clicks use the same pixels
function scriptPath() {
  const src = path.join(__dirname, 'desktop-input.ps1');
  if (!dir) return src;
  const out = path.join(dir, 'desktop-input.ps1');   // PowerShell cannot read inside the app package
  try { const b = fs.readFileSync(src); if (!fs.existsSync(out) || !fs.readFileSync(out).equals(b)) fs.writeFileSync(out, b); return out; } catch { return src; }
}
function start() {
  const ps = process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe';
  child = spawn(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath()], { windowsHide: true });
  buf = ''; child.stdout.setEncoding('utf8');
  child.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!l) continue; let r; try { r = JSON.parse(l); } catch { continue; } const w = waiting.get(r.id); if (w) { waiting.delete(r.id); clearTimeout(w.t); w.ok(r); } } });
  child.stderr.on('data', () => {}); child.on('error', () => {});
  const me = child; child.on('exit', () => { if (child === me) child = null; for (const [id, w] of waiting) { clearTimeout(w.t); w.no(new Error('the desktop helper stopped')); waiting.delete(id); } });
}
function ask(cmd, args = {}, ms = 30000) {
  if (process.platform !== 'win32') return Promise.reject(new Error('Desktop control works on Windows only.'));
  const run = () => new Promise((ok, no) => {
    if (!child) start();
    const id = nextId++;
    const t = setTimeout(() => { waiting.delete(id); try { child && child.kill(); } catch {} child = null; no(new Error('the desktop helper did not answer in time')); }, ms);
    waiting.set(id, { ok, no, t });
    child.stdin.write(JSON.stringify({ ...args, cmd, id }).replace(/[\u007f-￿]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '\n');
  });
  const p = chain.then(run, run); chain = p.catch(() => {}); return p;
}
async function must(cmd, args) { const r = await ask(cmd, args); if (!r.ok) throw new Error(r.error || cmd + ' failed'); return r; }
// screen pixels of the main display, and how many of them one picture pixel stands for
function geometry() {
  const { screen } = require('electron');
  const d = screen.getPrimaryDisplay(), pw = Math.round(d.size.width * d.scaleFactor), ph = Math.round(d.size.height * d.scaleFactor);
  const w = Math.min(MAX_W, pw); return { pw, ph, w, h: Math.round(ph * w / pw), f: pw / w };
}
const toScreen = (x, y) => { const g = geometry(); return { x: Math.round(Math.max(0, Math.min(g.w - 1, +x)) * g.f), y: Math.round(Math.max(0, Math.min(g.h - 1, +y)) * g.f) }; };
const XY = { x: { type: 'integer', description: 'x in desktop_screenshot picture pixels' }, y: { type: 'integer', description: 'y in desktop_screenshot picture pixels' } };
const NOTE = 'Positions are pixels of the last desktop_screenshot picture.';
const WIN = { window: { type: 'string', description: 'Part of the title or app name of the window this must go to (e.g. "Notepad"). It is brought to the front first. Strongly recommended: without it the input goes to whatever window is in front.' } };
async function target(a) {
  const want = String(a.window || '').toLowerCase(), hit = f => want && ((f.app || '') + ' ' + (f.title || '')).toLowerCase().includes(want);
  let f;
  for (let i = 0; want && i < 3; i++) { await must('focus', { title: a.window }); await new Promise(r => setTimeout(r, 250 + i * 250)); f = await must('front'); if (hit(f)) break; }
  if (want && !hit(f)) throw new Error(`Could not bring "${a.window}" to the front (${f.app || '?'}${f.title ? ' — ' + f.title : ''} is in front), so nothing was sent. Close that popup or try again.`);
  if (!f) f = await must('front'); return ' — went to ' + (f.app || '?') + (f.title ? ' (' + f.title + ')' : ''); }

function install(TOOLS, { text, audit = () => {} }) {
  const act = (name, what) => audit(name, what);
  Object.assign(TOOLS, {
    desktop_screenshot: {
      description: 'See the WHOLE laptop screen (every program, not only MiniNet tabs) as a picture. Use it before and after desktop_click/type to see what happened. ' + NOTE,
      schema: {}, level: 'full',
      run: async () => {
        const { desktopCapturer } = require('electron'); const g = geometry();
        const src = (await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: g.pw, height: g.ph } }))[0];
        if (!src) throw new Error('Could not see the screen.');
        let img = src.thumbnail; if (img.getSize().width !== g.w) img = img.resize({ width: g.w, quality: 'good' });
        return { content: [{ type: 'image', data: img.toJPEG(70).toString('base64'), mimeType: 'image/jpeg' }, { type: 'text', text: `Whole screen ${img.getSize().width}x${img.getSize().height}. Use these pixel positions with desktop_click / desktop_scroll.` }] };
      }
    },
    desktop_click: {
      description: 'Click anywhere on the laptop screen (any program). button: left (default), right or middle; double:true for a double-click. ' + NOTE,
      schema: { ...XY, ...WIN, button: { type: 'string', enum: ['left', 'right', 'middle'] }, double: { type: 'boolean' } }, required: ['x', 'y'], level: 'full', notReadOnly: true,
      run: async (a, client) => { const w = await target(a); const p = toScreen(a.x, a.y); await must('click', { ...p, button: a.button || 'left', double: !!a.double }); act(client, `desktop click ${a.x},${a.y}`); return text(`clicked ${a.button || 'left'}${a.double ? ' (double)' : ''} at ${a.x},${a.y} — take desktop_screenshot to see the result` + w); }
    },
    desktop_type: {
      description: 'Type text on the laptop. Give window so it goes to the right program, and click the field first with desktop_click. New lines press Enter.',
      schema: { text: { type: 'string' }, ...WIN }, required: ['text'], level: 'full', notReadOnly: true,
      run: async (a, client) => { const w = await target(a); await must('type', { text: String(a.text).slice(0, 5000) }); act(client, `desktop type (${String(a.text).length} characters)`); return text('typed' + w); }
    },
    desktop_key: {
      description: 'Press a key or shortcut on the laptop, e.g. "enter", "ctrl+s", "alt+tab", "win+d", "ctrl+shift+esc", "f5". repeat presses it several times.',
      schema: { keys: { type: 'string' }, repeat: { type: 'integer' }, ...WIN }, required: ['keys'], level: 'full', notReadOnly: true,
      run: async (a, client) => { const w = await target(a); await must('key', { keys: a.keys, repeat: a.repeat || 1 }); act(client, `desktop key ${a.keys}`); return text('pressed ' + a.keys + w); }
    },
    desktop_scroll: {
      description: 'Scroll the mouse wheel over a spot on the laptop screen. direction up or down, amount = notches (default 3). ' + NOTE,
      schema: { ...XY, ...WIN, direction: { type: 'string', enum: ['up', 'down'] }, amount: { type: 'integer' } }, required: ['x', 'y', 'direction'], level: 'full', notReadOnly: true,
      run: async a => { const w = await target(a); const p = toScreen(a.x, a.y); const n = Math.max(1, Math.min(30, +a.amount || 3)); await must('scroll', { ...p, amount: a.direction === 'down' ? -n : n }); return text(`scrolled ${a.direction} ${n}` + w); }
    },
    desktop_windows: {
      description: 'List the programs that have a window open on the laptop (app name and window title).',
      schema: {}, level: 'full',
      run: async () => text((await must('windows')).windows)
    },
    desktop_focus: {
      description: 'Bring a program\'s window to the front by part of its title or app name (e.g. "Gemini", "Notepad", "WhatsApp"); a minimised window is restored.',
      schema: { title: { type: 'string' } }, required: ['title'], level: 'full', notReadOnly: true,
      run: async (a, client) => { const r = await must('focus', { title: a.title }); act(client, `desktop focus ${r.title}`); return text(r); }
    },
    desktop_open: {
      description: 'Start a program on the laptop by name (e.g. "notepad", "calc", "CapCut", "WhatsApp" — Start-menu and desktop shortcuts are searched) or open a file/folder path.',
      schema: { app: { type: 'string' } }, required: ['app'], level: 'full', notReadOnly: true,
      run: async (a, client) => { const r = await must('open', { app: a.app }); act(client, `desktop open ${r.started}`); return text(`started ${r.started} — wait a moment, then desktop_screenshot`); }
    }
  });
}
function init(userData) { dir = userData; }
module.exports = { install, init };
