// Downloads that the owner and AIs can manage: pause, resume, cancel, retry, open/install, delete (to the Recycle Bin).
// main.js hands every DownloadItem to track(); agent.js and the Downloads panel call the rest.
const path = require('path');
const fs = require('fs');

const live = new Map();          // id -> { item, ses, url, startedAt }
let hooks = { downloadsDir: () => '', confirmRun: async () => false, changed: () => {}, removed: () => {}, trash: async () => {}, openPath: async () => '' };
function setHooks(h) { hooks = { ...hooks, ...h }; }

const RUNNABLE = /\.(exe|msi|msix|appx|bat|cmd|com|scr|pif|cpl|msc|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|lnk|url|reg|jar|iso|img|vhdx?|app|pkg|dmg|command|tool|workflow|sh|bash|zsh|run|appimage|deb|rpm)$/i;

function state(item) {
  try {
    const st = item.getState();                       // progressing | completed | cancelled | interrupted
    if (st === 'progressing' && item.isPaused()) return 'paused';
    return st;
  } catch { return 'gone'; }
}
function info(id) {
  const d = live.get(id); if (!d) return null;
  const it = d.item, received = safe(() => it.getReceivedBytes(), 0), total = safe(() => it.getTotalBytes(), 0);
  const st = state(it);
  return {
    id, file: path.basename(safe(() => it.getSavePath(), '') || safe(() => it.getFilename(), 'download')),
    path: safe(() => it.getSavePath(), ''), url: d.url, status: st,
    received, total, percent: total ? Math.round(received / total * 100) : null,
    can_resume: (st === 'paused' || st === 'interrupted') && safe(() => it.canResume(), false),
    started: new Date(d.startedAt).toISOString()
  };
}
function safe(f, dflt) { try { return f(); } catch { return dflt; } }

function track(id, item, ses) {
  live.set(id, { item, ses, url: safe(() => item.getURL(), ''), startedAt: Date.now() });
  // keep the 30 newest finished ones; running ones always stay
  const done = [...live.entries()].filter(([, d]) => !['progressing'].includes(safe(() => d.item.getState(), 'gone')));
  done.slice(0, Math.max(0, done.length - 30)).forEach(([k]) => live.delete(k));
}

function inDir(full) {
  const dir = hooks.downloadsDir();
  try { const d = fs.realpathSync(dir), r = fs.realpathSync(full); return r === d ? false : r.startsWith(d + path.sep); } catch { return false; }
}
// find a download by id, by file name, or by part of the file name (newest first)
function find(ref) {
  ref = String(ref || '').trim(); if (!ref) return null;
  if (live.has(ref)) return ref;
  const list = [...live.keys()].reverse().map(info).filter(Boolean);
  const low = ref.toLowerCase();
  const hit = list.find(x => x.file.toLowerCase() === low) || list.find(x => x.file.toLowerCase().includes(low));
  return hit ? hit.id : null;
}
function fileInFolder(ref) {
  const dir = hooks.downloadsDir();
  const name = path.basename(String(ref || ''));
  const full = path.resolve(dir, name);
  if (!name || !full.startsWith(path.resolve(dir) + path.sep)) throw new Error('Only files in the Downloads folder can be used.');
  if (fs.existsSync(full)) return full;
  // allow part of the name, newest first
  const low = name.toLowerCase();
  const cands = fs.readdirSync(dir).filter(n => n.toLowerCase().includes(low)).map(n => path.join(dir, n))
    .filter(p => { try { return fs.statSync(p).isFile(); } catch { return false; } })
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (!cands.length) throw new Error(`No file called "${name}" in the Downloads folder. Use manage_download with action "list" to see what is there.`);
  return cands[0];
}

function list() {
  const active = [...live.keys()].reverse().map(info).filter(Boolean);
  const dir = hooks.downloadsDir();
  let files = [];
  try {
    files = fs.readdirSync(dir).map(n => { try { const st = fs.statSync(path.join(dir, n)); return st.isFile() ? { file: n, size_kb: Math.round(st.size / 1024), modified: st.mtime.toISOString() } : null; } catch { return null; } })
      .filter(Boolean).sort((a, b) => b.modified.localeCompare(a.modified)).slice(0, 40);
  } catch {}
  return { downloads: active, files_in_downloads_folder: files };
}

async function control(ref, action, who = 'you') {
  action = String(action || '').toLowerCase();
  if (action === 'list') return list();
  if (action === 'delete') return remove(ref, who);
  if (action === 'open' || action === 'install' || action === 'run') return open(ref, who);
  const id = find(ref);
  if (!id) throw new Error(`No download matches "${ref}". Use action "list" to see the downloads and their ids.`);
  const d = live.get(id), it = d.item, st = state(it);
  if (action === 'pause') {
    if (st === 'paused') return { ...info(id), note: 'already paused' };
    if (st !== 'progressing') throw new Error(`Can't pause: this download is ${st}.`);
    it.pause();
  } else if (action === 'resume') {
    if (st === 'progressing') return { ...info(id), note: 'already downloading' };
    if ((st === 'paused' || st === 'interrupted') && safe(() => it.canResume(), false)) it.resume();
    else if (st === 'paused') it.resume();
    else return retry(id, who);
  } else if (action === 'cancel') {
    if (!['progressing', 'paused', 'interrupted'].includes(st)) throw new Error(`Can't cancel: this download is already ${st}.`);
    it.cancel();
  } else if (action === 'retry') {
    return retry(id, who);
  } else throw new Error('Unknown action. Use list, pause, resume, cancel, retry, open (install/run), or delete.');
  await new Promise(r => setTimeout(r, 300));
  hooks.changed(id);
  return info(id);
}

function retry(id, who) {
  const d = live.get(id);
  if (!d || !d.url || !/^https?:/i.test(d.url)) throw new Error('This download has no web address to start again from.');
  try { if (['progressing', 'paused'].includes(state(d.item))) d.item.cancel(); } catch {}
  d.ses.downloadURL(d.url);
  return { restarted: info(id).file, url: d.url, note: 'Started again from the beginning — it shows up as a new download.' };
}

async function remove(ref, who) {
  // a running download is cancelled first; the file goes to the Recycle Bin, so the owner can always get it back
  const id = find(ref);
  if (id) {
    const it = live.get(id).item, st = state(it);
    if (['progressing', 'paused'].includes(st)) { it.cancel(); await new Promise(r => setTimeout(r, 400)); }
  }
  let full = id ? live.get(id).item.getSavePath() : null;
  if (!full || !fs.existsSync(full)) {
    if (id) { live.delete(id); hooks.removed({ id, path: full }); return { deleted: path.basename(full || ref), note: 'The download was stopped; no file was left on disk.' }; }
    full = fileInFolder(ref);
  }
  if (!inDir(full)) throw new Error('Only files in the Downloads folder can be deleted.');
  await hooks.trash(full);
  if (id) live.delete(id);
  hooks.removed({ id, path: full });
  return { deleted: path.basename(full), moved_to: 'Recycle Bin (the owner can restore it from there)' };
}

async function open(ref, who) {
  const id = find(ref);
  let full = id ? safe(() => live.get(id).item.getSavePath(), null) : null;
  if (id && state(live.get(id).item) !== 'completed') throw new Error(`"${path.basename(full || ref)}" hasn't finished downloading yet.`);
  if (!full || !fs.existsSync(full)) full = fileInFolder(ref);
  if (!inDir(full)) throw new Error('Only files in the Downloads folder can be opened.');
  const runnable = RUNNABLE.test(full);
  if (runnable) {
    const ok = await hooks.confirmRun(full, who);
    if (!ok) return { opened: false, file: path.basename(full), note: 'The owner said no (or didn\'t answer) — the program was not started.' };
  }
  const err = await hooks.openPath(full);
  if (err) throw new Error('Windows could not open it: ' + err);
  return { opened: true, file: path.basename(full), note: runnable ? 'The owner approved it; the installer/program is running now — it may show its own setup window.' : 'Opened with its normal app.' };
}

module.exports = { setHooks, track, info, list, control, find, RUNNABLE, _live: live };
