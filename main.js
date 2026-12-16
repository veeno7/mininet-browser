// MiniNet Browser — main process
const { app, BrowserWindow, session, ipcMain, Menu, shell, clipboard, dialog, safeStorage, webContents, powerMonitor, powerSaveBlocker, Tray, net } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');

// Windows stops drawing a window that another window (Gemini, Claude, Codex…) fully covers ("occlusion"). Then
// screenshot, read_screen and mission pictures time out while the owner chats with an AI on top of MiniNet.
// MiniNet keeps drawing its tabs even when it is covered, so an AI can always see the page.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

/* ---------------- one data folder, however MiniNet is started ----------------
   Windows gives programs started from inside a Store-packaged app (such as the Claude desktop app) a private copy
   of AppData. So MiniNet started from there and MiniNet started by Windows at sign-in saw two different sets of
   settings: the sign-in copy had no always-on link, other AI tokens and an older WhatsApp login. A folder in the
   home folder, outside AppData, is the same for every way of starting, so MiniNet keeps everything there.
   The first time, the newest old data is copied in (the old folders are left as they were). */
const DATA = useOwnDataDir();
function useOwnDataDir() {
  if (process.platform !== 'win32') return { dir: null, notes: [] };
  const dir = process.env.MININET_DATA || path.join(os.homedir(), 'MiniNet Browser Data');
  const notes = [];
  // a separate data folder (MININET_DATA: tests, a second profile) is a world of its own: it never takes the owner's
  // old data in, and never writes its settings over the owner's copies (see syncOld)
  const own = !process.env.MININET_DATA;
  try {
    if (own && !fs.existsSync(path.join(dir, 'Local State'))) {
      const src = pickOldDataDir(notes);
      if (src) { copyDataDir(src, dir); notes.push('copied MiniNet data from ' + src); }
    }
    fs.mkdirSync(dir, { recursive: true });
    app.setPath('userData', dir);
    return { dir, notes, own };
  } catch (e) { notes.push('could not use ' + dir + ' (' + e.message + ') — using the old AppData folder'); return { dir: null, notes }; }
}
// every old MiniNet data folder: the normal AppData one plus private copies made for packaged apps
function oldDataDirs() {
  const out = [];
  try { out.push(path.join(app.getPath('appData'), 'MiniNet Browser')); } catch {}
  const pk = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Packages');
  try { for (const p of fs.readdirSync(pk)) out.push(path.join(pk, p, 'LocalCache', 'Roaming', 'MiniNet Browser')); } catch {}
  return out.filter(d => { try { return fs.existsSync(path.join(d, 'Local State')); } catch { return false; } });
}
// the copy that has the always-on link set up wins (newest link setup first); only then the one opened most recently.
// (Every start touches "Local State", so a copy that was merely opened at sign-in must not beat the real one.)
function pickOldDataDir(notes) {
  const mt = f => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
  const key = d => [fs.existsSync(path.join(d, 'relay-key.bin')) ? 1 : 0, Math.max(mt(path.join(d, 'relay-key.bin')), mt(path.join(d, 'tunnel.json'))), mt(path.join(d, 'Local State'))];
  const c = oldDataDirs().sort((a, b) => { const x = key(a), y = key(b); return (y[0] - x[0]) || (y[1] - x[1]) || (y[2] - x[2]); });
  if (c.length > 1) notes.push('old data folders found: ' + c.join(' | '));
  notes.from = c[0] || null;
  return c[0] || null;
}
function copyDataDir(src, dst) {
  const SKIP_COPY = new Set(['lockfile', 'SingletonLock', 'SingletonCookie', 'SingletonSocket', 'Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GrShaderCache', 'ShaderCache', 'Crashpad']);
  const tmp = dst + '.copying';
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  fs.cpSync(src, tmp, { recursive: true, force: true, filter: s => !SKIP_COPY.has(path.basename(s)) });
  if (fs.existsSync(dst)) fs.renameSync(dst, dst + '.unused-' + Date.now());   // a half-made folder from before: keep it aside
  fs.renameSync(tmp, dst);
}

// catch and log anything that goes wrong from the very first line (even while loading the rest of MiniNet)
process.on('uncaughtException', e => startLog('ERROR ' + (e && e.stack || e)));
process.on('unhandledRejection', e => startLog('ERROR (promise) ' + (e && e.stack || e)));
const FROM_LOGIN = process.argv.includes('--from-login') || process.argv.includes('--from-watchdog');
startLog('launch' + (FROM_LOGIN ? ' (Windows sign-in)' : '') + ' pid ' + process.pid + ' data ' + (DATA.dir || 'AppData'));
for (const n of DATA.notes) startLog(n);
const agent = require('./agent');
const ext = require('./extensions');

const PARTITION = 'persist:main';
let win = null;
const state = { adblock: true, datasaver: false };

/* ---------------- ad blocking ---------------- */
const AD_HOSTS = [
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'google-analytics.com',
  'adservice.google.com', 'adnxs.com', 'taboola.com', 'outbrain.com', 'criteo.com', 'criteo.net',
  'scorecardresearch.com', 'quantserve.com', 'adsrvr.org', 'pubmatic.com', 'rubiconproject.com',
  'openx.net', 'moatads.com', 'amazon-adsystem.com', 'casalemedia.com', 'smartadserver.com',
  'zedo.com', 'popads.net', 'propellerads.com', 'mgid.com', 'revcontent.com', 'hotjar.com'
];
function isAd(url) {
  try { const h = new URL(url).hostname; return AD_HOSTS.some(d => h === d || h.endsWith('.' + d)); }
  catch { return false; }
}

// every start and stop is written to startup.log, so a start that silently fails (e.g. at Windows sign-in) can be traced
// A second copy (a link opened from another app, Windows sign-in, the watchdog) must stop RIGHT HERE: app.quit() is
// not immediate, so the copy used to carry on starting up - AI control, away mode and its own watchdog - and when it
// closed, that watchdog thought MiniNet had crashed and started yet another copy, every ~17 s (the window flashed).
const GOT_LOCK = app.requestSingleInstanceLock();
if (!GOT_LOCK) { startLog('MiniNet is already running — this copy closes and shows that one'); app.exit(0); }
app.on('will-quit', () => startLog('quitting'));
app.on('child-process-gone', (e, d) => { if (d.reason !== 'clean-exit') startLog('helper process stopped: ' + d.type + ' ' + d.reason + (d.exitCode ? ' ' + d.exitCode : '')); });
app.on('render-process-gone', (e, wc, d) => { let u = ''; try { u = new URL(wc.getURL()).hostname; } catch {} startLog('page stopped: ' + d.reason + ' ' + u);
  if (win && !win.isDestroyed() && wc === win.webContents && d.reason !== 'clean-exit') setTimeout(() => { try { startLog('reloading MiniNet\'s window'); win.webContents.reload(); } catch {} }, 1500); });
app.on('second-instance', (e, argv) => {
  if (argv.includes('--codex')) { openCodexWindow(); return; }   // the "MiniNet Codex" desktop icon
  if (!win) return;
  if (argv.includes('--from-login') || argv.includes('--from-watchdog')) return;   // Windows sign-in while MiniNet already runs: nothing to show
  if (!win.isVisible()) win.show();
  if (win.isMinimized()) win.restore();
  win.focus();
  const url = argv.find(a => /^https?:\/\//.test(a));
  if (url && handOffAppSignIn(url)) return;
  if (url) win.webContents.send('open-tab', url);
});

/* ---------------- Google sign-in for desktop apps (Antigravity, Gemini CLI, gcloud, Codex...) ----------------
   A desktop app that signs in with Google opens its sign-in page in the default browser (MiniNet) and waits for the
   answer on its own address on this laptop (http://localhost:PORT/...). Google will not finish such a sign-in inside
   an app built like MiniNet: it asks for the password, which it refuses in a tab, and MiniNet's Google window gets
   "Your browser is not supported" for app sign-ins (measured 2026-12-13 with Antigravity, every browser identity).
   So MiniNet hands exactly these sign-ins to the laptop's Chrome (or Edge); the answer goes straight back to the app.
   Everything else, including websites' "Sign in with Google", stays in MiniNet. */
function isAppGoogleSignIn(u) {
  try {
    const x = new URL(u);
    if (x.hostname !== 'accounts.google.com' || !/^\/(o\/oauth2\/|signin\/oauth)/i.test(x.pathname)) return false;
    const r = new URL(x.searchParams.get('redirect_uri') || '');
    return r.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(r.hostname);
  } catch { return false; }
}
function systemBrowserExe() {
  const pf = process.env.ProgramFiles || 'C:\\Program Files', pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', la = process.env.LOCALAPPDATA || '';
  const list = [pf + '\\Google\\Chrome\\Application\\chrome.exe', pf86 + '\\Google\\Chrome\\Application\\chrome.exe', la + '\\Google\\Chrome\\Application\\chrome.exe',
    pf86 + '\\Microsoft\\Edge\\Application\\msedge.exe', pf + '\\Microsoft\\Edge\\Application\\msedge.exe'];
  return list.find(p => { try { return p && fs.existsSync(p); } catch { return false; } }) || '';
}
function handOffAppSignIn(u) {
  if (!isAppGoogleSignIn(u)) return false;
  const exe = systemBrowserExe();
  if (!exe) { startLog('app Google sign-in: no Chrome or Edge found, opening it in MiniNet'); return false; }
  try {
    require('child_process').spawn(exe, ['--new-window', u], { detached: true, stdio: 'ignore' }).unref();
    let app_ = '?'; try { app_ = new URL(new URL(u).searchParams.get('redirect_uri')).host; } catch {}
    startLog('app Google sign-in for ' + app_ + ' handed to ' + path.basename(exe) + ' (Google does not finish app sign-ins inside MiniNet)');
    return true;
  } catch (e) { startLog('ERROR app Google sign-in hand-off ' + e.message); return false; }
}

/* ---------------- shell request/response (used by the AI engine) ---------------- */
let reqSeq = 0;
const pending = new Map();
function shellReq(op, args = {}, timeout = 30000) {
  return new Promise((resolve, reject) => {
    if (!win) return reject(new Error('Browser window is closed'));
    const id = ++reqSeq;
    const t = setTimeout(() => { pending.delete(id); win && win.webContents.send('agent-req-cancel', { id }); reject(new Error(op === 'approve' || op === 'ask' ? 'The owner did not respond in time.' : 'Browser did not respond')); }, timeout);
    pending.set(id, { resolve, reject, t });
    win.webContents.send('agent-req', { id, op, args });
    if ((op === 'approve' || op === 'ask') && win) { if (win.isMinimized()) win.restore(); win.flashFrame(true); }
  });
}
ipcMain.on('agent-res', (e, { id, ok, result, error }) => {
  const p = pending.get(id); if (!p) return;
  clearTimeout(p.t); pending.delete(id);
  ok ? p.resolve(result) : p.reject(new Error(error || 'failed'));
});

/* ---------------- downloads: never overwrite a file, ask before running a program ---------------- */
const reservedDownloads = new Set();
function uniqueDownloadPath(name) {
  const dir = app.getPath('downloads');
  const safe = path.basename(String(name || 'download')).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') || 'download';
  const ext = path.extname(safe), stem = safe.slice(0, safe.length - ext.length);
  let p = path.join(dir, safe);
  for (let n = 1; fs.existsSync(p) || reservedDownloads.has(p); n++) p = path.join(dir, `${stem} (${n})${ext}`);
  reservedDownloads.add(p);
  return p;
}
const RUNNABLE = /\.(exe|msi|msix|appx|bat|cmd|com|scr|pif|cpl|msc|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|lnk|url|reg|jar|iso|img|vhdx?|app|pkg|dmg|command|tool|workflow|sh|bash|zsh|run|appimage|deb|rpm)$/i;
const dlm = require('./downloads');
const dlSend = new Map();   // download id -> re-send its state to the Downloads panel
async function confirmRunFile(p, who) {
  const r = await dialog.showMessageBox(win || undefined, { type: 'warning', buttons: ['Cancel', 'Run it'], defaultId: 0, cancelId: 0, noLink: true,
    title: 'Run this file?', message: `${who && who !== 'you' ? who + ' wants to run' : 'Run'} "${path.basename(p)}"?`, detail: 'It is a program or installer and can change your computer. Only run it if you trust where it came from.' });
  return r.response === 1;
}
dlm.setHooks({
  downloadsDir: () => app.getPath('downloads'),
  confirmRun: async (p, who) => { if (win) { if (win.isMinimized()) win.restore(); win.flashFrame(true); } return confirmRunFile(p, who); },
  openPath: p => shell.openPath(p),
  trash: p => shell.trashItem(p),
  changed: id => { const f = dlSend.get(id); if (f) f(); },
  removed: r => { if (r.id) dlSend.delete(r.id); if (win) win.webContents.send('download-removed', r); }
});
function inDownloads(p) {
  try { const d = fs.realpathSync(app.getPath('downloads')); const r = fs.realpathSync(String(p)); return r === d || r.startsWith(d + path.sep); } catch { return false; }
}

/* ---------------- site permissions (camera, microphone, location, notifications, clipboard) ---------------- */
const PERM_NAMES = { camera: 'your camera', microphone: 'your microphone', location: 'your location', notifications: 'to show notifications', clipboard: 'to read what you copied (clipboard)' };
function permKinds(perm, mediaTypes) {
  if (perm === 'media') { const m = mediaTypes && mediaTypes.length ? mediaTypes : ['video', 'audio']; return [...new Set(m.map(t => t === 'video' ? 'camera' : t === 'audio' ? 'microphone' : null).filter(Boolean))]; }
  return { geolocation: ['location'], notifications: ['notifications'], 'clipboard-read': ['clipboard'] }[perm] || [];
}
function permOrigin(u) {
  const s = String(u || '');
  if (s.startsWith(require('url').pathToFileURL(__dirname).href + '/')) return 'mininet';
  try { const o = new URL(s).origin; return o && o !== 'null' ? o : 'unknown'; } catch { return 'unknown'; }
}
function sitePermsFile() { return path.join(app.getPath('userData'), 'site-permissions.json'); }
let sitePermsCache = null;
function sitePerms() { if (!sitePermsCache) { try { sitePermsCache = JSON.parse(fs.readFileSync(sitePermsFile(), 'utf8')); } catch { sitePermsCache = {}; } } return sitePermsCache; }
function saveSitePerms(p) { sitePermsCache = p; try { fs.writeFileSync(sitePermsFile(), JSON.stringify(p, null, 1)); } catch {} }
const permAsks = new Map();   // one card per site + permission, even if the page asks many times
function askPermission(origin, kinds) {
  const key = origin + '|' + kinds.join(',');
  if (permAsks.has(key)) return permAsks.get(key);
  const host = (() => { try { return new URL(origin).host; } catch { return origin; } })();
  const p = shellReq('permission', { host, origin, what: kinds.map(k => PERM_NAMES[k] || k) }, 2 * 60 * 1000)
    .then(r => { const allow = !!(r && r.allow); if (r && r.remember !== false) { const s = { ...sitePerms() }; for (const k of kinds) s[origin + '|' + k] = allow ? 'allow' : 'block'; saveSitePerms(s); } return allow; })
    .catch(() => false)
    .finally(() => permAsks.delete(key));
  permAsks.set(key, p);
  return p;
}
ipcMain.handle('site-perms', (e, op, a = {}) => {
  if (op === 'list') return Object.entries(sitePerms()).map(([k, v]) => { const i = k.lastIndexOf('|'); return { origin: k.slice(0, i), kind: k.slice(i + 1), name: PERM_NAMES[k.slice(i + 1)] || k.slice(i + 1), value: v }; });
  if (op === 'forget') { const s = { ...sitePerms() }; delete s[String(a.origin) + '|' + String(a.kind)]; saveSitePerms(s); return true; }
  if (op === 'forget-all') { saveSitePerms({}); return true; }
  return null;
});

/* ---------------- sessions ---------------- */
function setupSession() {
  const ses = session.fromPartition(PARTITION);
  // a plain Chrome user agent: some sites (WhatsApp Web, banks) refuse browsers whose name they don't know
  const plat = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
  const ua = `Mozilla/5.0 (${plat}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
  ses.setUserAgent(ua);
  app.userAgentFallback = ua;
  // our own alert/confirm/prompt in every page frame (so pop-ups never freeze the page or an AI)
  const pre = path.join(__dirname, 'page-preload.js');
  try { if (ses.registerPreloadScript) ses.registerPreloadScript({ type: 'frame', id: 'mn-dialogs', filePath: pre }); else ses.setPreloads([pre]); } catch (e) { console.error('preload', e); }

  // Local files: tabs, frames and pop-ups can only load MiniNet's own pages and the Downloads folder.
  // Everything else on the disk (documents, keys, MiniNet's own settings) can't be opened, whoever asks — a page,
  // an AI tool, a redirect or an embedded frame. (Checked on the real path, so shortcuts/symlinks can't sneak out.)
  try {
    const real = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
    const roots = () => [real(__dirname), real(app.getPath('downloads'))];
    ses.protocol.handle('file', req => {
      let p; try { p = real(require('url').fileURLToPath(req.url)); } catch { return new Response('Not found', { status: 404 }); }
      if (!roots().some(d => p === d || p.startsWith(d + path.sep))) {
        startLog('blocked a local file: ' + p);
        return new Response('<!doctype html><meta charset="utf-8"><body style="font-family:system-ui;background:#0c0822;color:#f3efff;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center"><div><div style="font-size:56px">🔒</div><h2>This file is private</h2><p style="color:#a69fcc">MiniNet tabs can only open files in your Downloads folder.</p></div>', { status: 403, headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
      return net.fetch(req.url, { bypassCustomProtocolHandlers: true });
    });
  } catch (e) { startLog('ERROR file guard ' + e.message); }

  // background requests each tab is still waiting on (so "page settled" and clicks wait for a form's answer)
  try { require('./net-watch').install(ses); } catch (e) { startLog('ERROR net watch ' + e.message); }
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (d, cb) => {
    if (d.resourceType === 'xhr') require('./net-watch').start(d);
    if (state.adblock && d.resourceType !== 'mainFrame' && isAd(d.url)) {
      win && win.webContents.send('blocked', 'ad'); return cb({ cancel: true });
    }
    if (state.datasaver && (d.resourceType === 'image' || d.resourceType === 'media')) {
      win && win.webContents.send('blocked', 'data'); return cb({ cancel: true });
    }
    cb({});
  });

  // Harmless permissions are allowed; camera, microphone, location, notifications and reading the clipboard are asked
  // once per site (the owner presses Allow or Block, and the choice is remembered — change it in Settings).
  const FREE = ['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'speaker-selection'];
  ses.setPermissionRequestHandler((wc, perm, cb, details = {}) => {
    if (FREE.includes(perm)) return cb(true);
    const kinds = permKinds(perm, details.mediaTypes);
    if (!kinds.length) return cb(false);
    const origin = permOrigin(details.requestingUrl || (wc && wc.getURL()));
    if (origin === 'mininet') return cb(true);   // MiniNet's own pages
    const saved = kinds.map(k => sitePerms()[origin + '|' + k]);
    if (saved.every(v => v === 'allow')) return cb(true);
    if (saved.some(v => v === 'block')) return cb(false);
    askPermission(origin, kinds).then(cb, () => cb(false));
  });
  ses.setPermissionCheckHandler((wc, perm, requestingOrigin, details = {}) => {
    if (FREE.includes(perm) || perm === 'clipboard-write' || perm === 'background-sync') return true;
    const kinds = permKinds(perm, details.mediaType ? [details.mediaType] : undefined);
    if (!kinds.length) return false;
    const origin = permOrigin(requestingOrigin || (details && details.requestingUrl) || (wc && wc.getURL()));
    if (origin === 'mininet') return true;
    return kinds.every(k => sitePerms()[origin + '|' + k] === 'allow');
  });
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(['media', 'clipboard-sanitized-write', 'speaker-selection'].includes(perm)));

  ses.on('will-download', (e, item) => {
    const id = Date.now() + Math.random().toString(36).slice(2, 6);
    item.setSavePath(uniqueDownloadPath(item.getFilename()));
    item.once('done', () => reservedDownloads.delete(item.getSavePath()));
    dlm.track(id, item, ses);
    const send = (status) => win && win.webContents.send('download', {
      id, name: path.basename(item.getSavePath()), path: item.getSavePath(), url: item.getURL(),
      received: item.getReceivedBytes(), total: item.getTotalBytes(),
      status: status === 'progressing' && item.isPaused() ? 'paused' : status, canResume: item.canResume()
    });
    dlSend.set(id, () => { try { send(item.getState()); } catch {} });
    send('progressing');
    item.on('updated', (ev, st) => send(st === 'interrupted' ? 'interrupted' : 'progressing'));
    item.once('done', (ev, st) => send(st));
  });
}

// windows must fit the screen (laptops with display scaling have a small work area, e.g. 1536×824)
function fitSize(w, h) { const wa = require('electron').screen.getPrimaryDisplay().workAreaSize; return { width: Math.min(w, wa.width - 20), height: Math.min(h, wa.height - 20) }; }
let tray = null, quitting = false, toldTray = false;
app.on('before-quit', () => { quitting = true; });
function showWin() { if (!win) return; if (!win.isVisible()) win.show(); if (win.isMinimized()) win.restore(); win.focus(); }
function makeTray() {
  if (tray) return tray;
  try {
    const { nativeImage } = require('electron');
    let img = nativeImage.createFromPath(path.join(__dirname, 'icon.ico'));
    if (img.isEmpty()) img = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
    if (img.isEmpty()) throw new Error('no icon image');
    tray = new Tray(img);
    tray.setToolTip('MiniNet Browser — running (WhatsApp and the AI link stay connected)');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open MiniNet', click: showWin },
      { type: 'separator' },
      { label: 'Quit MiniNet (WhatsApp and the AI link stop)', click: () => { quitting = true; app.quit(); } }
    ]));
    tray.on('click', showWin);
  } catch (e) { startLog('tray icon failed: ' + e.message); }
  return tray;
}
function createWindow() {
  const sz = fitSize(1300, 840);
  win = new BrowserWindow({
    width: sz.width, height: sz.height, center: true, minWidth: 460, minHeight: 420,
    backgroundColor: '#120d33', title: 'MiniNet Browser',
    icon: path.join(__dirname, 'icon.ico'),
    frame: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), webviewTag: true, contextIsolation: true, nodeIntegration: false }
  });
  Menu.setApplicationMenu(null);
  // Windows is restarting or shutting down (updates!): write sign-ins and site storage to disk first, so WhatsApp
  // and other logins survive instead of coming back with a "database error"
  // the X button keeps MiniNet running by the clock, so WhatsApp and the AI link stay connected; Quit is in the tray menu
  win.on('close', e => {
    if (quitting) return;
    e.preventDefault();
    if (!makeTray()) { win.minimize(); startLog('window closed — no tray icon, so minimised instead'); return; }   // never hide it with no way back
    win.hide();
    startLog('window closed — still running by the clock');
    if (!toldTray) { toldTray = true; try { tray.displayBalloon({ title: 'MiniNet is still running', content: 'WhatsApp and your AI link stay connected. To close it fully, right-click the MiniNet icon by the clock → Quit.', iconType: 'info' }); } catch {} }
  });
  if (FROM_LOGIN) win.once('ready-to-show', () => win.minimize());   // started by Windows: wait quietly in the taskbar
  win.on('session-end', () => { quitting = true; startLog('Windows is ending the session — saving'); try { const s = session.fromPartition(PARTITION); s.flushStorageData(); s.cookies.flushStore().catch(() => {}); } catch {} saveSessionCookies().catch(() => {}); });
  // right-click menu in the browser's own boxes (address bar, settings, AI control): cut / copy / paste
  win.webContents.on('context-menu', (ev, p) => {
    const t = [];
    if (p.isEditable) t.push({ label: 'Cut', role: 'cut', enabled: p.editFlags.canCut }, { label: 'Copy', role: 'copy', enabled: p.editFlags.canCopy }, { label: 'Paste', role: 'paste' }, { type: 'separator' }, { label: 'Select all', role: 'selectAll' });
    else if (p.selectionText) t.push({ label: 'Copy', role: 'copy' });
    if (t.length) Menu.buildFromTemplate(t).popup({ window: win });
  });
  win.loadFile(path.join(__dirname, 'shell.html'));
  win.on('maximize', () => win.webContents.send('win-state', 'max'));
  win.on('unmaximize', () => win.webContents.send('win-state', 'normal'));
  win.on('enter-full-screen', () => win.webContents.send('win-state', 'full'));
  win.on('leave-full-screen', () => win.webContents.send('win-state', win.isMaximized() ? 'max' : 'normal'));
  win.on('closed', () => { win = null; });
  // The browser's own UI can never be navigated away or opened in new windows
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

/* ---------------- sign-in pop-up windows (AIs can see and click them as tabs 1001, 1002 …) ---------------- */
const popups = new Map(); let popupSeq = 1000;
function registerPopup(pw) {
  const id = ++popupSeq; popups.set(id, pw);
  try { pw.setMenu(null); } catch {}
  pw.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  guardGoogleSignIn(pw.webContents);
  pw.on('closed', () => popups.delete(id));
  win && win.webContents.send('agent-event', { type: 'popup', id });
}
// "Sign in with Google" on another site (GitHub, Render, CapCut…): the site sends the page to Google's authorize
// address first. MiniNet remembers it, so after the password is typed in the clean window the site's sign-in can be
// started again in the same tab / pop-up — now already signed in to Google, it just goes through (account chooser).
const googleAuthStart = new Map();   // webContents id -> Google authorize URL that started the current sign-in
const GOOGLE_AUTHORIZE = /^https:\/\/accounts\.google\.com\/(o\/oauth2\/|signin\/oauth(?!\/.*consent)|AccountChooser|gsi\/select)/i;
// The Google account the owner just clicked on Google's "Choose an account" page: the row under the mouse or with the
// keyboard focus. Read from the page that is still showing (the frame's own call, which runs at once — the tab's call
// waits for the next page to finish loading, by which time the row is gone). Reads only, never changes the page.
function pickedGoogleAccount(wc) {
  const code = `(function(){ var a = document.activeElement; a = a && a.closest ? a.closest('[data-identifier]') : null;
    if (!a) a = document.querySelector('[data-identifier]:hover') || (document.querySelector('[data-identifier] :hover') || {closest: function(){ return null; }}).closest('[data-identifier]');
    return a ? a.getAttribute('data-identifier') : ''; })()`;
  let run; try { run = wc.mainFrame.executeJavaScript(code, false); } catch { run = Promise.resolve(''); }
  return Promise.race([Promise.resolve(run).catch(() => ''), new Promise(r => setTimeout(() => r(''), 800))])
    .then(h => /^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(String(h || '')) ? String(h) : '');
}
const GOOGLE_CHOOSER = /^https:\/\/accounts\.google\.com\/([^?#]*\/)?(accountchooser|AccountChooser)/i;
const googlePicked = new Map();   // webContents id -> { at, h: the account the owner chose on Google's account page }
// the page helper (page-preload.js) reports the account row the owner clicked on Google's "Choose an account" page
ipcMain.on('mn-google-picked', (e, id) => {
  try {
    const wc = e.sender; if (!wc || wc.isDestroyed() || e.senderFrame !== wc.mainFrame) return;
    if (!GOOGLE_CHOOSER.test(wc.getURL()) && !/^https:\/\/accounts\.google\.com\//i.test(wc.getURL())) return;
    if (typeof id !== 'string' || !/^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(id) || id.length > 200) return;
    googlePicked.set(wc.id, { at: Date.now(), h: id });
  } catch {}
});
function guardGoogleSignIn(wc) {
  // Typing a Google email or password happens in the clean sign-in window (Google refuses it inside a tab or pop-up)
  wc.on('did-start-navigation', (ev, posUrl, inPlace, posMain) => {
    const url = ev.url || posUrl, isMain = ev.isMainFrame != null ? ev.isMainFrame : posMain;
    if (!isMain || ev.isSameDocument || inPlace) return;
    // leaving Google's "Choose an account" page: note which account row was clicked NOW, while that page is still
    // the one showing (Google often goes through another page before it needs the sign-in window)
    if (GOOGLE_CHOOSER.test(wc.getURL())) pickedGoogleAccount(wc).then(h => { if (h) googlePicked.set(wc.id, { at: Date.now(), h }); });
    if (GOOGLE_AUTHORIZE.test(url)) { googleAuthStart.set(wc.id, url); return; }
    if (!needsCleanGoogleSignIn(url)) return;
    toCleanWindow(url);
  });
  // the page is on its way to a Google page where an email or password must be typed: show a note in the tab and
  // open the clean sign-in window instead
  function toCleanWindow(url) {
    const remembered = googlePicked.get(wc.id);
    const picked = remembered && Date.now() - remembered.at < 180000 ? Promise.resolve(remembered.h) : pickedGoogleAccount(wc);
    // never change the page inside this event (Electron crashes): do it right after
    setImmediate(async () => {
      if (wc.isDestroyed()) return;
      // which Google account the owner picked (the address in Google's own link, or the account row just clicked on
      // the "Choose an account" page that is still showing), so the sign-in window can fill the email in for them
      let hint = '';
      try { const q = new URL(url).searchParams; hint = q.get('Email') || q.get('login_hint') || q.get('identifier') || ''; } catch {}
      if (!hint) { try { hint = new URL(googleAuthStart.get(wc.id) || 'x:').searchParams.get('login_hint') || ''; } catch {} }
      if (!hint) hint = await picked;
      if (!/^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(String(hint || ''))) hint = '';
      if (wc.isDestroyed()) return;
      try { wc.stop(); } catch {}
      // a plain note in the tab (going back could land on another sign-in page and loop)
      const note = hint
        ? `<h2>Carry on in the Google window</h2><p>Google wants to confirm it is you, so MiniNet opened its Google window for <b>${hint.replace(/[<>&"]/g, '')}</b>. Finish there (Google may ask you to Allow, or for your password). This page carries on with the sign-in by itself.</p>`
        : '<h2>Carry on in the Google window</h2><p>MiniNet opened its Google window for this sign-in. Choose your account there (Google may ask for your password). This page carries on with the sign-in by itself.</p>';
      wc.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<title>Google sign-in</title><body style="font:16px system-ui;padding:40px;color:#333">' + note + '</body>')).catch(() => {});
      openGoogleSignIn(url, wc, hint).catch(e => startLog('ERROR Google sign-in window ' + e.message));
    });
  }
  // Many websites reach Google's authorize address through their own server redirect (notrack.ai: /api/oauth.php ->
  // 302 -> accounts.google.com/o/oauth2/v2/auth). A redirect is not a new navigation, so did-start-navigation never
  // sees it. Without this the sign-in window could not run the website's sign-in: after the password it reloaded the
  // website, which went back to Google, which asked for the password again — round and round.
  wc.on('did-redirect-navigation', (ev, posUrl, inPlace, posMain) => {
    const url = ev.url || posUrl, isMain = ev.isMainFrame != null ? ev.isMainFrame : posMain;
    if (!isMain) return;
    if (GOOGLE_AUTHORIZE.test(url)) { googleAuthStart.set(wc.id, url); return; }
    // Google can also answer its authorize address with a redirect straight to its password page: that page must
    // open in the clean window too (in a tab Google refuses the password or asks again and again)
    if (needsCleanGoogleSignIn(url)) toCleanWindow(url);
  });
  // once the tab is back on an ordinary website, an old Google sign-in start must not be reused by a later sign-in
  wc.on('did-navigate', (ev, u) => {
    try { const x = new URL(u); if (/^https?:$/.test(x.protocol) && !/(^|\.)(google\.com|youtube\.com)$/i.test(x.hostname)) googleAuthStart.delete(wc.id); } catch {}
  });
  wc.once('destroyed', () => { googleAuthStart.delete(wc.id); googlePicked.delete(wc.id); });
}
// where to send the tab / pop-up once the owner is signed in to Google in the clean window
function afterGoogleSignIn(fromUrl, fromWc) {
  const start = googleAuthStart.get(fromWc.id);
  if (start) return start;                                           // the site's own sign-in, started again
  try {
    const c = new URL(fromUrl).searchParams.get('continue');
    if (c && /^https:\/\//i.test(c) && !needsCleanGoogleSignIn(c) && !/\/signin\/oauth\/.*consent|[?&]part=/i.test(c)) return c;   // never a one-time Google step
  } catch {}
  try {   // back to the site page the sign-in started from
    const h = fromWc.navigationHistory;
    for (let i = h.length() - 1; i >= 0; i--) { const u = h.getEntryAtIndex(i).url; if (/^https?:/i.test(u) && !/^https:\/\/accounts\.google\.com\//i.test(u)) return u; }
  } catch {}
  return 'https://mail.google.com/mail/';
}
function popupList() {
  const l = [...popups.entries()].filter(([, w]) => !w.isDestroyed()).map(([id, w]) => ({ id, wcId: w.webContents.id, url: w.webContents.getURL(), title: w.webContents.getTitle() || 'Sign-in window', active: false, loading: w.webContents.isLoading(), popup: true }));
  // the clean Google sign-in window is "tab 1000": an AI can see it and press "Choose an account", "Next", "Continue",
  // "Allow" for the owner — but never type in it (the owner types the password; see agent.js GOOGLE_SIGNIN_TAB)
  if (gsignWin && !gsignWin.isDestroyed()) l.unshift({ id: 1000, wcId: gsignWin.webContents.id, url: gsignWin.webContents.getURL(), title: 'Google sign-in window: ' + (gsignWin.webContents.getTitle() || ''), active: false, loading: gsignWin.webContents.isLoading(), popup: true, googleSignIn: true });
  return l;
}

/* ---------------- adding a Google account in a clean window ----------------
   Google refuses to sign in ("This browser or app may not be secure") inside MiniNet's tabs, which carry MiniNet's
   own page helpers, ad blocking and permission rules. A sign-in window on its own clean session has none of that.
   The Google accounts already signed in are copied into it first (so the new one is ADDED next to them), and after
   signing in every Google sign-in cookie is copied back into MiniNet, where the owner and the AIs use them. */
const GSIGN_PART = 'persist:google-signin';
const GOOGLE_COOKIE_DOMAIN = /(^|\.)(google\.[a-z]{2,3}(\.[a-z]{2})?|youtube\.com)$/i;
let gsignWin = null;
// a page where the owner has to type a Google email or password (not "choose an account", not "Sign in with Google" consent)
function needsCleanGoogleSignIn(u) {
  try { const x = new URL(u); return x.hostname === 'accounts.google.com' && /^\/(AddSession|ServiceLogin|signin\/v2\/identifier|v3\/signin\/(identifier|rejected|challenge\/pwd))/i.test(x.pathname); } catch { return false; }
}
async function copyGoogleCookies(from, to, { prune = false } = {}) {
  const isG = c => GOOGLE_COOKIE_DOMAIN.test(String(c.domain || '').replace(/^\./, ''));
  const src = (await from.cookies.get({})).filter(isG);
  let n = 0;
  for (const c of src) {
    const host = String(c.domain).replace(/^\./, '');
    const d = { url: (c.secure ? 'https://' : 'http://') + host + (c.path || '/'), name: c.name, value: c.value, path: c.path || '/', secure: !!c.secure, httpOnly: !!c.httpOnly, sameSite: c.sameSite || 'unspecified' };
    if (!c.hostOnly) d.domain = c.domain;
    if (!c.session && c.expirationDate) d.expirationDate = c.expirationDate;
    try { await to.cookies.set(d); n++; } catch {}
  }
  if (prune) {   // cookies Google removed while signing in must go from MiniNet too
    const key = c => c.name + '|' + c.domain + '|' + c.path;
    const keep = new Set(src.map(key));
    for (const c of (await to.cookies.get({})).filter(isG)) {
      if (keep.has(key(c))) continue;
      try { await to.cookies.remove((c.secure ? 'https://' : 'http://') + String(c.domain).replace(/^\./, '') + (c.path || '/'), c.name); } catch {}
    }
  }
  try { await to.cookies.flushStore(); } catch {}
  return n;
}
// A fingerprint of Google's signed-in cookies (never logged): it changes only when Google actually signs an account in
const GOOGLE_AUTH_COOKIE = /^(SID|HSID|SSID|LSID|__Secure-1PSID|__Secure-3PSID|__Host-1PLSID|__Host-3PLSID)$/;
async function googleAuthPrint(sess) {
  try {
    const cs = (await sess.cookies.get({})).filter(c => GOOGLE_AUTH_COOKIE.test(c.name) && GOOGLE_COOKIE_DOMAIN.test(String(c.domain || '').replace(/^\./, '')));
    return require('crypto').createHash('sha256').update(cs.map(c => c.name + '@' + c.domain + '=' + c.value).sort().join(';')).digest('hex');
  } catch { return ''; }
}
// Only ONE sign-in window, even when a page asks for it twice in a row (a second window used to clear the first
// window's sign-in while the owner was typing in it, so a correct password could fail).
let gsignOpening = null;
function openGoogleSignIn(fromUrl, fromWc, hint) {
  if (gsignWin && !gsignWin.isDestroyed()) { gsignWin.show(); gsignWin.focus(); return Promise.resolve(); }
  if (gsignOpening) return gsignOpening;
  gsignOpening = openGoogleSignInNow(fromUrl, fromWc, hint).finally(() => { gsignOpening = null; });
  return gsignOpening;
}
// Which step of Google's sign-in the window is on — page names only, never what is typed (for the start log)
function gsignStep(u) {
  try { const x = new URL(u); if (!/google\.com$/.test(x.hostname)) return x.hostname; return x.hostname.replace('.google.com', '') + x.pathname.replace(/\/[A-Za-z0-9_-]{20,}/g, '/…'); } catch { return '?'; }
}
async function openGoogleSignInNow(fromUrl, fromWc, hint) {
  let cont = 'https://mail.google.com/mail/';
  try { const c = new URL(fromUrl).searchParams.get('continue'); if (c && /^https:\/\//i.test(c) && !needsCleanGoogleSignIn(c)) cont = c; } catch {}
  if (gsignWin && !gsignWin.isDestroyed()) { gsignWin.show(); gsignWin.focus(); return; }
  const main = session.fromPartition(PARTITION), clean = session.fromPartition(GSIGN_PART);
  await clean.clearStorageData().catch(() => {});
  // Electron's own, honest identity. Google rejects an Electron app that claims to be plain Chrome (its other signals
  // don't match), but accepts one that says it is Electron (measured by other Electron browsers in 2026). Only this
  // window says so: MiniNet's tabs keep the plain Chrome identity that WhatsApp Web and banks need.
  const plat = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
  clean.setUserAgent(`Mozilla/5.0 (${plat}) AppleWebKit/537.36 (KHTML, like Gecko) MiniNetBrowser/${app.getVersion()} Chrome/${process.versions.chrome} Electron/${process.versions.electron} Safari/537.36`);
  const nIn = await copyGoogleCookies(main, clean);
  const before = await googleAuthPrint(clean);
  startLog('Google sign-in window opened (' + nIn + ' Google cookies copied in)');
  const parent = win && !win.isDestroyed() && win.isVisible() ? win : undefined;
  const w = gsignWin = new BrowserWindow({ width: 520, height: 720, parent, autoHideMenuBar: true, backgroundColor: '#ffffff', title: 'Add a Google account — MiniNet',
    webPreferences: { partition: GSIGN_PART, contextIsolation: true, sandbox: true } });
  w.webContents.setWindowOpenHandler(() => ({ action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { partition: GSIGN_PART, contextIsolation: true, sandbox: true } } }));
  // A website's "Sign in with Google" runs WHOLE in this window: Google asks for the password again (to confirm it is
  // really the owner) for websites more often than for its own pages, and only this window can answer that — a tab
  // would just ask again, round and round. Google's answer for the website (its sign-in link with a one-time code)
  // is then handed, unused, to the tab or pop-up the website started in.
  const siteAuth = fromWc && !fromWc.isDestroyed() ? googleAuthStart.get(fromWc.id) : null;
  let done = false, checking = false;
  const finish = async (how) => {
    done = true;
    const nBack = await copyGoogleCookies(clean, main, { prune: true });
    startLog('Google sign-in finished, ' + how + ' (' + nBack + ' Google cookies copied back to MiniNet)');
    saveSessionCookies().catch(() => {});
    if (!w.isDestroyed()) w.close();
    for (const t of webContents.getAllWebContents()) {   // open Google pages pick up the new account
      if (t === fromWc || t.getType() !== 'webview' || t.isDestroyed()) continue;
      try { if (/^https:\/\/[^/]*\.google\.com\//i.test(t.getURL())) t.reload(); } catch {}
    }
    win && !win.isDestroyed() && win.webContents.send('agent-event', { type: 'google-signin', ok: true });
  };
  const check = async u => {
    if (done || checking) return;
    let h = ''; try { h = new URL(u).hostname; } catch {}
    if (!h || /^(accounts\.google\.com|accounts\.youtube\.com|gds\.google\.com)$/i.test(h) || h.endsWith('.gstatic.com')) return;   // still signing in
    if (siteAuth && !/(^|\.)(google\.com|youtube\.com|gstatic\.com|googleusercontent\.com)$/i.test(h)) {
      // Google is sending the owner back to the website with its answer: give that answer to the website's page
      await finish('answer handed to ' + h);
      googleAuthStart.delete(fromWc.id);
      if (!fromWc.isDestroyed()) fromWc.loadURL(u).catch(() => {});
      return;
    }
    // Google sent the window on to another page. That is NOT proof of a sign-in (a "Too many failed attempts" or help
    // page can lead out too): only Google's own sign-in cookies changing is
    checking = true;
    const signedIn = (await googleAuthPrint(clean)) !== before;
    checking = false;
    if (!signedIn) {
      startLog('Google sign-in: the window left Google for ' + gsignStep(u) + ' but no account was signed in — the window stays open');
      if (!w.isDestroyed() && !/(^|\.)google\.com$/i.test(h)) w.loadURL('https://accounts.google.com/AddSession' + (hint ? '?Email=' + encodeURIComponent(hint) : '')).catch(() => {});
      return;
    }
    await finish('account signed in');   // signed in
    if (fromWc && !fromWc.isDestroyed()) { const next = afterGoogleSignIn(fromUrl, fromWc); googleAuthStart.delete(fromWc.id); startLog('Google sign-in: carrying on in the page at ' + gsignStep(next)); fromWc.loadURL(next).catch(() => {}); }
  };
  w.webContents.on('did-navigate', (e, u) => { startLog('Google sign-in step: ' + gsignStep(u)); check(u); });
  // a site's sign-in answer (its callback page, with a one-time code) must not be used up inside this window:
  // stop there and hand it to the tab / pop-up, which holds the website's own cookies
  const leaving = (e, u) => { let h = ''; try { h = new URL(u).hostname; } catch {} if (h && !/(^|\.)(google\.com|youtube\.com|gstatic\.com|googleusercontent\.com)$/i.test(h)) { e.preventDefault(); check(u); } };
  w.webContents.on('will-redirect', leaving);
  w.webContents.on('will-navigate', leaving);
  let lastStep = '';
  w.webContents.on('did-navigate-in-page', (e, u, isMain) => { const st = gsignStep(u); if (isMain && st !== lastStep) { lastStep = st; startLog('Google sign-in step: ' + st); said(); } });
  // Google's "couldn't sign you in" pages: note what Google said (its message, never the owner's typing)
  const said = () => setTimeout(() => { if (!w.isDestroyed()) w.webContents.executeJavaScript(`(document.querySelector('h1') ? document.querySelector('h1').innerText : '') + ' | ' + ([...document.querySelectorAll('[aria-live], [role=alert], .o6cuMc, .Ekjuhf')].map(e => e.innerText).filter(Boolean).join(' / ')).slice(0, 200)`, false)
      .then(t => { if (t && t.replace(/[ |]/g, '')) startLog('Google sign-in page says: ' + t); }).catch(() => {}); }, 1500);
  w.webContents.on('did-finish-load', said);
  // let MiniNet's own tools read this window through Windows accessibility (for diagnosing sign-in problems)
  try { app.setAccessibilitySupportEnabled(true); } catch {}
  w.on('closed', () => { if (gsignWin === w) gsignWin = null; if (!done) startLog('Google sign-in window closed before signing in'); try { app.setAccessibilitySupportEnabled(false); } catch {} });
  if (hint) startLog('Google sign-in: the account chosen in the page is filled in for the owner');
  if (siteAuth) {
    let first = siteAuth;
    try {
      const x = new URL(siteAuth);
      if (hint) {
        if (!x.searchParams.get('login_hint')) x.searchParams.set('login_hint', hint);
        // the owner already chose this account in the page: don't make Google show "Choose an account" a second time
        const pr = (x.searchParams.get('prompt') || '').split(/[\s+]+/).filter(v => v && v !== 'select_account');
        if (pr.length) x.searchParams.set('prompt', pr.join(' ')); else x.searchParams.delete('prompt');
      }
      first = x.toString();
    } catch {}
    let site = '?'; try { site = new URL(new URL(siteAuth).searchParams.get('redirect_uri')).hostname; } catch {}
    startLog('Google sign-in: the website sign-in for ' + site + ' runs in the window');
    w.loadURL(first);
    return;
  }
  w.loadURL('https://accounts.google.com/AddSession?' + (hint ? 'Email=' + encodeURIComponent(hint) + '&' : '') + 'continue=' + encodeURIComponent(/^https:\/\/[^/]*\.google\.com\//i.test(cont) && !/\/signin\/oauth|[?&]part=/i.test(cont) ? cont : 'https://myaccount.google.com/'));
}

/* ---------------- page views (tabs) ---------------- */
const SHORTCUT_KEYS = new Set(['t', 'w', 'l', 'r', 'd', 'h', 'j', 'f', 'Tab', '=', '+', '-', '0', 'n', 'T', 'p', 'k', 'K']);
function injectExtensions(wc) {
  try {
    const url = agent.displayUrl(wc.getURL());
    try { if (/^(accounts\.google\.com|accounts\.youtube\.com|gds\.google\.com)$/i.test(new URL(url).hostname)) return; } catch {}   // Google sign-in: keep the page exactly as Chrome makes it
    const id = require('./identity'); const guarded = id.protectsUrl(url);
    wc.__mnInjected = [];
    for (const e of ext.forUrl(url)) {
      // sites with a sign-in saved in the identity vault: only trusted extensions may put code into them
      if (e.js && guarded && !id.extTrusted(e)) continue;
      if (e.js) wc.__mnInjected.push(e.id);
      if (e.css) wc.insertCSS(e.css).catch(() => {});
      if (e.js) wc.executeJavaScript(`try{(function(){\n${e.js}\n})()}catch(err){console.error('[MiniNet extension ${e.id}]',err)}`, false).catch(() => {});
    }
  } catch (err) { console.error('extension inject', err); }
}
app.on('web-contents-created', (e, wc) => {
  if (wc.getType() !== 'webview') return;
  // WhatsApp stays fully awake even when its tab is in the background or MiniNet is minimised, so messages keep
  // arriving and it opens straight away instead of "Loading your chats" every time
  const keepAwake = url => { try { wc.setBackgroundThrottling(!/^https:\/\/web\.whatsapp\.com\//i.test(url || '')); } catch {} };
  wc.on('did-navigate', (ev, url) => keepAwake(url));
  wc.on('dom-ready', () => keepAwake(wc.getURL()));

  wc.on('dom-ready', () => injectExtensions(wc));
  wc.on('did-navigate-in-page', (ev, url, isMain) => { if (isMain && /mininet\/MiniNet\.html/.test(url)) injectExtensions(wc); });

  guardGoogleSignIn(wc);

  // Pages inside tabs can never get into the browser's own files
  wc.on('will-navigate', (ev, url) => {
    if (/^file:/i.test(url) && !url.startsWith(fileBase() + '/')) ev.preventDefault();
  });

  wc.setWindowOpenHandler(({ url, disposition, features }) => {
    // Sign-in pop-ups ("Continue with Google / Facebook / Apple") must stay real pop-up windows so the site gets the answer back
    const signIn = /^about:blank|^https:\/\/(accounts\.google\.com|www\.facebook\.com\/(v\d+\.\d+\/)?dialog|appleid\.apple\.com|login\.microsoftonline\.com|login\.live\.com|github\.com\/login|api\.twitter\.com|x\.com\/i\/oauth|www\.tiktok\.com\/(auth|login)|discord\.com\/oauth2)/i.test(url || '');
    if (disposition === 'new-window' || signIn || /width|height|popup/i.test(features || '')) {
      return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 680, parent: win || undefined, autoHideMenuBar: true, backgroundColor: '#ffffff', title: 'Sign in', webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true } } };
    }
    if (win) win.webContents.send('open-tab', url);
    return { action: 'deny' };
  });
  wc.on('did-create-window', (pw) => registerPopup(pw));

  wc.on('before-input-event', (ev, input) => {
    if (input.type !== 'keyDown' || !win) return;
    const k = input.key;
    const ctrl = input.control || input.meta;
    if ((ctrl && SHORTCUT_KEYS.has(k)) || ['F5', 'F11', 'F12'].includes(k) ||
        (input.alt && (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Home'))) {
      ev.preventDefault();
      win.webContents.send('shortcut', { key: k, ctrl, shift: input.shift, alt: input.alt });
    }
  });

  wc.on('context-menu', (ev, p) => {
    const t = [];
    if (p.linkURL) {
      t.push({ label: 'Open link in new tab', click: () => win.webContents.send('open-tab', p.linkURL) });
      t.push({ label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) });
      t.push({ type: 'separator' });
    }
    if (p.mediaType === 'image') {
      t.push({ label: 'Open image in new tab', click: () => win.webContents.send('open-tab', p.srcURL) });
      t.push({ label: 'Save image', click: () => wc.downloadURL(p.srcURL) });
      t.push({ label: 'Copy image', click: () => wc.copyImageAt(p.x, p.y) });
      t.push({ type: 'separator' });
    }
    if (p.selectionText) {
      const s = p.selectionText.trim().slice(0, 40);
      t.push({ label: 'Copy', role: 'copy' });
      t.push({ label: `Search the web for “${s}${p.selectionText.length > 40 ? '…' : ''}”`, click: () => win.webContents.send('search-tab', p.selectionText) });
      t.push({ label: 'Ask Orbit about this', click: () => win.webContents.send('ask-orbit', p.selectionText) });
      t.push({ type: 'separator' });
    }
    if (p.isEditable) {
      t.push({ label: 'Cut', role: 'cut' }, { label: 'Copy', role: 'copy' }, { label: 'Paste', role: 'paste' }, { label: 'Select all', role: 'selectAll' });
      t.push({ type: 'separator' });
    }
    t.push({ label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() });
    t.push({ label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() });
    t.push({ label: 'Reload', click: () => wc.reload() });
    t.push({ type: 'separator' });
    t.push({ label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) });
    Menu.buildFromTemplate(t).popup({ window: win });
  });
});
function fileBase() { return require('url').pathToFileURL(__dirname).href; }

/* ---------------- IPC: window & basics ---------------- */
ipcMain.on('win', (e, cmd) => {
  if (!win) return;
  if (cmd === 'min') win.minimize();
  if (cmd === 'max') win.isMaximized() ? win.unmaximize() : win.maximize();
  if (cmd === 'close') win.close();
  if (cmd === 'full') win.setFullScreen(!win.isFullScreen());
});
ipcMain.on('settings', (e, s) => { Object.assign(state, s); });
// The Downloads list can only open files in the Downloads folder, and asks before starting a program or script
ipcMain.on('open-path', async (e, p) => {
  if (!inDownloads(p)) { startLog('refused to open a path outside Downloads: ' + p); return; }
  if (RUNNABLE.test(String(p)) && !(await confirmRunFile(p, 'you'))) return;
  shell.openPath(p);
});
// the Downloads panel's own buttons: pause / resume / cancel / retry / delete
ipcMain.handle('dl-control', async (e, { id, path: p, action }) => {
  try { return { ok: true, result: await dlm.control(id || p, action, 'you') }; }
  catch (err) {
    // a download from an earlier run (not live any more): delete still works on the file, retry needs its web address
    if (action === 'delete' && p && inDownloads(p)) { try { await shell.trashItem(p); win && win.webContents.send('download-removed', { id, path: p }); return { ok: true }; } catch (e2) { return { ok: false, error: e2.message }; } }
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('dl-retry-url', async (e, u) => { if (!/^https?:/i.test(String(u))) return false; session.fromPartition(PARTITION).downloadURL(u); return true; });
ipcMain.on('show-item', (e, p) => { if (inDownloads(p)) shell.showItemInFolder(p); });
ipcMain.on('open-external', (e, u) => { if (/^https?:/i.test(u)) shell.openExternal(u); });
ipcMain.handle('clear-data', async (e, what) => {
  const ses = session.fromPartition(PARTITION);
  if (what === 'cache') await ses.clearCache(); else await ses.clearStorageData();
  return true;
});
ipcMain.handle('version', () => app.getVersion());
ipcMain.on('copy', (e, t) => clipboard.writeText(String(t)));

/* ---------------- page pop-ups (alert / confirm / prompt) ---------------- */
let dialogSeq = 0; const dialogWait = new Map();
ipcMain.on('mn-dialog', async (e, d) => {
  const reply = v => { try { e.returnValue = v; } catch {} };
  try {
    const ai = await agent.pageDialog(e.sender.id, d);
    if (ai !== undefined) return reply(ai.value);
    if (!win || win.isDestroyed()) return reply(d.type === 'confirm' ? false : d.type === 'prompt' ? null : undefined);
    const id = ++dialogSeq;
    // nobody answers within 3 minutes (owner away): answer Cancel, so the page never stays frozen
    const v = await new Promise(ok => {
      const t = setTimeout(() => { dialogWait.delete(id); win && !win.isDestroyed() && win.webContents.send('page-dialog-cancel', { id }); ok(d.type === 'confirm' ? false : d.type === 'prompt' ? null : undefined); }, 3 * 60 * 1000);
      dialogWait.set(id, val => { clearTimeout(t); ok(val); });
      win.webContents.send('page-dialog', { id, ...d });
    });
    reply(v);
  } catch { reply(d.type === 'confirm' ? false : d.type === 'prompt' ? null : undefined); }
});
ipcMain.on('page-dialog-answer', (e, { id, value }) => { const f = dialogWait.get(id); if (f) { dialogWait.delete(id); f(value); } });

/* ---------------- IPC: AI control ---------------- */
ipcMain.handle('agent-tools', () => agent.toolList());
ipcMain.handle('agent-call', async (e, { name, args, client, owner }) => {
  try { return { ok: true, result: await agent.call(name, args, client || 'Orbit', owner) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('agent-config', (e, c) => c ? agent.setConfig(c) : agent.getConfig());
ipcMain.handle('agent-log', () => agent.getLog());
ipcMain.on('agent-pause', (e, p) => agent.setPaused(p));
ipcMain.handle('agent-instructions', () => agent.INSTRUCTIONS);
ipcMain.handle('agent-release', (e, key) => agent.release(key));

function bridgePath() { return path.join(app.getPath('userData'), 'mcp-bridge.js'); }
function writeBridge() {
  const src = fs.readFileSync(path.join(__dirname, 'mcp-bridge.js'), 'utf8')
    .replace('__CONFIG_PATH__', JSON.stringify(path.join(app.getPath('userData'), 'agent.json')));
  fs.writeFileSync(bridgePath(), src);
  // AI apps set up earlier still start the bridge from the old folder: point those copies at the new settings too
  if (DATA.dir && DATA.own) for (const d of oldDataDirs()) { const f = path.join(d, 'mcp-bridge.js'); try { if (fs.existsSync(f)) fs.writeFileSync(f, src); } catch {} }
}
function mcpStdioEntry() {
  return { command: process.execPath, args: [bridgePath()], env: { ELECTRON_RUN_AS_NODE: '1' } };
}
ipcMain.handle('mcp-configs', () => {
  const c = agent.getConfig();
  return {
    stdio: { mcpServers: { 'mininet-browser': mcpStdioEntry() } },
    http: { url: c.mcpUrl, token: c.token },
    claudeCode: `claude mcp add --transport http mininet-browser ${c.mcpUrl} --header "Authorization: Bearer ${c.token}"`,
    curl: `curl -X POST ${c.url}/api/tools/snapshot -H "Authorization: Bearer ${c.token}"`
  };
});
ipcMain.handle('connect-claude-desktop', async () => {
  const dir = path.join(app.getPath('appData'), 'Claude');
  const file = path.join(dir, 'claude_desktop_config.json');
  let conf = {};
  try { conf = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  if (fs.existsSync(file)) fs.copyFileSync(file, file + '.backup-before-mininet');
  conf.mcpServers = conf.mcpServers || {};
  conf.mcpServers['mininet-browser'] = mcpStdioEntry();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(conf, null, 2));
  return { file };
});

// "Connect your AI": find AI apps on this computer and add / remove MiniNet in each one's settings (ai-apps.js)
ipcMain.handle('ai-apps', async (e, op, id) => {
  if (e.sender !== (win && win.webContents)) throw new Error('Not allowed');
  const aiApps = require('./ai-apps');
  if (op === 'status') return aiApps.status(mcpStdioEntry());
  if (op === 'connect' || op === 'remove') { try { writeBridge(); } catch {} try { return await aiApps.connect(id, mcpStdioEntry(), { remove: op === 'remove' }); } catch (err) { return { ok: false, error: err.message }; } }
  throw new Error('Unknown');
});

/* ---------------- Public connector link (ngrok permanent link, or Cloudflare quick link) ---------------- */
const { spawn, execFile } = require('child_process');
const tunnel = { proc: null, url: null, status: 'off', error: null, progress: 0 };
function tunnelFile() { return path.join(app.getPath('userData'), 'tunnel.json'); }
function tunnelConf(patch) {
  let c = { on: false, provider: 'ngrok', domain: '' };
  try { c = Object.assign(c, JSON.parse(fs.readFileSync(tunnelFile(), 'utf8'))); } catch {}
  if (patch) { c = Object.assign(c, patch); fs.writeFileSync(tunnelFile(), JSON.stringify(c)); }
  return c;
}
function tunnelLog(line) { try { const f = path.join(app.getPath('userData'), 'tunnel.log'); fs.appendFileSync(f, new Date().toISOString() + ' ' + String(line).slice(0, 500) + '\n'); if (fs.statSync(f).size > 200000) fs.writeFileSync(f, ''); } catch {} }
// The ngrok key also lives in its own encrypted file, so the permanent link survives even if the main key store has a problem
function ngrokKeyFile() { return path.join(app.getPath('userData'), 'link-key.bin'); }
function getNgrokKey() {
  const k = readSecrets().ngrok; if (k) { if (!fs.existsSync(ngrokKeyFile())) try { setNgrokKey(k); } catch {} return k; }
  try { const b = fs.readFileSync(ngrokKeyFile()); const v = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(b) : b.toString('utf8'); if (v) { try { const s = readSecrets(true); s.ngrok = v; writeSecrets(s); } catch {} return v; } } catch {}
  return null;
}
function setNgrokKey(v) {
  if (v) fs.writeFileSync(ngrokKeyFile(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(v) : Buffer.from(v));
  else { try { fs.unlinkSync(ngrokKeyFile()); } catch {} }
}
function tunnelState() { const c = tunnelConf(); return { status: tunnel.status, url: tunnel.url, error: tunnel.error, progress: tunnel.progress, provider: c.provider, domain: c.domain, hasNgrokKey: !!getNgrokKey(), relayUrl: c.relayUrl || null, hasRelay: !!(c.relayUrl && getRelayKey()), awake: awake.id != null, startsWithWindows: loginItem() }; }
function tunnelEmit() { agent.setPublicUrl(tunnel.status === 'on' ? tunnel.url : null); keepAwake(); win && !win.isDestroyed() && win.webContents.send('tunnel', tunnelState()); }

/* ---------------- Always-on link (the owner's own Cloudflare Worker, see relay/) ----------------
   The laptop dials out to the Worker and stays connected; AI apps call the Worker's fixed address. While the
   laptop is asleep or MiniNet is closed the Worker answers for it ("offline right now"), so an AI app never
   marks the connector as failed and nobody ever has to remove and re-add the link. */
const { Relay } = require('./relay-client');
function relayKeyFile() { return path.join(app.getPath('userData'), 'relay-key.bin'); }
function getRelayKey() { try { const b = fs.readFileSync(relayKeyFile()); return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(b) : b.toString('utf8'); } catch { return null; } }
function setRelayKey(v) { fs.writeFileSync(relayKeyFile(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(v) : Buffer.from(v)); }
function relayStart(conf) {
  const key = getRelayKey();
  if (!conf.relayUrl || !key) throw new Error('Set up the always-on link first (one time, about 3 minutes).');
  const r = new Relay({ url: conf.relayUrl, key, port: () => agent.getConfig().port, hello: () => agent.relayHello(), log: tunnelLog,
    onState: (st, err) => {
      if (!tunnel.proc || tunnel.proc.relay !== r) return;   // stopped or replaced
      tunnel.url = conf.relayUrl.replace(/\/+$/, '');
      tunnel.status = st === 'on' ? 'on' : st === 'off' ? 'off' : 'starting';
      tunnel.error = st === 'on' ? null : err ? 'Reconnecting… (' + err + ')' : null;
      tunnelEmit();
    } });
  tunnel.proc = { relay: r }; tunnel.status = 'starting'; tunnel.url = conf.relayUrl; tunnelEmit();
  agent.onConfigSaved(() => { const p = tunnel.proc; if (p && p.relay) p.relay.refresh(); }, 'relay');
  r.start();
}
// Keep the laptop from sleeping while the link is on and it is plugged in (on battery it may sleep as usual), and in
// away mode while an AI has work going (a mission, a wake-up, a background turn) — on battery too only if the owner
// allowed it. The display may still turn off. Closing the lid still follows Windows' own lid setting.
const awake = { id: null, why: '', screen: null };
function awayHasWork() { try { const st = agent.awayStatus(); return st.missions.length > 0 || st.waiting > 0 || st.background.length > 0; } catch { return false; } }
function keepAwake() {
  const ac = !powerMonitor.isOnBatteryPower();
  const link = tunnelConf().on && !!tunnel.proc && ac;
  const work = away.on && (ac || away.battery) && awayHasWork();
  const want = link || work, why = link ? 'link on, plugged in' : 'away mode: an AI is working';
  if (want && awake.id == null) { awake.id = powerSaveBlocker.start('prevent-app-suspension'); awake.why = why; tunnelLog('keeping the laptop awake (' + why + ')'); }
  if (!want && awake.id != null) { try { powerSaveBlocker.stop(awake.id); } catch {} awake.id = null; tunnelLog('laptop may sleep again'); }
  // a Claude Desktop chat is woken by writing in its window, and Windows locks when the screen turns off: in away mode,
  // while a Claude chat has a mission or a wake-up waiting, the screen is kept on so it never locks
  let screen = false;
  if (away.on && (ac || away.battery)) { try { const st = agent.awayStatus(); screen = st.missions.some(m => m.home && m.home.app === 'claude') || st.claudeChats > 0; } catch {} }
  if (screen && awake.screen == null) { awake.screen = powerSaveBlocker.start('prevent-display-sleep'); tunnelLog('keeping the screen on (away mode: a Claude Desktop chat has work, so MiniNet must be able to write in it)'); }
  if (!screen && awake.screen != null) { try { powerSaveBlocker.stop(awake.screen); } catch {} awake.screen = null; tunnelLog('the screen may turn off again'); }
}
/* ---------- away mode: MiniNet keeps the AIs working while the owner is away ---------- */
const away = { on: false, battery: false, loginWas: null };
let watchdogProc = null;
const awayFile = () => path.join(app.getPath('userData'), 'away.json');
function loadAway() { try { Object.assign(away, JSON.parse(fs.readFileSync(awayFile(), 'utf8'))); } catch {} agent.setAway(away.on); }
function saveAway(extra = {}) { try { fs.writeFileSync(awayFile(), JSON.stringify({ ...away, ...extra })); } catch {} }
function startWatchdog() {
  if (watchdogProc || !away.on || !app.isPackaged || !GOT_LOCK) return;
  try {
    const src = path.join(__dirname, 'watchdog.js'), out = path.join(app.getPath('userData'), 'watchdog.js');
    fs.writeFileSync(out, fs.readFileSync(src));
    watchdogProc = spawn(process.execPath, [out, String(process.pid), process.execPath, awayFile()], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    watchdogProc.unref(); startLog('away mode: watchdog started');
  } catch (e) { startLog('ERROR watchdog ' + e.message); }
}
function stopWatchdog() { if (watchdogProc) { try { watchdogProc.kill(); } catch {} watchdogProc = null; } }
function setAway(o = {}) {
  if (o.battery !== undefined) away.battery = !!o.battery;
  if (o.on !== undefined && !!o.on !== away.on) {
    away.on = !!o.on;
    if (away.on) { away.loginWas = loginItem(); loginItem(true); startWatchdog(); }
    else { stopWatchdog(); if (away.loginWas === false && !tunnelConf().on) loginItem(false); }
    startLog('away mode ' + (away.on ? 'on' : 'off'));
  }
  saveAway(); agent.setAway(away.on); keepAwake();
  return awayState();
}
function awayState() {
  let st = {}; try { st = agent.awayStatus(); } catch {}
  const hw = require('./headless-wake');
  return { on: away.on, battery: away.battery, startsWithWindows: loginItem(), keepingAwake: awake.id != null ? awake.why : null, screenOn: awake.screen != null, onBattery: powerMonitor.isOnBatteryPower(),
    codex: !!hw.codexExe(), claude: { found: !!hw.claudeExe(), signedIn: hw.claudeSignedIn() }, ...st };
}
app.on('before-quit', () => { if (away.on) saveAway({ cleanQuitAt: Date.now() }); stopWatchdog(); });
ipcMain.handle('away', async (e, op, opts) => {
  if (e.sender !== (win && win.webContents)) throw new Error('Not allowed');
  if (op === 'set') return setAway(opts || {});
  if (op === 'claude-login') { require('./headless-wake').claudeLogin(); return { ok: true }; }
  if (op === 'claude-check') { await require('./headless-wake').refreshClaudeAuth(); keepAwake(); return awayState(); }
  return awayState();
});
function loginItem(on) {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return false;
  if (on !== undefined && app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!on, args: ['--from-login'] });
  try { return app.getLoginItemSettings({ args: ['--from-login'] }).openAtLogin; } catch { return false; }
}
// Runs Cloudflare's own tool (wrangler) through npx. The owner approves the login in any browser — even on their phone.
function wrangler(args, { cwd, input, onOut, timeout = 600000, env = {} } = {}) {
  return new Promise(ok => {
    let p, out = '';
    try { p = spawn('npx', ['--yes', 'wrangler@4', ...args], { cwd, shell: process.platform === 'win32', windowsHide: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1', FORCE_COLOR: '0', ...env } }); }
    catch (e) { return ok({ code: -1, out: e.message }); }
    const clean = x => x.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
    const add = d => { out += d; onOut && onOut(clean(out)); };
    p.stdout.on('data', add); p.stderr.on('data', add);
    const t = setTimeout(() => { try { p.kill(); } catch {} }, timeout);
    p.on('error', e => { clearTimeout(t); ok({ code: -1, out: clean(out) + '\n' + e.message }); });
    p.on('close', code => { clearTimeout(t); ok({ code, out: clean(out) }); });
    try { if (input != null) p.stdin.write(input); p.stdin.end(); } catch {}
  });
}
const relaySetupState = { busy: false };
function setupStep(step, extra = {}) { tunnelLog('relay setup: ' + step + (extra.error ? ' — ' + extra.error : '')); win && !win.isDestroyed() && win.webContents.send('relay-setup', { step, ...extra }); }
async function relaySetup() {
  if (relaySetupState.busy) return { busy: true };
  relaySetupState.busy = true;
  try {
    const dir = path.join(app.getPath('userData'), 'relay'); fs.mkdirSync(dir, { recursive: true });
    for (const f of ['worker.js', 'wrangler.toml']) fs.writeFileSync(path.join(dir, f), fs.readFileSync(path.join(__dirname, 'relay', f)));
    setupStep('tool', { text: 'Getting Cloudflare\'s setup tool (first time takes about a minute)…' });
    let r = await wrangler(['whoami'], { cwd: dir, timeout: 300000 });
    if (r.code === -1 || /not recognized|ENOENT|command not found/i.test(r.out)) throw new Error('Node.js is needed for this one-time setup. Install it from nodejs.org, then press Set up again.');
    if (/not authenticated|not logged in|wrangler login/i.test(r.out)) {
      setupStep('login', { text: 'Waiting for you to approve in Cloudflare…' });
      let shown = false;
      r = await wrangler(['login', '--device', '--browser=false'], { cwd: dir, timeout: 15 * 60000, onOut: o => {
        const u = (o.match(/please visit:\s*(https:\/\/\S+)/i) || [])[1], c = (o.match(/enter the code:\s*([A-Z0-9][A-Z0-9-]{3,})/i) || [])[1];
        if (!shown && u && c) { shown = true; const full = u.replace(/[).,]+$/, '') + (u.includes('?') ? '&' : '?') + 'user_code=' + encodeURIComponent(c);
          setupStep('approve', { url: full, code: c, text: 'Approve MiniNet in Cloudflare: sign in and press Allow. The code is ' + c + '. You can also open the link on your phone.' }); }
      } });
      if (r.code !== 0) throw new Error('Cloudflare login did not finish: ' + (r.out.trim().split('\n').slice(-2).join(' ') || 'cancelled'));
    }
    setupStep('deploy', { text: 'Putting your always-on link on Cloudflare…' });
    const env = {};
    r = await wrangler(['deploy'], { cwd: dir, timeout: 300000 });
    if (r.code !== 0 && /more than one account/i.test(r.out)) {   // several Cloudflare accounts: use the first one listed
      const who = await wrangler(['whoami'], { cwd: dir, timeout: 120000 });
      const id = (who.out.match(/\b[0-9a-f]{32}\b/) || [])[0];
      if (id) { env.CLOUDFLARE_ACCOUNT_ID = id; r = await wrangler(['deploy'], { cwd: dir, timeout: 300000, env }); }
    }
    const url = (r.out.match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/i) || [])[0];
    if (r.code !== 0 || !url) {
      if (/workers\.dev subdomain/i.test(r.out)) throw new Error('Your Cloudflare account needs a free workers.dev name first: open dash.cloudflare.com → Workers & Pages, pick a name, then press Set up again.');
      throw new Error('Cloudflare did not accept the link: ' + r.out.trim().split('\n').slice(-3).join(' '));
    }
    const key = getRelayKey() || require('crypto').randomBytes(32).toString('hex');
    setupStep('secret', { text: 'Locking the link to this laptop…' });
    r = await wrangler(['secret', 'put', 'RELAY_KEY'], { cwd: dir, input: key + '\n', timeout: 180000, env });
    if (r.code !== 0) throw new Error('Could not lock the link to this laptop: ' + r.out.trim().split('\n').slice(-2).join(' '));
    setRelayKey(key);
    tunnelStop(); tunnelConf({ provider: 'relay', relayUrl: url, on: true });
    loginItem(true);
    tunnelStart();
    setupStep('done', { url, text: 'Done. Your always-on link is ready.' });
    return { ok: true, url };
  } catch (e) { setupStep('error', { error: e.message }); return { error: e.message }; }
  finally { relaySetupState.busy = false; }
}
function binPath(name) { return path.join(app.getPath('userData'), 'bin', process.platform === 'win32' ? name + '.exe' : name); }
async function downloadTo(url, file) {
  tunnel.status = 'downloading'; tunnel.progress = 0; tunnelEmit();
  const r = await fetch(url);
  if (!r.ok) throw new Error('Could not download the tunnel tool (HTTP ' + r.status + ')');
  const total = +r.headers.get('content-length') || 0;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.part'; const out = fs.createWriteStream(tmp);
  let got = 0, last = 0;
  for await (const chunk of r.body) {
    out.write(chunk); got += chunk.length;
    if (total && Date.now() - last > 400) { tunnel.progress = Math.round(got / total * 100); tunnelEmit(); last = Date.now(); }
  }
  await new Promise(ok => out.end(ok));
  fs.renameSync(tmp, file);
}
async function ensureCloudflared() {
  const exe = binPath('cloudflared');
  if (fs.existsSync(exe) && fs.statSync(exe).size > 1e6) return exe;
  const asset = process.platform === 'win32' ? 'cloudflared-windows-amd64.exe' : process.platform === 'darwin' ? null : 'cloudflared-linux-amd64';
  if (!asset) throw new Error('On Mac, install cloudflared with "brew install cloudflared" first.');
  await downloadTo('https://github.com/cloudflare/cloudflared/releases/latest/download/' + asset, exe);
  if (process.platform !== 'win32') fs.chmodSync(exe, 0o755);
  return exe;
}
async function ensureNgrok() {
  const exe = binPath('ngrok');
  if (fs.existsSync(exe) && fs.statSync(exe).size > 1e6) return exe;
  const plat = process.platform === 'win32' ? 'windows-amd64.zip' : process.platform === 'darwin' ? 'darwin-arm64.zip' : 'linux-amd64.tgz';
  const arch = path.join(path.dirname(exe), 'ngrok-dl.' + (plat.endsWith('zip') ? 'zip' : 'tgz'));
  await downloadTo('https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-' + plat, arch);
  tunnel.status = 'starting'; tunnelEmit();
  await new Promise((ok, bad) => {
    const done = err => err ? bad(new Error('Could not unpack ngrok: ' + err.message)) : ok();
    if (process.platform === 'win32') execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -Force -LiteralPath '${arch}' -DestinationPath '${path.dirname(exe)}'`], { windowsHide: true }, done);
    else if (arch.endsWith('.zip')) execFile('unzip', ['-o', arch, '-d', path.dirname(exe)], done);
    else execFile('tar', ['-xzf', arch, '-C', path.dirname(exe)], done);
  });
  try { fs.unlinkSync(arch); } catch {}
  if (!fs.existsSync(exe)) throw new Error('ngrok did not unpack correctly.');
  if (process.platform !== 'win32') fs.chmodSync(exe, 0o755);
  return exe;
}
function cleanDomain(d) { return String(d || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase(); }
async function tunnelStart() {
  if (tunnel.proc) return;
  tunnel.error = null; tunnel.url = null;
  const conf = tunnelConf();
  const port = agent.getConfig().port;
  try {
    let p;
    if (conf.provider === 'relay') return relayStart(conf);
    if (conf.provider === 'ngrok') {
      const key = getNgrokKey();
      if (!key) throw new Error('Paste your free ngrok authtoken first.');
      const dom = cleanDomain(conf.domain);
      // a link that is still running from before (MiniNet restarted): keep using it, no gap for connected AIs
      const live = await ngrokApi();
      if (live && live.url && (!dom || live.url.includes(dom)) && live.port === String(port)) { tunnelAdopt(live.url, 'reused running link'); return; }
      if (live) await ngrokKill();
      const exe = await ensureNgrok();
      tunnel.status = 'starting'; tunnelEmit();
      const logf = path.join(app.getPath('userData'), 'ngrok.log'); try { fs.writeFileSync(logf, ''); } catch {}
      // ngrok's local status page (used to check the link and to find it again after a restart) is set in a config file
      const cfgf = path.join(app.getPath('userData'), 'ngrok-mininet.yml');
      fs.writeFileSync(cfgf, `version: "3"\nagent:\n  web_addr: 127.0.0.1:${NGROK_API_PORT}\n`);
      const args = ['http', `127.0.0.1:${port}`, '--host-header=rewrite', `--config=${cfgf}`, `--log=${logf}`, '--log-format=json', '--pooling-enabled'];
      if (dom) args.push('--url=https://' + dom);
      // detached: the link keeps running while MiniNet restarts (updates), so AI connectors don't drop
      const p = spawn(exe, args, { windowsHide: true, detached: true, stdio: 'ignore', env: Object.assign({}, process.env, { NGROK_AUTHTOKEN: key }) });
      p.unref();
      try { fs.writeFileSync(path.join(app.getPath('userData'), 'ngrok.pid'), String(p.pid)); } catch {}
      tunnel.proc = { pid: p.pid, detached: true }; tunnel.started = Date.now();
      p.on('error', err => { tunnel.error = err.message; tunnelEmit(); });
      tunnelWatch();
      return;
    } else {
      const exe = await ensureCloudflared();
      tunnel.status = 'starting'; tunnelEmit();
      p = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`, '--http-host-header', `127.0.0.1:${port}`], { windowsHide: true });
      const onData = d => {
        const m = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
        if (m && !tunnel.url) { tunnel.url = m[0]; tunnel.status = 'on'; tunnelEmit(); }
      };
      p.stdout.on('data', onData); p.stderr.on('data', onData);
    }
    tunnel.proc = p;
    p.on('error', err => { tunnel.error = err.message; });
    p.on('exit', code => {
      if (tunnel.proc !== p) return;
      tunnel.proc = null;
      if (tunnel.status !== 'off') {
        tunnel.status = 'off'; tunnel.url = null;
        if (code && !tunnel.error) tunnel.error = 'The link stopped (code ' + code + ').';
        tunnelLog('exit code ' + code + (tunnel.error ? ' — ' + tunnel.error : ''));
        // keep the permanent link alive: retry with a growing pause (5s, 15s, 30s, then every 60s)
        if (tunnelConf().on && !tunnel.retryT) { const n = (tunnel.tries = (tunnel.tries || 0) + 1); const wait = [5, 15, 30][n - 1] || 60; tunnel.retryT = setTimeout(() => { tunnel.retryT = null; if (tunnelConf().on && !tunnel.proc) tunnelStart(); }, wait * 1000); }
      }
      tunnelEmit();
    });
    setTimeout(() => { if (tunnel.proc === p && !tunnel.url && !tunnel.error) { tunnel.error = 'The link is taking long to start — check your internet connection.'; tunnelEmit(); } }, 30000);
  } catch (e) { tunnel.status = 'off'; tunnel.error = e.message; tunnelLog('start failed: ' + e.message); tunnelEmit(); }
}
function tunnelStop() { clearTimeout(tunnel.retryT); tunnel.retryT = null; clearInterval(tunnel.watchT); tunnel.status = 'off'; tunnel.url = null; const p = tunnel.proc; tunnel.proc = null; if (p && p.relay) p.relay.stop(); else if (p && p.detached) ngrokKill(); else if (p) p.kill(); tunnelEmit(); }
/* ngrok runs as its own process; MiniNet checks it through ngrok's local status page */
const NGROK_API_PORT = 4041;
function ngrokApi() {
  return new Promise(res => {
    const req = require('http').get({ host: '127.0.0.1', port: NGROK_API_PORT, path: '/api/tunnels', timeout: 3000 }, r => {
      let b = ''; r.on('data', d => b += d); r.on('end', () => { try { const t = (JSON.parse(b).tunnels || []).find(x => /^https:/.test(x.public_url)); res({ url: t ? t.public_url.replace(/\/$/, '') : null, port: t ? String((t.config && t.config.addr || '').split(':').pop()) : null }); } catch { res({ url: null }); } });
    });
    req.on('error', () => res(null)); req.on('timeout', () => { req.destroy(); res(null); });
  });
}
async function ngrokKill() {
  let pid = null; try { pid = +fs.readFileSync(path.join(app.getPath('userData'), 'ngrok.pid'), 'utf8'); } catch {}
  if (pid) { try { process.kill(pid); } catch {} }
  if (process.platform === 'win32') await new Promise(r => execFile('taskkill', ['/F', '/IM', 'ngrok.exe'], () => r()));
  await new Promise(r => setTimeout(r, 800));
}
function tunnelAdopt(url, how) {
  tunnel.proc = tunnel.proc || { detached: true }; tunnel.url = url; tunnel.status = 'on'; tunnel.error = null; tunnel.tries = 0;
  tunnelLog('online ' + url + (how ? ' (' + how + ')' : ''));
  if (!cleanDomain(tunnelConf().domain)) tunnelConf({ domain: cleanDomain(url) });
  tunnelEmit(); tunnelWatch();
}
function ngrokLogError() {
  try { const lines = fs.readFileSync(path.join(app.getPath('userData'), 'ngrok.log'), 'utf8').trim().split('\n').slice(-30).reverse(); for (const l of lines) { try { const j = JSON.parse(l); if (j.lvl === 'eror' || j.lvl === 'crit') return String(j.err || j.msg).replace(/\s+/g, ' ').slice(0, 300); } catch {} } } catch {}
  return null;
}
// health check every 10 s: notices when the link comes up, goes down or ngrok stops, and restarts it
function tunnelWatch() {
  clearInterval(tunnel.watchT); let misses = 0;
  tunnel.watchT = setInterval(async () => {
    if (!tunnelConf().on || tunnelConf().provider !== 'ngrok') return;
    const a = await ngrokApi();
    if (a && a.url) { misses = 0; if (tunnel.status !== 'on' || tunnel.url !== a.url) tunnelAdopt(a.url); return; }
    const err = ngrokLogError(); if (err && err !== tunnel.error) { tunnel.error = err; tunnelEmit(); }
    if (!a) misses++;
    if (misses >= 3 || (tunnel.started && Date.now() - tunnel.started > 45000 && tunnel.status !== 'on' && !a)) {
      clearInterval(tunnel.watchT); tunnelLog('link down — restarting' + (err ? ': ' + err : ''));
      tunnel.proc = null; tunnel.status = 'off'; tunnel.url = null; tunnelEmit();
      const n = (tunnel.tries = (tunnel.tries || 0) + 1); const wait = [5, 15, 30][n - 1] || 60;
      tunnel.retryT = setTimeout(() => { tunnel.retryT = null; if (tunnelConf().on && !tunnel.proc) tunnelStart(); }, wait * 1000);
    }
  }, 10000);
}
ipcMain.handle('tunnel', async (e, op, opts = {}) => {
  if (op === 'start') { tunnelConf({ on: true }); tunnelStart(); }
  if (op === 'stop') { tunnelConf({ on: false }); tunnelStop(); }
  if (op === 'relay-setup') { relaySetup(); return { ...tunnelState(), settingUp: true }; }
  if (op === 'login-item') loginItem(!!opts.on);
  if (op === 'setup') {
    const patch = {};
    if (opts.provider === 'ngrok' || opts.provider === 'cloudflare' || opts.provider === 'relay') patch.provider = opts.provider;
    if (opts.domain !== undefined) patch.domain = cleanDomain(opts.domain);
    if (opts.ngrokKey !== undefined) { const v = opts.ngrokKey ? String(opts.ngrokKey).trim() : ''; setNgrokKey(v); const s = readSecrets(true); if (v) s.ngrok = v; else delete s.ngrok; writeSecrets(s); }
    const was = tunnelConf(); tunnelConf(patch);
    if (tunnel.proc && (patch.provider && patch.provider !== was.provider || patch.domain !== undefined || opts.ngrokKey)) { tunnelStop(); tunnelConf({ on: true }); tunnelStart(); }
  }
  return tunnelState();
});
app.on('before-quit', () => { const p = tunnel.proc; if (p && p.relay) { tunnel.proc = null; p.relay.stop(); } else if (p && !p.detached) { tunnel.proc = null; p.kill(); } });   // a detached ngrok link keeps running for the next start

/* ---------------- IPC: missions ---------------- */
ipcMain.handle('missions', (e, { op, id }) => {
  if (op === 'list') return agent.listMissions();
  if (op === 'get') { const m = agent.getMission(id); return m && { ...m, dir: require('url').pathToFileURL(agent.missionsDir()).href }; }
  if (op === 'delete') return agent.deleteMission(id);
  if (op === 'folder') { shell.openPath(agent.missionsDir()); return true; }
});

/* ---------------- IPC: extensions ---------------- */
ipcMain.handle('ext', async (e, { op, id, enabled, data }) => {
  if (op === 'list') return ext.list();
  if (op === 'get') return ext.get(id);
  if (op === 'save') return ext.save(data);
  if (op === 'toggle') { ext.setEnabled(id, enabled); return true; }
  if (op === 'remove') { ext.remove(id); return true; }
  if (op === 'folder') { shell.openPath(ext.root()); return true; }
  if (op === 'import') {
    const r = await dialog.showOpenDialog(win, { title: 'Choose an extension folder (with manifest.json)', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    return ext.importFolder(r.filePaths[0]);
  }
});

/* ---------------- IPC: Orbit (built-in AI) ---------------- */
function secretsFile() { return path.join(app.getPath('userData'), 'secrets.bin'); }
function readSecrets(strict) {
  let buf; try { buf = fs.readFileSync(secretsFile()); } catch { return {}; }   // no file yet
  try {
    const json = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString('utf8');
    return JSON.parse(json);
  } catch (e) {
    // never overwrite saved keys because of a failed read — keep a backup and refuse to write
    try { fs.copyFileSync(secretsFile(), secretsFile() + '.bak'); } catch {}
    if (strict) throw new Error('Could not read your saved keys (' + e.message + '). Nothing was changed.');
    return {};
  }
}
function writeSecrets(s) {
  const json = JSON.stringify(s);
  fs.writeFileSync(secretsFile(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(json) : Buffer.from(json));
}
ipcMain.handle('secret-set', (e, { key, value }) => { const s = readSecrets(true); if (value) s[key] = value; else delete s[key]; writeSecrets(s); return true; });
ipcMain.handle('secret-has', (e, key) => !!readSecrets()[key]);
/* other Gmails, read with Google app passwords (stored encrypted with the other secrets) */
const mail = require('./mail');
// app passwords live in their OWN encrypted file, so a problem with the main key store can never block them
function mailKeysFile() { return path.join(app.getPath('userData'), 'mail-keys.bin'); }
function readMailKeys() { try { const b = fs.readFileSync(mailKeysFile()); return JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(b) : b.toString('utf8')); } catch { return {}; } }
function writeMailKeys(o) { const j = JSON.stringify(o); fs.writeFileSync(mailKeysFile(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(j) : Buffer.from(j)); }
function initMail() { mail.init({ userData: app.getPath('userData'), getPass: em => readMailKeys()[em] || null, setPass: (em, v) => { const s = readMailKeys(); if (v) s[em] = v; else delete s[em]; writeMailKeys(s); } }); }
ipcMain.handle('mail', async (e, op, a = {}) => {
  if (op === 'list') return mail.accounts();
  if (op === 'add') { try { const r = await mail.add(a.email, a.pass); agent.biz.audit('owner', 'mail', 'Connected ' + r.email + ' with an app password'); return { ok: true, ...r }; } catch (err) { agent.biz.audit('owner', 'mail-error', 'Connecting ' + String(a.email || '') + ' failed: ' + err.message); return { ok: false, error: err.message }; } }
  if (op === 'remove') return mail.remove(a.email);
  return null;
});

// Orbit's requests to AI providers go from here (no browser CORS limits; keys never touch web pages)
function localHttp(url, opts, limit) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = require('http').request({ hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search, method: opts.method, headers: opts.headers, timeout: limit }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => { const body = Buffer.concat(chunks).toString('utf8'); resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, text: async () => body }); });
    });
    req.on('timeout', () => req.destroy(new Error('timed out after ' + Math.round(limit / 60000) + ' min')));
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}
ipcMain.handle('llm', async (e, { url, method = 'POST', headers = {}, body, keyName, keyHeader = 'Authorization', keyPrefix = 'Bearer ', timeoutMs = 180000 }) => {
  if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(url)) return { ok: false, error: 'Only https:// or local AI endpoints are allowed' };
  const key = keyName ? readSecrets()[keyName] : null;
  if (keyName && !key) return { ok: false, error: 'No API key saved for this provider yet. Add it in Orbit settings.' };
  try {
    const opts = { method: method === 'GET' ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...headers, ...(key ? { [keyHeader]: keyPrefix + key } : {}) }, body: method === 'GET' ? undefined : JSON.stringify(body) };
    const limit = Math.min(+timeoutMs || 180000, 900000);
    // local AI (Ollama / LM Studio) can think for many minutes on a laptop; Node's fetch gives up after 5 min with
    // "fetch failed", so talk to it with plain http and only our own time limit
    const r = /^http:\/\//i.test(url) ? await localHttp(url, opts, limit) : await fetch(url, { ...opts, signal: AbortSignal.timeout(limit) });
    const t = await r.text();
    let j; try { j = JSON.parse(t); } catch { j = null; }
    if (!r.ok) { const m = (j && (j.error && (j.error.message || j.error))) || t.slice(0, 400); return { ok: false, status: r.status, error: 'HTTP ' + r.status + (m ? ': ' + (typeof m === 'string' ? m : JSON.stringify(m)).slice(0, 400) : '') }; }
    return { ok: true, data: j };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('transcribe', async (e, { url, model, keyName, audio, mime }) => {
  const key = readSecrets()[keyName];
  if (!key) return { ok: false, error: 'Voice needs an OpenAI or Groq key (Orbit settings → Voice).' };
  try {
    const fd = new FormData();
    fd.append('file', new Blob([Buffer.from(audio)], { type: mime || 'audio/webm' }), 'speech.webm');
    fd.append('model', model);
    const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: fd });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: (j.error && j.error.message) || 'HTTP ' + r.status };
    return { ok: true, text: j.text || '' };
  } catch (err) { return { ok: false, error: err.message }; }
});

/* ---------------- accounts: stay signed in, see which sites you're signed in to ---------------- */
const SITES = [
  { id: 'google', name: 'Google (Gmail, YouTube, Drive…)', url: 'https://accounts.google.com/', login: 'https://accounts.google.com/ServiceLogin', domain: '.google.com', cookies: ['SID', '__Secure-1PSID'] },
  { id: 'gmail', name: 'Gmail', url: 'https://mail.google.com/', login: 'https://accounts.google.com/ServiceLogin?service=mail&continue=https://mail.google.com/', domain: '.google.com', cookies: ['SID', '__Secure-1PSID'] },
  { id: 'youtube', name: 'YouTube', url: 'https://www.youtube.com/', login: 'https://www.youtube.com/signin', domain: '.youtube.com', cookies: ['LOGIN_INFO', 'SID'] },
  { id: 'capcut', name: 'CapCut', url: 'https://www.capcut.com/my-edit', login: 'https://www.capcut.com/login', domain: '.capcut.com', cookies: ['sessionid', 'sid_tt', 'sessionid_ss'] },
  { id: 'github', name: 'GitHub', url: 'https://github.com/', login: 'https://github.com/login', domain: 'github.com', cookies: ['logged_in=yes', 'user_session'] },
  { id: 'instagram', name: 'Instagram', url: 'https://www.instagram.com/', login: 'https://www.instagram.com/accounts/login/', domain: '.instagram.com', cookies: ['sessionid'] },
  { id: 'facebook', name: 'Facebook', url: 'https://www.facebook.com/', login: 'https://www.facebook.com/login', domain: '.facebook.com', cookies: ['c_user'] },
  { id: 'tiktok', name: 'TikTok', url: 'https://www.tiktok.com/', login: 'https://www.tiktok.com/login', domain: '.tiktok.com', cookies: ['sessionid', 'sid_tt'] },
  { id: 'x', name: 'X (Twitter)', url: 'https://x.com/home', login: 'https://x.com/i/flow/login', domain: '.x.com', cookies: ['auth_token'] },
  { id: 'linkedin', name: 'LinkedIn', url: 'https://www.linkedin.com/feed/', login: 'https://www.linkedin.com/login', domain: '.linkedin.com', cookies: ['li_at'] },
  { id: 'flow', name: 'Google Flow (AI video & images)', url: 'https://flow.google.com/', login: 'https://flow.google.com/', domain: '.google.com', cookies: ['SID', '__Secure-1PSID'] },
  { id: 'whatsapp', name: 'WhatsApp Web', url: 'https://web.whatsapp.com/', login: 'https://web.whatsapp.com/', domain: 'web.whatsapp.com', cookies: [], storage: true }
];
async function accountsStatus() {
  const ses = session.fromPartition(PARTITION);
  const out = [];
  for (const s of SITES) {
    let signedIn = false;
    if (s.storage) {
      // WhatsApp keeps its login in site storage, not cookies
      try { signedIn = fs.existsSync(path.join(app.getPath('userData'), 'Partitions', 'main', 'IndexedDB', 'https_web.whatsapp.com_0.indexeddb.leveldb')); } catch {}
    } else {
      const list = await ses.cookies.get({ domain: s.domain.replace(/^\./, '') }).catch(() => []);
      signedIn = s.cookies.some(c => { const [n, v] = c.split('='); return list.some(k => k.name === n && (!v || k.value === v) && k.value); });
    }
    out.push({ id: s.id, name: s.name, url: s.url, login: s.login, signedIn });
  }
  let google = [];
  if (out[0].signedIn) {
    try {
      const r = await ses.fetch('https://accounts.google.com/ListAccounts?gpsia=1&source=ChromiumBrowser&json=standard', { method: 'POST' });
      const t = await r.text(); const j = JSON.parse(t.replace(/^\)\]\}'/, ''));
      // keep each account's position: it is the number Google sites use (/u/0, /u/1 … or ?authuser=)
      google = (j[1] || []).map((a, i) => ({ name: a[2] || '', email: a[3] || '', index: typeof a[7] === 'number' ? a[7] : i, signedOut: !!a[14] })).filter(a => a.email && !a.signedOut);
    } catch {}
  }
  return { sites: out, google };
}
ipcMain.handle('accounts', () => accountsStatus());
/* ---------------- talk to your AI: what the owner says goes into that AI's own conversation ----------------
   Uses the same route as MiniNet's wake-ups (desktop-wake.js): the AI desktop app (Claude Desktop / Codex) is shown
   the conversation and the message is put in its box and sent — no keyboard or clipboard is used. */
ipcMain.handle('voice-targets', async (e) => {
  if (e.sender !== (win && win.webContents)) throw new Error('Not allowed');
  const desk = require('./desktop-wake'); const out = [];
  let homes = {}; try { homes = agent._wake._test.homes() || {}; } catch {}
  const recent = new Map(); try { for (const m of agent.listMissions()) if (!recent.has(m.client)) recent.set(String(m.client).toLowerCase(), m.startedAt || 0); } catch {}
  const known = Object.entries(homes).filter(([, h]) => h && h.app).sort(([a], [b]) => (recent.get(b) || 0) - (recent.get(a) || 0));
  for (const [who, h] of known.slice(0, 4)) out.push({ id: 'home:' + who, label: who.replace(/\b\w/g, c => c.toUpperCase()), sub: (h.title || 'its conversation') + ' · ' + desk.LABEL[h.app], kind: 'home', who });
  if (process.platform === 'win32') {
    out.push({ id: 'claude-open', label: 'Claude', sub: 'the chat open in Claude Desktop', kind: 'claude-open' });
    try { const fs2 = require('fs'), p2 = require('path'), os2 = require('os'); if (fs2.existsSync(p2.join(process.env.CODEX_HOME || p2.join(os2.homedir(), '.codex'), 'sessions'))) out.push({ id: 'codex-latest', label: 'Codex', sub: 'your latest Codex thread', kind: 'codex-latest' }); } catch {}
  }
  return out;
});
ipcMain.handle('voice-send', async (e, { target, text }) => {
  if (e.sender !== (win && win.webContents)) throw new Error('Not allowed');
  const msg = String(text || '').trim().slice(0, 4000); if (!msg) return { ok: false, error: 'Nothing to send' };
  const desk = require('./desktop-wake');
  let home = null;
  try {
    if (target && target.kind === 'home') { const homes = agent._wake._test.homes() || {}; home = homes[target.who]; }
    else if (target && target.kind === 'claude-open') {
      const st = await desk.look('claude');
      if (!st || !st.running) return { ok: false, error: 'Claude Desktop is not open. Open it on the chat you want, then try again.' };
      home = desk.claudeHome(st.url, st.title);
      if (!home) return { ok: false, error: 'Open a chat in Claude Desktop first (it is showing ' + (st.url || 'no chat') + ').' };
    } else if (target && target.kind === 'codex-latest') {
      const files = desk._test.rollouts().map(f => { try { return { f, t: fs.statSync(f).mtimeMs }; } catch { return null; } }).filter(Boolean).sort((a, b) => b.t - a.t);
      if (!files.length) return { ok: false, error: 'No Codex thread found on this computer.' };
      home = { ...desk.codexHome(desk._test.threadIdOf(files[0].f)), file: files[0].f };
    }
    if (!home) return { ok: false, error: 'That AI\'s conversation is not known any more.' };
    const marker = 'mnv' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);   // never in any chat: lets a repeat send through
    const r = await desk.wake(home, '🎤 ' + msg, marker);
    startLog('voice message sent to ' + desk.LABEL[home.app]);
    return { ok: true, where: (home.title || r.title || 'its conversation') + ' in ' + desk.LABEL[home.app] };
  } catch (err) { return { ok: false, error: String(err.message || err).replace(/^.*?: /, '') }; }
});

/* ---------------- free voice input: Whisper running on this computer (whisper.cpp), no API key ---------------- */
const VOICE = { dir: () => path.join(app.getPath('userData'), 'whisper'), busy: null };
const WHISPER_ZIP = 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2/whisper-bin-x64.zip';
const WHISPER_MODELS = { base: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin', small: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin' };
function findFile(dir, name) { try { for (const f of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, f.name); if (f.isDirectory()) { const r = findFile(p, name); if (r) return r; } else if (f.name.toLowerCase() === name) return p; } } catch {} return null; }
function voiceCli() { return findFile(path.join(VOICE.dir(), 'bin'), 'whisper-cli.exe') || findFile(path.join(VOICE.dir(), 'bin'), 'main.exe'); }
function voiceModel() { for (const m of ['small', 'base']) { const f = path.join(VOICE.dir(), `ggml-${m}.bin`); if (fs.existsSync(f) && fs.statSync(f).size > 5e7) return f; } return null; }
function voiceEmit(x) { win && !win.isDestroyed() && win.webContents.send('voice-progress', x); }
async function fetchTo(url, file, label) {
  const r = await fetch(url); if (!r.ok) throw new Error(label + ': download failed (HTTP ' + r.status + ')');
  const total = +r.headers.get('content-length') || 0; const tmp = file + '.part'; const out = fs.createWriteStream(tmp); let got = 0, last = 0;
  for await (const c of r.body) { out.write(c); got += c.length; if (Date.now() - last > 500) { voiceEmit({ label, pct: total ? Math.round(got / total * 100) : 0 }); last = Date.now(); } }
  await new Promise(ok => out.end(ok)); fs.renameSync(tmp, file);
}
async function voiceInstall(model = 'base') {
  if (VOICE.busy) return VOICE.busy;
  VOICE.busy = (async () => {
    const d = VOICE.dir(); fs.mkdirSync(d, { recursive: true });
    if (!voiceCli()) {
      const zip = path.join(d, 'whisper.zip'); await fetchTo(WHISPER_ZIP, zip, 'Voice engine');
      const bin = path.join(d, 'bin'); fs.mkdirSync(bin, { recursive: true });
      await new Promise((ok, bad) => execFile('tar', ['-xf', zip, '-C', bin], err => err ? bad(new Error('Could not unpack the voice engine: ' + err.message)) : ok()));
      try { fs.unlinkSync(zip); } catch {}
      if (!voiceCli()) throw new Error('The voice engine did not unpack correctly.');
    }
    const mf = path.join(d, `ggml-${model}.bin`);
    if (!fs.existsSync(mf)) await fetchTo(WHISPER_MODELS[model] || WHISPER_MODELS.base, mf, 'Voice model');
    voiceEmit({ label: 'ready', pct: 100 });
    return { ok: true };
  })().finally(() => { VOICE.busy = null; });
  return VOICE.busy;
}
ipcMain.handle('voice', async (e, op, a = {}) => {
  if (op === 'status') return { installed: !!(voiceCli() && voiceModel()), model: voiceModel() ? path.basename(voiceModel()) : null, installing: !!VOICE.busy };
  if (op === 'install') { try { return await voiceInstall(a.model); } catch (err) { return { ok: false, error: err.message }; } }
  if (op === 'transcribe') {
    if (!voiceCli() || !voiceModel()) { const r = await voiceInstall().catch(err => ({ ok: false, error: err.message })); if (r && r.ok === false) return r; }
    const wav = path.join(os.tmpdir(), 'mininet-voice-' + Date.now() + '.wav');
    fs.writeFileSync(wav, Buffer.from(a.wav));
    const threads = String(Math.max(2, Math.min(8, os.cpus().length)));
    const args = ['-m', voiceModel(), '-f', wav, '-l', a.lang || 'auto', '-nt', '-np', '-t', threads, '-bs', '1', '-bo', '1', ...(a.translate ? ['-tr'] : [])];
    const runWith = cli => new Promise(res => execFile(cli, args, { windowsHide: true, timeout: 180000, maxBuffer: 4e6, cwd: path.dirname(cli) }, (err, stdout, stderr) => res({ err, stdout, stderr })));
    const r = await runWith(voiceCli());
    try { fs.unlinkSync(wav); } catch {}
    if (r.err) return { ok: false, error: 'Voice engine error: ' + (String(r.stderr || r.err.message).split('\n').filter(Boolean).slice(-2).join(' ')).slice(0, 300) };
    return { ok: true, text: String(r.stdout).replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim() };
  }
  return null;
});
/* ---------------- Codex chat (OpenAI Codex CLI on this laptop, driving MiniNet through its MCP tools) ---------------- */
const codexRun = { proc: null, thread: null };
function codexDir() { const d = path.join(app.getPath('home'), 'MiniNetCodex'); fs.mkdirSync(d, { recursive: true }); return d; }
function codexExe() {
  const cands = [path.join(process.env.LOCALAPPDATA || '', 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe'), 'codex'];
  return cands.find(c => c === 'codex' || fs.existsSync(c));
}
function codexSend(ev) { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('codex-event', ev); }
let codexWin = null;
function openCodexWindow() {
  if (codexWin && !codexWin.isDestroyed()) { if (codexWin.isMinimized()) codexWin.restore(); codexWin.show(); codexWin.focus(); return; }
  const csz = fitSize(720, 780);
  codexWin = new BrowserWindow({ width: csz.width, height: csz.height, center: true, minWidth: 420, minHeight: 420, title: 'MiniNet Codex', backgroundColor: '#120d33', frame: false, icon: path.join(__dirname, 'icon.ico'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false } });
  codexWin.loadFile(path.join(__dirname, 'codex.html'));
  codexWin.on('closed', () => { codexWin = null; });
}
// a desktop icon that opens the Codex chat window straight away (made once)
function makeCodexShortcut() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  try {
    const flag = path.join(app.getPath('userData'), '.codex-shortcut-v1'); if (fs.existsSync(flag)) return;
    const lnk = path.join(app.getPath('desktop'), 'MiniNet Codex.lnk');
    shell.writeShortcutLink(lnk, 'create', { target: process.execPath, args: '--codex', icon: process.execPath, iconIndex: 0, description: 'Chat with Codex — it works in MiniNet Browser' });
    fs.writeFileSync(flag, String(Date.now()));
  } catch (err) { console.error('shortcut', err); }
}
const LIMIT_RE = /usage limit|rate limit|quota|limit reached|exceeded your|too many requests|try again (in|at|after)|upgrade to (pro|plus)/i;
// when Codex hits its limit, MiniNet's own AI (Orbit, e.g. the free local model) carries on with the same job
async function codexFallback(text) {
  try {
    const r = await shellReq('helper', { op: 'start', task: 'The owner asked Codex this, but Codex reached its usage limit, so you take over and do it fully: ' + text + '\nWhen finished, reply with a short report.', by: 'Codex (limit reached)' }, 60000);
    const name = r && r.started; if (!name) throw new Error('helper did not start');
    for (let i = 0; i < 180; i++) {
      await new Promise(z => setTimeout(z, 5000));
      const list = await shellReq('helper', { op: 'list' }, 30000).catch(() => []);
      const h = (list || []).find(x => x.name === name);
      if (h && h.status !== 'running') { codexSend({ type: 'fallback-report', text: h.report || h.error || h.status }); return; }
    }
    codexSend({ type: 'fallback-report', text: 'Orbit is still working on it — check the Orbit panel in MiniNet.' });
  } catch (err) { codexSend({ type: 'error', message: 'Could not hand the job to Orbit: ' + err.message }); }
}
// Runs Codex once with a prompt: in MiniNet's own Codex conversation, or (last:true) in the newest Codex session on this
// computer — the one an AI was in when it asked to be woken. Resolves when Codex finishes.
function codexStart(prompt, a = {}) {
  return new Promise(resolveRun => {
  const common = ['--json', '--skip-git-repo-check', '-c', 'sandbox_mode="workspace-write"', ...(a.model && /^[\w.\-]+$/.test(a.model) ? ['-m', String(a.model)] : []), ...(/^(low|medium|high|xhigh)$/.test(a.effort || '') ? ['-c', `model_reasoning_effort="${a.effort}"`] : [])];
  let hitLimit = false;
  const args = a.last ? ['exec', 'resume', '--last', ...common, '-'] : codexRun.thread ? ['exec', 'resume', codexRun.thread, ...common, '-'] : ['exec', ...common, '-C', codexDir(), '-'];
  const p = spawn(codexExe(), args, { cwd: codexDir(), windowsHide: true, env: process.env });
  codexRun.proc = p; codexSend({ type: 'start' });
  p.stdin.end(prompt);
  let buf = '', err = '';
  p.stdout.on('data', d => {
    buf += String(d); const lines = buf.split('\n'); buf = lines.pop();
    for (const l of lines) { let j; try { j = JSON.parse(l); } catch { continue; }
      if (j.type === 'thread.started' && j.thread_id) { codexRun.thread = j.thread_id; try { fs.writeFileSync(path.join(codexDir(), '.mininet-thread'), j.thread_id); } catch {} }
      const msg = (j.error && j.error.message) || j.message || (j.item && j.item.type === 'error' && j.item.message) || '';
      if (!hitLimit && msg && LIMIT_RE.test(msg)) { hitLimit = true; codexSend({ type: 'limit', message: msg }); }
      codexSend(j); }
  });
  p.stderr.on('data', d => { err += String(d); if (err.length > 4000) err = err.slice(-4000); });
  p.on('error', er => { codexRun.proc = null; codexSend({ type: 'error', message: 'Could not start Codex: ' + er.message + '. Is the Codex CLI installed and signed in?' }); resolveRun({ ok: false, error: er.message }); });
  p.on('exit', code => { codexRun.proc = null; const tail = err.split('\n').filter(x => x.trim() && !/Reading additional input/.test(x)).slice(-3).join(' ');
    if (!hitLimit && code && LIMIT_RE.test(tail)) { hitLimit = true; codexSend({ type: 'limit', message: tail.slice(0, 300) }); }
    codexSend({ type: 'end', code, limit: hitLimit, error: code ? (tail || 'Codex stopped (code ' + code + ')') : '' }); resolveRun({ ok: !code, error: code ? tail : '' }); });
  });
}
ipcMain.handle('codex', async (e, op, a = {}) => {
  if (op === 'status') { try { codexRun.thread = codexRun.thread || fs.readFileSync(path.join(codexDir(), '.mininet-thread'), 'utf8').trim() || null; } catch {} return { running: !!codexRun.proc, thread: codexRun.thread, exe: codexExe(), dir: codexDir() }; }
  if (op === 'new') { codexRun.thread = null; try { fs.unlinkSync(path.join(codexDir(), '.mininet-thread')); } catch {} return true; }
  if (op === 'stop') { const p = codexRun.proc; if (p) { if (process.platform === 'win32') execFile('taskkill', ['/T', '/F', '/PID', String(p.pid)], () => {}); else p.kill(); } return true; }
  if (op === 'open-window') { openCodexWindow(); return true; }
  if (op === 'show-browser') { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } return true; }
  if (op === 'win') { const w = BrowserWindow.fromWebContents(e.sender); if (w) { if (a.op === 'min') w.minimize(); if (a.op === 'close') w.close(); } return true; }
  if (op === 'fallback') { codexFallback(String(a.text || '')); return true; }
  if (op !== 'send') return null;
  if (codexRun.proc) throw new Error('Codex is still working — wait or press Stop.');
  const prompt = String(a.text || '').trim(); if (!prompt) return false;
  codexStart(prompt, a);
  return true;
});
ipcMain.handle('business', async (e, op, a = {}) => {
  const biz = agent.biz;
  if (op === 'data') return biz.panelData();
  if (op === 'save') return biz.saveSettings(a);
  if (op === 'confirm') return biz.confirmOwner(a.dealId);
  if (op === 'test-alerts') { try { const r = await biz.gmailSearch(biz.settings().alertSenders.map(x => 'from:' + x.replace(/^@/, '')).join(' OR '), { open: 2 }); return { ok: true, found: r.rows.length, sample: r.opened.map(m => ({ from: m.from, trusted: biz.trustedSender(m.from), subject: m.subject, date: m.date, parsed: biz.parseAlert(m.subject + '\n' + m.body) })) }; } catch (err) { return { ok: false, error: err.message }; } }
  return null;
});
// The owner presses "Use the token from the ngrok page": find it on their open ngrok dashboard tab
ipcMain.handle('ngrok-token-from-page', async () => {
  for (const wc of webContents.getAllWebContents()) {
    if (wc.getType() !== 'webview' || !/^https:\/\/dashboard\.ngrok\.com\//.test(wc.getURL())) continue;
    const t = await wc.executeJavaScript(`(() => { const txt = [document.body.innerText, ...[...document.querySelectorAll('input,textarea,code,pre')].map(e => e.value || e.textContent)].join(' '); const m = txt.match(/\\b[0-9][A-Za-z0-9]{20,40}_[A-Za-z0-9]{15,40}\\b/); return m ? m[0] : null; })()`).catch(() => null);
    if (t) return { token: t };
    return { error: 'The ngrok page is open but the token is hidden. Press the eye / "Show" button next to your Authtoken on that page, then try again.' };
  }
  return { error: 'Open your ngrok dashboard first (Your Authtoken page), then press this again.' };
});
ipcMain.handle('clipboard-read', () => clipboard.readText());
ipcMain.handle('account-signout', async (e, id) => {
  const s = SITES.find(x => x.id === id); if (!s || s.storage) return false;
  const ses = session.fromPartition(PARTITION);
  const list = await ses.cookies.get({ domain: s.domain.replace(/^\./, '') });
  for (const c of list) await ses.cookies.remove((c.secure ? 'https://' : 'http://') + c.domain.replace(/^\./, '') + c.path, c.name).catch(() => {});
  return true;
});

// "Keep me signed in": sites that use session-only cookies would sign you out every time the browser closes.
// Save them (encrypted) when the browser closes and put them back when it opens.
function keepFile() { return path.join(app.getPath('userData'), 'kept-sessions.bin'); }
// Only the sites in the Accounts list are kept signed in this way. Banks and payment sites use session-only cookies on
// purpose (closing the browser signs you out), so those are never saved to disk or brought back.
function keepCookie(c) {
  const d = String(c.domain || '').replace(/^\./, '').toLowerCase();
  return SITES.some(s => { const base = s.domain.replace(/^\./, '').toLowerCase(); return d === base || d.endsWith('.' + base); });
}
async function saveSessionCookies() {
  try {
    const ses = session.fromPartition(PARTITION);
    await ses.cookies.flushStore();
    const all = (await ses.cookies.get({})).filter(c => c.session && c.value && c.value.length < 4096 && keepCookie(c)).slice(0, 3000);
    const json = JSON.stringify({ t: Date.now(), cookies: all });
    fs.writeFileSync(keepFile(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(json) : Buffer.from(json));
  } catch (e) { console.error('keep sessions', e.message); }
}
async function restoreSessionCookies() {
  try {
    const buf = fs.readFileSync(keepFile());
    const { t, cookies } = JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString('utf8'));
    if (Date.now() - t > 30 * 864e5) return;   // older than 30 days: let them go
    const ses = session.fromPartition(PARTITION);
    for (const c of cookies) {
      if (!keepCookie(c)) continue;   // files saved by older versions may still hold bank sessions: drop them
      const host = c.domain.replace(/^\./, '');
      const d = { url: (c.secure ? 'https://' : 'http://') + host + (c.path || '/'), name: c.name, value: c.value, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite, expirationDate: Date.now() / 1000 + 14 * 86400 };
      if (c.domain.startsWith('.')) d.domain = c.domain;
      if (c.name.startsWith('__Host-')) delete d.domain;
      await ses.cookies.set(d).catch(() => {});
    }
  } catch {}
}
let savedOnQuit = false;
// on quit: save sign-in cookies AND flush site storage (WhatsApp keeps its login in IndexedDB) before closing
async function saveEverything() { await saveSessionCookies().catch(() => {}); try { await session.fromPartition(PARTITION).flushStorageData(); } catch {} }
app.on('before-quit', e => { if (savedOnQuit) return; e.preventDefault(); savedOnQuit = true; Promise.race([saveEverything(), new Promise(r => setTimeout(r, 8000))]).finally(() => app.quit()); });
setInterval(() => { try { session.fromPartition(PARTITION).flushStorageData(); } catch {} }, 60000);   // also every minute, in case of a power cut
setInterval(saveSessionCookies, 5 * 60 * 1000).unref?.();   // also every 5 minutes, in case the laptop switches off

/* ---------------- start ---------------- */
function startLog(line) { try { let dir; try { dir = app.getPath('userData'); } catch { dir = path.join(process.env.APPDATA || os.homedir(), 'MiniNet Browser'); } const f = path.join(dir, 'startup.log'); if (fs.existsSync(f) && fs.statSync(f).size > 200000) fs.renameSync(f, f + '.old'); fs.appendFileSync(f, new Date().toISOString() + ' ' + line + '\n'); } catch {} }
app.whenReady().then(async () => {
  startLog('start v' + app.getVersion() + ' args=' + JSON.stringify(process.argv.slice(1)));
  { const u0 = process.argv.find(a => /^https?:\/\//.test(a)); if (u0) handOffAppSignIn(u0); }   // an app's Google sign-in that started MiniNet
  setupSession();
  { let t; await Promise.race([restoreSessionCookies().catch(e => startLog('ERROR sign-ins ' + e.message)), new Promise(r => { t = setTimeout(() => { startLog('restoring sign-ins took over 20 s — carrying on'); r(); }, 20000); })]); clearTimeout(t); }
  startLog('sign-ins restored');
  try { ext.init(app.getPath('userData')); } catch (err) { startLog('ERROR extensions ' + err.message); }
  try { writeBridge(); } catch (err) { console.error('bridge', err); }
  createWindow();
  // identity vault (MAIS): credential broker in its own process; owner-only management through this window
  try { require('./identity').init({ userData: app.getPath('userData'), shellWc: () => win && !win.isDestroyed() ? win.webContents : null, log: startLog, ext, notifyShell: (ch, d) => win && !win.isDestroyed() && win.webContents.send(ch, d) }); } catch (err) { startLog('ERROR identity vault ' + err.message); }
  makeTray();
  try { initMail(); } catch (err) { startLog('ERROR mail ' + err.message); }
  try { makeCodexShortcut(); } catch (err) { startLog('ERROR codex shortcut ' + err.message); }
  if (process.argv.includes('--codex')) { win.once('ready-to-show', () => win.minimize()); setTimeout(() => { if (win && !win.isMinimized()) win.minimize(); }, 2500); openCodexWindow(); }
  agent.init({
    userData: app.getPath('userData'),
    shell: shellReq,
    onEvent: ev => win && win.webContents.send('agent-event', ev),
    accounts: () => accountsStatus(),
    popups: () => popupList(),
    mail,
    quit: () => { tunnelLog('closing for update/restart'); setTimeout(() => app.quit(), 200); },
    relaySetup: () => relaySetup()
  });
  startLog('AI control ready on port ' + agent.getConfig().port);
  // AI apps set up before the data folder moved (e.g. Codex) still read the old settings file: keep those copies current
  const syncOld = () => { if (!DATA.dir || !DATA.own) return; const cur = path.join(app.getPath('userData'), 'agent.json'); for (const d of oldDataDirs()) { const f = path.join(d, 'agent.json'); try { if (fs.existsSync(f) && fs.readFileSync(f, 'utf8') !== fs.readFileSync(cur, 'utf8')) { fs.copyFileSync(cur, f); startLog('updated old settings copy ' + f); } } catch {} } };
  syncOld(); agent.onConfigSaved(syncOld, 'old-copies');
  // One-time notice (v1.19): public AI links no longer carry the master key, so anyone who set one up must copy the new link
  try {
    const flag = path.join(app.getPath('userData'), '.notice-link-v119');
    const t = tunnelConf();
    if (!fs.existsSync(flag) && (t.on || t.relayUrl || getNgrokKey())) {
      win.webContents.once('did-finish-load', () => setTimeout(() => win && !win.isDestroyed() && win.webContents.send('notice', { id: 'link-v119',
        title: 'Your AI connector link changed',
        text: 'For your safety, the internet link no longer contains your master key. If you pasted a MiniNet link into Claude.ai, ChatGPT or another AI app, copy the new link from AI control and paste it there once.',
        action: { label: 'Open AI control', panel: 'agents' } }), 2500));
      fs.writeFileSync(flag, String(Date.now()));
    }
  } catch (e) { startLog('notice ' + e.message); }
  if (tunnelConf().on) setTimeout(() => { tunnelLog('auto-start ' + tunnelConf().provider); tunnelStart(); }, 3000);   // reopen the connector link if it was on
  else startLog('the always-on link is not switched on in this data folder (' + app.getPath('userData') + ')');
  // watchdog: a link that is switched on must be running. If starting it failed (no internet yet at sign-in, a
  // file not ready, anything), try again every 2 minutes instead of staying offline until someone restarts MiniNet.
  setInterval(() => {
    if (!tunnelConf().on || tunnel.proc) return;
    tunnelLog('watchdog: link is on but not running — starting it again'); tunnelStart();
  }, 120000);
  // after sleep or when power changes: reconnect the always-on link at once instead of waiting for its next ping
  powerMonitor.on('resume', () => { tunnelLog('woke from sleep'); const p = tunnel.proc; if (p && p.relay) p.relay.kick(); });
  powerMonitor.on('unlock-screen', () => { const p = tunnel.proc; if (p && p.relay) p.relay.kick(); });
  powerMonitor.on('on-ac', keepAwake); powerMonitor.on('on-battery', keepAwake);
  try { const hw = require('./headless-wake'); hw.setMcp(mcpStdioEntry(), path.join(app.getPath('userData'), 'wake')); hw.refreshClaudeAuth().then(keepAwake).catch(() => {}); } catch (e) { startLog('ERROR headless ' + e.message); }
  try { loadAway(); if (away.on) { if (!loginItem()) loginItem(true); startWatchdog(); startLog('away mode is on' + (process.argv.includes('--from-watchdog') ? ' (started again by the watchdog)' : '')); } } catch (e) { startLog('ERROR away ' + e.message); }
  setInterval(keepAwake, 60000); keepAwake();
});
app.on('window-all-closed', () => app.quit());
