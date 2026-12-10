/* MiniNet Browser — browser UI */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MININET = new URL('mininet/MiniNet.html', location.href).href;
const START = new URL('start.html', location.href).href;
const PARTITION = 'persist:main';

/* ---------------- stored data ---------------- */
function load(k, d) { try { const v = JSON.parse(localStorage.getItem('mb.' + k)); return v ?? d; } catch { return d; } }
function store(k, v) { try { localStorage.setItem('mb.' + k, JSON.stringify(v)); } catch {} }
const settings = Object.assign({
  theme: 'sunset', engine: 'google', home: 'start', homeUrl: '', startup: 'restore',
  adblock: true, datasaver: false, bookbar: true, sidebar: true, followAI: true, sleepAfter: 10
}, load('settings', {}));
let bookmarks = load('bookmarks', [
  { url: 'mini://home.mini', title: 'MiniNet Chat' },
  { url: 'https://www.google.com/', title: 'Google' },
  { url: 'https://www.youtube.com/', title: 'YouTube' },
  { url: 'https://web.whatsapp.com/', title: 'WhatsApp' },
  { url: 'https://en.wikipedia.org/', title: 'Wikipedia' },
  { url: 'https://github.com/', title: 'GitHub' }
]);
let sideSites = load('sideSites', [
  { url: 'https://web.whatsapp.com/', title: 'WhatsApp' },
  { url: 'https://www.youtube.com/', title: 'YouTube' },
  { url: 'https://mail.google.com/', title: 'Gmail' },
  { url: 'https://x.com/', title: 'X' }
]);
// pin the creator & social apps once (CapCut, Instagram, Facebook, GitHub)
if (!load('sideV4', false)) { if (!sideSites.some(s => /mail\.google\.com/.test(s.url))) sideSites.push({ url: 'https://mail.google.com/', title: 'Gmail' }); store('sideSites', sideSites); store('sideV4', true); }
if (!load('sideV3', false)) { [['https://flow.google.com/', 'Google Flow']].forEach(([url, title]) => { if (!sideSites.some(s => s.title === title)) sideSites.push({ url, title }); }); store('sideSites', sideSites); store('sideV3', true); }
if (!load('sideV2', false)) { [['https://www.capcut.com/my-edit', 'CapCut'], ['https://www.instagram.com/', 'Instagram'], ['https://www.facebook.com/', 'Facebook'], ['https://github.com/', 'GitHub']].forEach(([url, title]) => { if (!sideSites.some(s => s.title === title)) sideSites.push({ url, title }); }); store('sideSites', sideSites); store('sideV2', true); }
let history = load('history', []);
let downloads = load('downloads', []);
// downloads still "progressing" from an earlier run can't be running any more: show them as interrupted (Retry starts them again);
// one row per saved file — the same file never shows twice
downloads = downloads.map(d => d.status === 'progressing' || d.status === 'paused' ? { ...d, status: 'interrupted', stale: true } : d)
  .filter((d, i, a) => a.findIndex(x => (x.path && x.path === d.path) || x.id === d.id) === i);
const blocked = { ad: 0, data: 0 };
function saveSettings() { store('settings', settings); window.app.settings({ adblock: settings.adblock, datasaver: settings.datasaver }); applySettings(); }

const ENGINES = {
  google: { name: 'Google', q: 'https://www.google.com/search?q=' },
  bing: { name: 'Bing', q: 'https://www.bing.com/search?q=' },
  duck: { name: 'DuckDuckGo', q: 'https://duckduckgo.com/?q=' },
  brave: { name: 'Brave Search', q: 'https://search.brave.com/search?q=' }
};

/* ---------------- address helpers ---------------- */
function startUrl() { return START + '?engine=' + settings.engine; }
function homeUrl() {
  if (settings.home === 'mininet') return resolve('mini://home.mini');
  if (settings.home === 'custom' && settings.homeUrl) return resolve(settings.homeUrl);
  return startUrl();
}
function resolve(input) {
  let s = String(input || '').trim();
  if (!s) return startUrl();
  if (/^mini:\/\//i.test(s) || /^[a-z0-9-]+\.mini([/?#].*)?$/i.test(s)) {
    s = s.replace(/^mini:\/\//i, '');
    return MININET + '?embedded=1#' + encodeURIComponent(s);
  }
  if (/^(https?|file|data):/i.test(s)) return s;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/.*)?$/i.test(s)) return 'http://' + s;
  if (!/\s/.test(s) && /^[^/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(s)) return 'https://' + s;
  return ENGINES[settings.engine].q + encodeURIComponent(s);
}
function display(url) {
  if (!url) return '';
  if (url.startsWith(START)) return '';
  if (url.startsWith(MININET)) {
    const h = url.split('#')[1] || 'home.mini';
    return 'mini://' + decodeURIComponent(h);
  }
  return url;
}
// a site's own letter on a colour of its own — shown when its icon can't be loaded (offline, blocked, slow internet)
function letterIcon(u) {
  let h = ''; try { h = new URL(/^[a-z]+:\/\//i.test(u) ? u : 'https://' + u).hostname.replace(/^www\./, ''); } catch { h = String(u || '?'); }
  const ch = (h.split('.').slice(-2, -1)[0] || h || '?')[0].toUpperCase();
  let n = 0; for (const c of h) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  const hue = n % 360;
  return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="hsl(${hue},62%,46%)"/><text x="16" y="21.5" text-anchor="middle" font-family="Segoe UI,system-ui,sans-serif" font-size="17" font-weight="700" fill="#fff">${ch}</text></svg>`);
}
function siteName(u) { try { const x = new URL(u); if (!/^https?:$/.test(x.protocol)) return ''; return x.hostname.replace(/^www\./, '') + (x.pathname.length > 1 ? x.pathname.replace(/\/$/, '').slice(0, 30) : ''); } catch { return ''; } }
function favicon(url) {
  if (!url) return 'icon.png';
  if (url.startsWith('mini://') || url.startsWith(MININET) || url.startsWith(START)) return 'icon.png';
  try { return 'https://www.google.com/s2/favicons?sz=64&domain=' + new URL(url).hostname; } catch { return 'icon.png'; }
}

/* ---------------- tabs ---------------- */
let tabs = [], active = null, closed = [];
const aiActing = new Map();   // tab id -> { n: AI actions running there now, end: when the last one finished }
let seq = 0;
// asleep: the tab keeps its place, title and icon but has no page running (no memory, no CPU) until it is opened
function newTab(url, { background = false, after = true, asleep = false, title = '', fav = null } = {}) {
  const t = { id: ++seq, url: url || startUrl(), title: title || 'New tab', fav, loading: !asleep, zoom: 0, seen: Date.now(), born: Date.now() };
  if (asleep && (background || active)) { t.asleep = true; t.loading = false; t.wv = document.createElement('webview'); }
  else mountWebview(t);
  const idx = after && active ? tabs.indexOf(active) + 1 : tabs.length;
  tabs.splice(idx, 0, t);
  if (!background || (!active && !t.asleep)) activate(t); else renderTabs();
  saveSession();
  return t;
}
function mountWebview(t) {
  const wv = document.createElement('webview');
  wv.setAttribute('partition', PARTITION);
  wv.setAttribute('allowpopups', '');
  wv.setAttribute('webpreferences', 'contextIsolation=yes');
  wv.src = t.url;
  if (t === active) wv.classList.add('on');
  t.wv = wv; t.asleep = false; t.loading = true;
  $('#views').appendChild(wv);
  wireWebview(t);
}
// Sleep: the page is closed to free memory; the tab stays. It wakes (reloads) when opened or when an AI uses it.
const NEVER_SLEEP = /^https:\/\/(web\.whatsapp\.com|web\.telegram\.org|app\.slack\.com|discord\.com\/channels|meet\.google\.com|teams\.microsoft\.com|.*\.zoom\.us)\//i;
function canSleep(t) {
  if (t.asleep || t === active || t.agent || NEVER_SLEEP.test(t.url || '') || (t.url || '').startsWith(START)) return false;
  try { if (t.wv.isCurrentlyAudible()) return false; } catch {}
  return true;
}
function sleepTab(t) {
  if (!canSleep(t)) return false;
  try { t.wv.remove(); } catch {}
  t.wv = document.createElement('webview'); t.asleep = true; t.loading = false;
  renderTabs(); return true;
}
function wakeTab(t) { if (t && t.asleep) { mountWebview(t); renderTabs(); } return t; }
setInterval(() => {
  const mins = +settings.sleepAfter; if (!mins) return;
  for (const t of tabs) if (!t.asleep && t !== active && Date.now() - (t.seen || 0) > mins * 60000) sleepTab(t);
}, 60000);
function activate(t) {
  if (typeof lastHuman === 'number' && Date.now() - lastHuman < 1200) t.mine = true;   // you opened it yourself
  if (active && active !== t) active.seen = Date.now();
  active = t; t.seen = Date.now();
  wakeTab(t);
  tabs.forEach(x => x.wv.classList.toggle('on', x === t));
  renderTabs(); updateToolbar();
  if (!t.url || t.url.startsWith(START)) setTimeout(() => $('#addr').focus(), 30);
  saveSession();
}
function closeTab(t) {
  const i = tabs.indexOf(t); if (i < 0) return;
  closed.push(t.url); if (closed.length > 25) closed.shift();
  t.wv.remove(); tabs.splice(i, 1);
  if (!tabs.length) { newTab(); return; }
  if (active === t) activate(tabs[Math.min(i, tabs.length - 1)]); else renderTabs();
  saveSession();
}
function renderTabs() {
  const box = $('#tabs');
  const narrow = tabs.length > 9;
  box.innerHTML = '';
  tabs.forEach(t => {
    const el = document.createElement('div');
    el.className = 'tab' + (t === active ? ' on' : '') + (narrow ? ' narrow' : '') + (t.agent ? ' agent' : '') + (t.asleep ? ' asleep' : '') + (t.by && !t.mine ? ' byai' : '');
    if (t.agent) el.style.setProperty('--agc', t.agentColor || '#2dd4bf');
    el.title = t.title + '\n' + display(t.url) + (t.asleep ? '\nSleeping to save memory — click to wake it' : '') + (t.by && !t.mine ? '\nOpened by ' + t.by + ' (closes by itself when it is done)' : '');
    el.innerHTML = (t.loading ? '<span class="spin"></span>' : `<img class="fav" src="${esc(t.fav || favicon(display(t.url) || t.url))}">`) +
      (t.agent ? `<span class="ag" style="background:${esc(t.agentColor || '#2dd4bf')}" title="${esc(t.agent)} is working in this tab">${esc(t.agent)}</span>` : '') +
      `<span class="tt">${esc(t.title)}</span><button class="x" title="Close tab (Ctrl+W)"><svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg></button>`;
    el.onmousedown = e => { if (e.button === 1) { e.preventDefault(); closeTab(t); } else if (e.button === 0 && !e.target.closest('.x')) { t.mine = true; activate(t); } };
    el.querySelector('.x').onclick = e => { e.stopPropagation(); closeTab(t); };
    const img = el.querySelector('img'); if (img) img.onerror = () => { img.onerror = null; img.src = letterIcon(display(t.url) || t.url); };
    box.appendChild(el);
    if (t === active) requestAnimationFrame(() => { try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch {} });
  });
  const n = $('#tabCount'); if (n) { n.textContent = tabs.length; n.parentElement.style.display = tabs.length > 6 ? '' : 'none'; }
  document.title = active ? active.title + ' — MiniNet Browser' : 'MiniNet Browser';
}
function wireWebview(t) {
  const wv = t.wv;
  wv.addEventListener('focus', () => { if (teamView && active !== t) activate(t); });
  const nav = (url) => { t.url = url; if (t === active) updateToolbar(); saveSession(); };
  wv.addEventListener('did-start-loading', () => { t.loading = true; renderTabs(); if (t === active) updateToolbar(); });
  wv.addEventListener('did-stop-loading', () => { t.loading = false; renderTabs(); if (t === active) updateToolbar(); });
  wv.addEventListener('did-navigate', e => { nav(e.url); t.fav = null; addHistory(e.url, t.title); });
  wv.addEventListener('did-navigate-in-page', e => { if (e.isMainFrame) { nav(e.url); if (e.url.startsWith(MININET)) addHistory(e.url, t.title); } });
  wv.addEventListener('page-title-updated', e => {
    t.title = e.title || display(t.url) || 'New tab';
    if (t.url.startsWith(START)) t.title = 'New tab';
    const h = history[0]; if (h && h.url === t.url) { h.title = t.title; storeHistory(); }
    renderTabs();
  });
  wv.addEventListener('page-favicon-updated', e => { if (e.favicons && e.favicons[0] && !t.url.startsWith('file:')) { t.fav = e.favicons[0]; renderTabs(); } });
  wv.addEventListener('did-fail-load', e => {
    if (!e.isMainFrame || e.errorCode === -3) return;
    const msg = `<html><body style="background:#0c0822;color:#f3efff;font-family:Segoe UI,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center">
      <div><div style="font-size:64px">🛰️</div><h2>This page can't be reached</h2><p style="color:#a69fcc">${esc(e.validatedURL)}<br>${esc(e.errorDescription)} (${e.errorCode})</p>
      <p style="color:#a69fcc">Check your internet or data connection, then press Reload.</p></div></body></html>`;
    wv.executeJavaScript(`document.open();document.write(${JSON.stringify(msg)});document.close();`).catch(() => {});
  });
  wv.addEventListener('enter-html-full-screen', () => document.body.classList.add('htmlfull'));
  wv.addEventListener('leave-html-full-screen', () => document.body.classList.remove('htmlfull'));
  wv.addEventListener('found-in-page', e => { const r = e.result; if (r.finalUpdate !== false) $('#findN').textContent = r.matches ? `${r.activeMatchOrdinal}/${r.matches}` : '0/0'; });
  wv.addEventListener('dom-ready', () => { if (t.zoom) wv.setZoomLevel(t.zoom); }, { once: false });
}

// The owner clicked into a page: a tab an AI opened becomes theirs too, so it is never tidied away while they use it.
// (Focus that comes from an AI's own clicks — while it acts there, or within 2 s — does not count.)
document.addEventListener('focusin', e => {
  if (!e.target || e.target.tagName !== 'WEBVIEW') return;
  const t = tabs.find(x => x.wv === e.target); if (!t || !t.by || t.mine) return;
  const a = aiActing.get(t.id);
  if (a && (a.n > 0 || Date.now() - a.end < 2000)) return;
  t.mine = true; renderTabs();
});
/* ---------------- all tabs: a searchable list, and tidy-up buttons ---------------- */
$('#tabs').addEventListener('wheel', e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); $('#tabs').scrollLeft += e.deltaY; } }, { passive: false });
function openTabList() {
  const box = $('#tabPop');
  if (box.classList.contains('show')) { box.classList.remove('show'); return; }
  const paint = q => {
    const ql = (q || '').toLowerCase();
    const list = tabs.filter(t => !ql || (t.title + ' ' + display(t.url)).toLowerCase().includes(ql));
    const awake = tabs.filter(t => !t.asleep).length, ai = tabs.filter(t => t.by && !t.mine).length;
    $('#tpList').innerHTML = list.map(t => `<div class="tpi${t === active ? ' on' : ''}${t.asleep ? ' asleep' : ''}" data-id="${t.id}"><img src="${esc(t.fav || favicon(display(t.url) || t.url))}"><span class="tt">${esc(t.title)}<small>${esc(display(t.url).replace(/^https?:\/\//, '').slice(0, 60))}</small></span>${t.asleep ? '<i title="Sleeping — uses no memory">zz</i>' : ''}${t.by && !t.mine ? `<i class="ai" title="Opened by ${esc(t.by)}">AI</i>` : ''}<button class="x" data-x="${t.id}" title="Close">×</button></div>`).join('') || '<small style="padding:10px;display:block">No tab matches</small>';
    $('#tpInfo').textContent = `${tabs.length} tabs · ${awake} awake · ${tabs.length - awake} sleeping${ai ? ' · ' + ai + ' opened by AI' : ''}`;
    $('#tpList').querySelectorAll('.tpi').forEach(el => { const t = tabs.find(x => x.id === +el.dataset.id), i = el.querySelector('img'); if (i && t) i.onerror = () => { i.onerror = null; i.src = letterIcon(display(t.url) || t.url); }; });
    $('#tpList').querySelectorAll('.tpi').forEach(el => el.onclick = e => { if (e.target.closest('[data-x]')) return; const t = tabs.find(x => x.id === +el.dataset.id); if (t) { t.mine = true; activate(t); } box.classList.remove('show'); });
    $('#tpList').querySelectorAll('[data-x]').forEach(b => b.onclick = () => { const t = tabs.find(x => x.id === +b.dataset.x); if (t) closeTab(t); paint($('#tpQ').value); });
  };
  box.innerHTML = `<input id="tpQ" class="inp" placeholder="Search your tabs"><div id="tpInfo"></div><div id="tpList"></div>
    <div class="tpAct"><button class="btn sm" id="tpSleep">Sleep the others</button><button class="btn sm" id="tpAI">Close AI tabs</button><button class="btn sm" id="tpDup">Close duplicates</button></div>`;
  box.classList.add('show'); paint(''); setTimeout(() => $('#tpQ').focus(), 30);
  $('#tpQ').oninput = e => paint(e.target.value);
  $('#tpSleep').onclick = () => { const n = tabs.filter(sleepTab).length; toast(n ? `${n} tab${n > 1 ? 's' : ''} put to sleep — memory freed` : 'Nothing to put to sleep'); paint($('#tpQ').value); };
  $('#tpAI').onclick = () => { const g = tabs.filter(t => t.by && !t.mine && t !== active && !t.agent); g.forEach(closeTab); toast(g.length ? `Closed ${g.length} AI tab${g.length > 1 ? 's' : ''} — Ctrl+Shift+T reopens` : 'No finished AI tabs to close'); paint($('#tpQ').value); };
  $('#tpDup').onclick = () => { const seen = new Set(); const g = []; for (const t of [active, ...tabs.filter(x => x !== active)]) { if (!t) continue; const k = t.url.replace(/#.*$/, ''); if (seen.has(k) && !t.agent) g.push(t); else seen.add(k); } g.forEach(closeTab); toast(g.length ? `Closed ${g.length} duplicate tab${g.length > 1 ? 's' : ''}` : 'No duplicates'); paint($('#tpQ').value); };
}
$('#tabListBtn').onclick = e => { e.stopPropagation(); openTabList(); };
document.addEventListener('mousedown', e => { const b = $('#tabPop'); if (b.classList.contains('show') && !e.target.closest('#tabPop') && !e.target.closest('#tabListBtn')) b.classList.remove('show'); });

/* ---------------- toolbar ---------------- */
function updateToolbar() {
  const t = active; if (!t) return;
  const wv = t.wv;
  let canBack = false, canFwd = false;
  try { canBack = wv.canGoBack(); canFwd = wv.canGoForward(); } catch {}
  $('#bBack').disabled = !canBack; $('#bFwd').disabled = !canFwd;
  $('#reloadIc').innerHTML = t.loading ? '<path d="M7 7l10 10M17 7L7 17"/>' : '<path d="M19 12a7 7 0 1 1-2.05-4.95M19 4v4h-4"/>';
  $('#bReload').title = t.loading ? 'Stop' : 'Reload (Ctrl+R)';
  if (document.activeElement !== $('#addr')) $('#addr').value = display(t.url);
  const b = $('#badge'), d = display(t.url);
  b.className = '';
  if (d.startsWith('mini://')) { b.className = 'mini'; b.innerHTML = 'MiniNet'; b.title = 'A site inside your own MiniNet'; }
  else if (d.startsWith('https://')) { b.className = 'secure'; b.innerHTML = '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>'; b.title = 'Secure connection'; }
  else if (d.startsWith('http://')) { b.className = 'warn'; b.textContent = 'Not secure'; b.title = 'This page is not encrypted'; }
  else b.innerHTML = '';
  $('#bStar').classList.toggle('on', bookmarks.some(x => x.url === d && d));
  $$('#sideSites .sb[data-url]').forEach(el => el.classList.toggle('on', !!d && sameSite(el.dataset.url, d)));
}
function sameSite(a, b) {
  if (a.startsWith('mini://')) return b.startsWith('mini://');
  try { return new URL(a).hostname === new URL(b).hostname; } catch { return false; }
}
$('#bBack').onclick = () => active && active.wv.goBack();
$('#bFwd').onclick = () => active && active.wv.goForward();
$('#bReload').onclick = () => { if (!active) return; active.loading ? active.wv.stop() : active.wv.reload(); };
$('#bHome').onclick = () => go(homeUrl());
$('#newTab').onclick = () => newTab();
function go(url) { if (!active) return newTab(url); active.wv.loadURL(url).catch(() => {}); active.url = url; updateToolbar(); }

/* ---------------- omnibox + suggestions ---------------- */
const addr = $('#addr'), sugg = $('#sugg');
let sIdx = -1, sItems = [];
addr.addEventListener('focus', () => setTimeout(() => addr.select(), 0));
addr.addEventListener('blur', () => setTimeout(() => { sugg.classList.remove('show'); updateToolbar(); }, 150));
addr.addEventListener('input', buildSugg);
addr.addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!sItems.length) return; e.preventDefault();
    sIdx = (sIdx + (e.key === 'ArrowDown' ? 1 : -1) + sItems.length) % sItems.length;
    paintSugg(); addr.value = sItems[sIdx].fill;
  } else if (e.key === 'Enter') {
    const v = sIdx >= 0 ? sItems[sIdx].go : addr.value;
    sugg.classList.remove('show');
    if (e.altKey) newTab(resolve(v)); else go(resolve(v));
    active && active.wv.focus();
  } else if (e.key === 'Escape') { addr.value = display(active && active.url); addr.select(); sugg.classList.remove('show'); }
});
function buildSugg() {
  const q = addr.value.trim().toLowerCase();
  sIdx = -1; sItems = [];
  if (!q) { sugg.classList.remove('show'); return; }
  const r = resolve(addr.value);
  const isSearch = r.startsWith(ENGINES[settings.engine].q);
  sItems.push(isSearch
    ? { k: '⌕', t: addr.value, u: 'Search ' + ENGINES[settings.engine].name, go: addr.value, fill: addr.value }
    : { k: '→', t: display(r) || r, u: 'Go to address', go: addr.value, fill: addr.value });
  const seen = new Set();
  const pool = [...bookmarks.map(b => ({ ...b, star: 1 })), ...history.map(h => ({ url: display(h.url), title: h.title }))];
  for (const p of pool) {
    if (!p.url || seen.has(p.url)) continue;
    if (p.url.toLowerCase().includes(q) || (p.title || '').toLowerCase().includes(q)) {
      seen.add(p.url); sItems.push({ k: p.star ? '★' : '◷', t: p.title || p.url, u: p.url, go: p.url, fill: p.url });
      if (sItems.length >= 7) break;
    }
  }
  if (sItems.length < 8 && /^[a-z0-9-]+$/.test(q))
    sItems.push({ k: '◉', t: q + '.mini', u: 'Visit on MiniNet', go: 'mini://' + q + '.mini', fill: 'mini://' + q + '.mini' });
  paintSugg();
}
function paintSugg() {
  sugg.innerHTML = sItems.map((s, i) => `<div class="sg${i === sIdx ? ' on' : ''}" data-i="${i}"><span class="k">${esc(s.k)}</span><span class="t">${esc(s.t)}</span><span class="u">${esc(s.u)}</span></div>`).join('');
  sugg.classList.toggle('show', sItems.length > 0);
  $$('.sg').forEach(el => el.onmousedown = e => { e.preventDefault(); const s = sItems[+el.dataset.i]; sugg.classList.remove('show'); go(resolve(s.go)); });
}

/* ---------------- bookmarks ---------------- */
function storeBookmarks() { store('bookmarks', bookmarks); renderBookbar(); updateToolbar(); if (panelOpen === 'bookmarks') showPanel('bookmarks'); }
function toggleBookmark() {
  if (!active) return; const d = display(active.url); if (!d) return toast('Open a page first');
  const i = bookmarks.findIndex(b => b.url === d);
  if (i >= 0) { bookmarks.splice(i, 1); toast('Bookmark removed'); }
  else { bookmarks.push({ url: d, title: active.title || d }); toast('Bookmarked ★'); }
  storeBookmarks();
}
$('#bStar').onclick = toggleBookmark;
function renderBookbar() {
  const bar = $('#bookbar');
  bar.innerHTML = bookmarks.map((b, i) => `<div class="bm" data-i="${i}" title="${esc(b.title)}\n${esc(b.url)}"><img src="${esc(favicon(b.url))}"><span>${esc(b.title)}</span></div>`).join('');
  bar.querySelectorAll('.bm').forEach(el => {
    const b = bookmarks[+el.dataset.i];
    el.onmousedown = e => { if (e.button === 1) { e.preventDefault(); newTab(resolve(b.url), { background: true }); } };
    el.onclick = e => e.ctrlKey ? newTab(resolve(b.url), { background: true }) : go(resolve(b.url));
    el.querySelector('img').onerror = function () { this.onerror = null; this.src = letterIcon(b.url); };
  });
}

/* ---------------- sidebar ---------------- */
function renderSide() {
  const box = $('#sideSites');
  box.innerHTML = `<button class="sb minibtn" data-url="mini://home.mini" title="MiniNet Chat"><img src="icon.png"></button>` +
    sideSites.map((s, i) => `<button class="sb" data-url="${esc(s.url)}" data-i="${i}" title="${esc(s.title)} (right-click to remove)"><img src="${esc(favicon(s.url))}"></button>`).join('') +
    `<button class="sb add" title="Add current site to sidebar"><svg viewBox="0 0 24 24"><path d="M12 6v12M6 12h12"/></svg></button>`;
  box.querySelectorAll('.sb[data-url]').forEach(el => {
    el.onclick = () => openSide(el.dataset.url);
    el.oncontextmenu = e => { e.preventDefault(); if (el.dataset.i !== undefined && confirm('Remove ' + sideSites[+el.dataset.i].title + ' from the sidebar?')) { sideSites.splice(+el.dataset.i, 1); store('sideSites', sideSites); renderSide(); } };
    const img = el.querySelector('img'); img.onerror = () => { img.onerror = null; img.src = /^mini:/.test(el.dataset.url) ? 'icon.png' : letterIcon(el.dataset.url); };
  });
  box.querySelector('.add').onclick = () => {
    const d = active && display(active.url);
    if (!d || d.startsWith('mini://')) return toast('Open a website first, then press + to pin it');
    if (sideSites.some(s => sameSite(s.url, d))) return toast('Already in the sidebar');
    let title = active.title; try { title = new URL(d).hostname.replace(/^www\./, ''); } catch {}
    sideSites.push({ url: d, title }); store('sideSites', sideSites); renderSide(); toast('Pinned to sidebar');
  };
  updateToolbar();
}
function openSide(url) {
  const existing = tabs.find(t => sameSite(url, display(t.url) || ''));
  if (existing) activate(existing); else newTab(resolve(url));
}
$$('#side [data-panel], #toolbar [data-panel]').forEach(b => b.onclick = () => togglePanel(b.dataset.panel));
// the less-used panels live in one small "More" menu, so the sidebar stays short and calm
$('#sideMoreBtn').onclick = e => { e.stopPropagation(); $('#sideMore').classList.toggle('show'); };
$$('#sideMore [data-panel]').forEach(b => b.addEventListener('click', () => $('#sideMore').classList.remove('show')));
document.addEventListener('mousedown', e => { if (!e.target.closest('#sideMore') && !e.target.closest('#sideMoreBtn')) $('#sideMore').classList.remove('show'); });

/* ---------------- history ---------------- */
let histTimer;
function storeHistory() { clearTimeout(histTimer); histTimer = setTimeout(() => store('history', history.slice(0, 3000)), 400); }
function addHistory(url, title) {
  if (!url || url.startsWith(START) || url.startsWith('data:')) return;
  if (history[0] && history[0].url === url) return;
  history.unshift({ url, title: title || display(url), t: Date.now() });
  if (history.length > 3000) history.length = 3000;
  storeHistory();
  if (panelOpen === 'history') showPanel('history');
}

/* ---------------- downloads ---------------- */
window.app.on('download', d => {
  const i = downloads.findIndex(x => x.id === d.id);
  if (i >= 0) downloads[i] = d; else { downloads.unshift(d); toast('Downloading ' + d.name); }
  if (d.status === 'completed') toast('Downloaded ' + d.name);
  if (d.status !== 'progressing') store('downloads', downloads.slice(0, 200));
  $('#dlDot').style.display = downloads.some(x => x.status === 'progressing') ? 'block' : 'none';
  if (panelOpen === 'downloads') showPanel('downloads');
});
window.app.on('download-removed', r => {
  downloads = downloads.filter(d => !(r.id && d.id === r.id) && !(r.path && d.path === r.path));
  store('downloads', downloads.slice(0, 200));
  $('#dlDot').style.display = downloads.some(x => x.status === 'progressing') ? 'block' : 'none';
  if (panelOpen === 'downloads') showPanel('downloads');
});
async function dlAct(d, action) {
  if (action === 'retry' && d.stale) { if (await window.app.dlRetryUrl(d.url)) { downloads = downloads.filter(x => x !== d); store('downloads', downloads); showPanel('downloads'); } else toast("Can't start this one again — no web address"); return; }
  const r = await window.app.dlControl(d.stale ? null : d.id, d.path, action);
  if (!r.ok) toast(r.error);
  else if (action === 'delete') toast('Moved ' + (d.name || 'the file') + ' to the Recycle Bin');
}
$('#bDl').onclick = () => togglePanel('downloads');
function fmtBytes(n) { if (!n) return '0 B'; const u = ['B', 'KB', 'MB', 'GB']; let i = 0; while (n >= 1024 && i < 3) { n /= 1024; i++; } return n.toFixed(i ? 1 : 0) + ' ' + u[i]; }

/* ---------------- side panel ---------------- */
let panelOpen = null;
function togglePanel(name) { if (panelOpen === name) hidePanel(); else showPanel(name); }
function hidePanel() { panelOpen = null; $('#panel').classList.remove('open'); $$('#side [data-panel], #toolbar [data-panel]').forEach(b => b.classList.remove('on')); }
$('#panelClose').onclick = hidePanel;
const PANELS = {};
function showPanel(name) {
  panelOpen = name;
  $('#panel').classList.add('open');
  $('#panel').classList.toggle('wide', !!(PANELS[name] && PANELS[name].wide));
  $$('#side [data-panel], #toolbar [data-panel]').forEach(b => b.classList.toggle('on', b.dataset.panel === name));
  $('#sideMoreBtn').classList.toggle('on', !!document.querySelector('#sideMore [data-panel="' + name + '"]'));
  const body = $('#panelBody');
  body.className = '';
  if (PANELS[name]) { $('#panelTitle').textContent = PANELS[name].title; PANELS[name].render(body); return; }
  const titles = { bookmarks: 'Bookmarks', history: 'History', downloads: 'Downloads', settings: 'Settings' };
  $('#panelTitle').textContent = titles[name];
  if (name === 'bookmarks') {
    body.innerHTML = `<button class="btn sun wide" id="pAddBm">★ Bookmark this page</button>` + (bookmarks.length ? bookmarks.map((b, i) =>
      `<div class="pi" data-i="${i}"><img src="${esc(favicon(b.url))}"><div class="tx"><div>${esc(b.title)}</div><small>${esc(b.url)}</small></div>
       <button class="ic sm" data-up="${i}" title="Move up"><svg viewBox="0 0 24 24"><path d="M6 15l6-6 6 6"/></svg></button>
       <button class="ic sm" data-del="${i}" title="Delete"><svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg></button></div>`).join('') : '<p style="color:var(--dim)">No bookmarks yet.</p>');
    $('#pAddBm').onclick = toggleBookmark;
    body.querySelectorAll('.pi').forEach(el => el.onclick = e => { if (e.target.closest('button')) return; go(resolve(bookmarks[+el.dataset.i].url)); });
    body.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { bookmarks.splice(+b.dataset.del, 1); storeBookmarks(); });
    body.querySelectorAll('[data-up]').forEach(b => b.onclick = () => { const i = +b.dataset.up; if (i > 0) { [bookmarks[i - 1], bookmarks[i]] = [bookmarks[i], bookmarks[i - 1]]; storeBookmarks(); } });
  }
  if (name === 'history') {
    const prevQ = ($('#hq') || {}).value || '';
    body.innerHTML = `<input class="inp" id="hq" placeholder="Search history" value="${esc(prevQ)}"><div id="hl"></div><button class="btn wide" id="hClear">Clear all history</button>`;
    const paint = () => {
      const q = $('#hq').value.toLowerCase();
      let last = '', html = '';
      history.filter(h => !q || (h.title || '').toLowerCase().includes(q) || display(h.url).toLowerCase().includes(q)).slice(0, 300).forEach((h, i) => {
        const day = new Date(h.t).toDateString();
        if (day !== last) { html += `<div class="day">${day === new Date().toDateString() ? 'Today' : esc(day)}</div>`; last = day; }
        html += `<div class="pi" data-u="${esc(h.url)}"><img src="${esc(favicon(display(h.url)))}"><div class="tx"><div>${esc(h.title)}</div><small>${new Date(h.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${esc(display(h.url))}</small></div></div>`;
      });
      $('#hl').innerHTML = html || '<p style="color:var(--dim)">Nothing here.</p>';
      $('#hl').querySelectorAll('.pi').forEach(el => el.onclick = () => go(el.dataset.u));
      $('#hl').querySelectorAll('.pi').forEach(el => { const i = el.querySelector('img'); if (i) i.onerror = () => { i.onerror = null; i.src = letterIcon(el.dataset.u); }; });
    };
    $('#hq').oninput = paint; paint();
    $('#hClear').onclick = () => { if (confirm('Clear all browsing history?')) { history = []; store('history', []); showPanel('history'); toast('History cleared'); } };
  }
  if (name === 'downloads') {
    const IC = {
      pause: '<path d="M9 6v12M15 6v12"/>', resume: '<path d="M8 5l11 7-11 7z"/>', cancel: '<path d="M7 7l10 10M17 7L7 17"/>',
      retry: '<path d="M4 12a8 8 0 1 0 3-6.2M4 4v4h4"/>', delete: '<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/>', folder: '<path d="M3 7h6l2 2h10v10H3z"/>'
    };
    const btn = (act, i, title) => `<button class="ic sm" data-act="${act}" data-i="${i}" title="${title}"><svg viewBox="0 0 24 24">${IC[act]}</svg></button>`;
    const line = d => d.status === 'progressing' ? fmtBytes(d.received) + ' of ' + fmtBytes(d.total)
      : d.status === 'paused' ? 'Paused · ' + fmtBytes(d.received) + ' of ' + fmtBytes(d.total)
      : d.status === 'completed' ? fmtBytes(d.total) + ' · click to open'
      : d.status === 'interrupted' ? 'Stopped' + (d.received ? ' at ' + fmtBytes(d.received) : '') + ' · Retry to start again'
      : d.status === 'cancelled' ? 'Cancelled' : esc(d.status);
    body.innerHTML = (downloads.length ? downloads.map((d, i) => {
      const running = d.status === 'progressing' || d.status === 'paused';
      const acts = d.status === 'progressing' ? btn('pause', i, 'Pause') + btn('cancel', i, 'Cancel')
        : d.status === 'paused' ? btn('resume', i, 'Resume') + btn('cancel', i, 'Cancel')
        : d.status === 'completed' ? btn('folder', i, 'Show in folder') + btn('delete', i, 'Delete file (to Recycle Bin)')
        : (d.url ? btn(d.status === 'interrupted' && d.canResume && !d.stale ? 'resume' : 'retry', i, 'Download again') : '') + btn('delete', i, 'Remove');
      const shown = d.path ? String(d.path).split(/[\\/]/).pop() : d.name;
      return `<div class="pi" data-i="${i}"><div class="tx"><div>${esc(shown)}</div><small>${line(d)}</small>
      ${running ? `<div class="bar"><b style="width:${d.total ? Math.round(d.received / d.total * 100) : 30}%"></b></div>` : ''}</div>${acts}</div>`;
    }).join('') :
      '<p style="color:var(--dim)">Files you download will show up here. They are saved to your Downloads folder.</p>') +
      (downloads.length ? '<button class="btn wide" id="dClear">Clear finished from the list</button>' : '');
    body.querySelectorAll('[data-act]').forEach(b => b.onclick = e => { e.stopPropagation(); const d = downloads[+b.dataset.i]; if (!d) return;
      if (b.dataset.act === 'folder') return window.app.showItem(d.path);
      if (b.dataset.act === 'delete' && !d.path) { downloads.splice(+b.dataset.i, 1); store('downloads', downloads); return showPanel('downloads'); }
      if (b.dataset.act === 'delete' && d.status !== 'completed') { downloads.splice(+b.dataset.i, 1); store('downloads', downloads); showPanel('downloads'); if (d.stale || d.status === 'cancelled') return; }
      dlAct(d, b.dataset.act); });
    body.querySelectorAll('.pi').forEach(el => el.onclick = e => { if (e.target.closest('button')) return; const d = downloads[+el.dataset.i]; if (d && d.status === 'completed') window.app.openPath(d.path); });
    const c = $('#dClear'); if (c) c.onclick = () => { downloads = downloads.filter(d => d.status === 'progressing' || d.status === 'paused'); store('downloads', downloads); showPanel('downloads'); };
  }
  if (name === 'settings') {
    body.innerHTML = `
      <div class="set"><b>Theme</b><select class="inp" id="sTheme">${Object.entries(THEMES).map(([k, t]) => `<option value="${k}" ${settings.theme === k ? 'selected' : ''}>${t.name}</option>`).join('')}</select></div>
      <div class="set"><b>Search engine</b><select class="inp" id="sEngine">${Object.entries(ENGINES).map(([k, e]) => `<option value="${k}" ${settings.engine === k ? 'selected' : ''}>${e.name}</option>`).join('')}</select></div>
      <div class="set"><b>Home button opens</b><select class="inp" id="sHome">
        <option value="start" ${settings.home === 'start' ? 'selected' : ''}>Start page</option>
        <option value="mininet" ${settings.home === 'mininet' ? 'selected' : ''}>MiniNet Chat (mini://home.mini)</option>
        <option value="custom" ${settings.home === 'custom' ? 'selected' : ''}>A website…</option></select>
        <input class="inp" id="sHomeUrl" placeholder="e.g. google.com" value="${esc(settings.homeUrl)}" style="display:${settings.home === 'custom' ? 'block' : 'none'}"></div>
      <div class="set"><b>When the browser opens</b><select class="inp" id="sStartup">
        <option value="restore" ${settings.startup === 'restore' ? 'selected' : ''}>Reopen my tabs</option>
        <option value="home" ${settings.startup === 'home' ? 'selected' : ''}>Open the home page</option></select></div>
      <div class="set"><label>Block ads &amp; trackers <input type="checkbox" class="tog" id="sAd" ${settings.adblock ? 'checked' : ''}></label><small>Pages load faster and use less data. ${blocked.ad} blocked this session.</small></div>
      <div class="set"><label>Data saver <input type="checkbox" class="tog" id="sData" ${settings.datasaver ? 'checked' : ''}></label><small>Stops images and videos from loading to save mobile data. ${blocked.data} blocked this session.</small></div>
      <div class="set"><b>Save memory: sleep tabs I haven't used for</b><select class="inp" id="sSleep">${[[10, '10 minutes (recommended)'], [30, '30 minutes'], [60, '1 hour'], [0, 'Never']].map(([v, l]) => `<option value="${v}" ${+settings.sleepAfter === v ? 'selected' : ''}>${l}</option>`).join('')}</select><small>A sleeping tab keeps its place and title and uses no memory; it wakes when you click it or an AI uses it. WhatsApp, calls and tabs playing sound never sleep. Tabs an AI opened close by themselves when it is done.</small></div>
      <div class="set"><label>Show what AIs are doing on my screen <input type="checkbox" class="tog" id="sFollow" ${settings.followAI ? 'checked' : ''}></label><small>The tab an AI is working in comes to the front; when several AIs work at once, Team view shows them all side by side.</small></div>
      <div class="set"><label>Show bookmarks bar <input type="checkbox" class="tog" id="sBar" ${settings.bookbar ? 'checked' : ''}></label></div>
      <div class="set"><label>Show sidebar <input type="checkbox" class="tog" id="sSide" ${settings.sidebar ? 'checked' : ''}></label></div>
      <div class="set"><b>Privacy</b>
        <button class="btn wide" id="sClrCache">Clear cached files</button>
        <button class="btn wide" id="sClrData">Clear cookies &amp; site data (signs you out)</button></div>
      <div class="set"><b>Site permissions</b><small>Sites you allowed or blocked from using your camera, microphone, location, notifications or clipboard.</small><div id="sPerms"><small>Loading…</small></div></div>
      <div class="set" style="border:0;text-align:center;color:var(--dim)"><img src="icon.png" style="width:44px"><br><b style="color:var(--ink)">MiniNet Browser</b> <span id="ver"></span><br>The real web, plus a tiny internet of your own.</div>`;
    $('#sTheme').onchange = e => { settings.theme = e.target.value; saveSettings(); };
    $('#sEngine').onchange = e => { settings.engine = e.target.value; saveSettings(); toast('Search engine: ' + ENGINES[settings.engine].name); };
    $('#sHome').onchange = e => { settings.home = e.target.value; $('#sHomeUrl').style.display = settings.home === 'custom' ? 'block' : 'none'; saveSettings(); };
    $('#sHomeUrl').onchange = e => { settings.homeUrl = e.target.value.trim(); saveSettings(); };
    $('#sStartup').onchange = e => { settings.startup = e.target.value; saveSettings(); };
    $('#sSleep').onchange = e => { settings.sleepAfter = +e.target.value; saveSettings(); toast(+e.target.value ? 'Unused tabs will sleep after ' + e.target.selectedOptions[0].textContent.replace(' (recommended)', '') : 'Tabs will never sleep'); };
    $('#sAd').onchange = e => { settings.adblock = e.target.checked; saveSettings(); };
    $('#sData').onchange = e => { settings.datasaver = e.target.checked; saveSettings(); toast(settings.datasaver ? 'Data saver on — reload pages to apply' : 'Data saver off'); };
    $('#sBar').onchange = e => { settings.bookbar = e.target.checked; saveSettings(); };
    $('#sSide').onchange = e => { settings.sidebar = e.target.checked; saveSettings(); };
    $('#sFollow').onchange = e => { settings.followAI = e.target.checked; saveSettings(); };
    $('#sClrCache').onclick = async () => { await window.app.clearData('cache'); toast('Cache cleared'); };
    $('#sClrData').onclick = async () => { if (confirm('This signs you out of websites and erases MiniNet data too. Continue?')) { await window.app.clearData('all'); toast('Cookies & site data cleared'); tabs.forEach(t => t.wv.reload()); } };
    window.app.version().then(v => { const el = $('#ver'); if (el) el.textContent = 'v' + v; });
    const paintPerms = async () => {
      const box = $('#sPerms'); if (!box) return;
      const list = await window.app.sitePerms('list').catch(() => []);
      box.innerHTML = list.length ? list.map((p, i) => `<div class="pi"><div class="tx"><div>${esc(p.origin.replace(/^https?:\/\//, ''))}</div><small>${p.value === 'allow' ? '✓ Allowed' : '✕ Blocked'} · ${esc(p.name)}</small></div><button class="ic sm" data-pf="${i}" title="Forget (ask again next time)"><svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg></button></div>`).join('') : '<small>No site has asked yet.</small>';
      box.querySelectorAll('[data-pf]').forEach(b => b.onclick = async () => { const p = list[+b.dataset.pf]; await window.app.sitePerms('forget', { origin: p.origin, kind: p.kind }); paintPerms(); });
    };
    paintPerms();
  }
}

/* ---------------- shield / data saver buttons ---------------- */
window.app.on('blocked', kind => {
  blocked[kind]++;
  const n = blocked.ad + blocked.data, el = $('#shieldN');
  el.style.display = n ? 'block' : 'none'; el.textContent = n > 999 ? '999+' : n;
});
$('#bShield').onclick = () => { settings.adblock = !settings.adblock; saveSettings(); toast(settings.adblock ? `Ad blocker on (${blocked.ad} blocked)` : 'Ad blocker off'); };
$('#bData').onclick = () => { settings.datasaver = !settings.datasaver; saveSettings(); toast(settings.datasaver ? 'Data saver on — images & videos paused. Reload to apply.' : 'Data saver off'); };
const THEMES = {
  sunset: { name: 'Sunset (default)', v: {} },
  ocean: { name: 'Ocean', v: { '--bg0': '#06121f', '--bg1': '#0b1c2e', '--bg2': '#10263d', '--bg3': '#1b3a59', '--line': '#1e3a5a', '--sun1': '#3b82f6', '--sun2': '#22d3ee', '--sun3': '#a5f3fc', '--teal': '#5eead4', '--mute': '#93acc7', '--dim': '#5d7894' } },
  forest: { name: 'Forest', v: { '--bg0': '#08130c', '--bg1': '#0d1d13', '--bg2': '#13281b', '--bg3': '#1f3d2a', '--line': '#21402c', '--sun1': '#84cc16', '--sun2': '#facc15', '--sun3': '#fde68a', '--teal': '#34d399', '--mute': '#9dbba6', '--dim': '#62806b' } },
  rose: { name: 'Midnight Rose', v: { '--bg0': '#16070f', '--bg1': '#220b18', '--bg2': '#2e1021', '--bg3': '#4a1a36', '--line': '#4a1d38', '--sun1': '#f43f5e', '--sun2': '#ec4899', '--sun3': '#f9a8d4', '--teal': '#c4b5fd', '--mute': '#c99bb3', '--dim': '#8a6177' } },
  mono: { name: 'Graphite', v: { '--bg0': '#0b0b0d', '--bg1': '#131316', '--bg2': '#1b1b1f', '--bg3': '#2a2a30', '--line': '#2c2c33', '--sun1': '#e5e5e5', '--sun2': '#bdbdbd', '--sun3': '#ffffff', '--teal': '#a3e635', '--mute': '#a1a1aa', '--dim': '#71717a' } }
};
function applyTheme() {
  const root = document.documentElement;
  ['--bg0', '--bg1', '--bg2', '--bg3', '--line', '--sun1', '--sun2', '--sun3', '--teal', '--mute', '--dim'].forEach(k => root.style.removeProperty(k));
  const t = THEMES[settings.theme] || THEMES.sunset;
  for (const [k, v] of Object.entries(t.v)) root.style.setProperty(k, v);
}
function applySettings() {
  applyTheme();
  $('#bShield').classList.toggle('off', !settings.adblock);
  $('#bShield').classList.toggle('active', settings.adblock);
  $('#bShield').title = 'Ad blocker: ' + (settings.adblock ? 'on' : 'off');
  $('#bData').classList.toggle('active', settings.datasaver);
  $('#bData').title = 'Data saver: ' + (settings.datasaver ? 'on' : 'off');
  $('#bookbar').classList.toggle('hide', !settings.bookbar);
  document.body.classList.toggle('nobar', !settings.bookbar);
  $('#side').classList.toggle('hide', !settings.sidebar);
}

/* ---------------- main menu ---------------- */
const menu = $('#menu');
$('#bMenu').onclick = e => { e.stopPropagation(); menu.classList.contains('show') ? menu.classList.remove('show') : openMenu(); };
document.addEventListener('mousedown', e => { if (!e.target.closest('#menu') && !e.target.closest('#bMenu')) menu.classList.remove('show'); });
function openMenu() {
  const z = active ? Math.round(Math.pow(1.2, active.zoom) * 100) : 100;
  const items = [
    ['New tab', 'Ctrl+T', () => newTab()],
    ['Reopen closed tab', 'Ctrl+Shift+T', reopen],
    ['Open MiniNet Chat', '', () => openSide('mini://home.mini')],
    '-', ['zoom'], '-',
    ['Find in page', 'Ctrl+F', openFind],
    ['Print…', 'Ctrl+P', () => active && active.wv.print()],
    ['Full screen', 'F11', () => window.app.win('full')],
    '-',
    ['Bookmarks', '', () => showPanel('bookmarks')],
    ['History', 'Ctrl+H', () => showPanel('history')],
    ['Downloads', 'Ctrl+J', () => showPanel('downloads')],
    ['Settings', '', () => showPanel('settings')],
    '-',
    ['Developer tools', 'F12', () => active && active.wv.openDevTools()]
  ];
  menu.innerHTML = items.map((it, i) => it === '-' ? '<div class="msep"></div>' : it[0] === 'zoom'
    ? `<div class="zoomrow"><span>Zoom</span><span><button class="ic sm" id="zOut">−</button> <b style="display:inline-block;width:44px;text-align:center">${z}%</b> <button class="ic sm" id="zIn">+</button></span></div>`
    : `<div class="mi" data-i="${i}"><span>${it[0]}</span><kbd>${it[1]}</kbd></div>`).join('');
  menu.querySelectorAll('.mi').forEach(el => el.onclick = () => { menu.classList.remove('show'); items[+el.dataset.i][2](); });
  $('#zIn').onclick = () => { zoom(1); openMenu(); };
  $('#zOut').onclick = () => { zoom(-1); openMenu(); };
  menu.classList.add('show');
}
function reopen() { const u = closed.pop(); if (u) newTab(u); else toast('No recently closed tabs'); }
function zoom(dir) {
  if (!active) return;
  active.zoom = dir === 0 ? 0 : Math.max(-5, Math.min(6, active.zoom + dir * 0.5));
  active.wv.setZoomLevel(active.zoom);
  const tip = $('#zoomTip'); tip.textContent = Math.round(Math.pow(1.2, active.zoom) * 100) + '%'; tip.style.display = 'block';
  clearTimeout(tip._h); tip._h = setTimeout(() => tip.style.display = 'none', 1200);
}

/* ---------------- find in page ---------------- */
function openFind() { $('#findbar').classList.add('show'); $('#findIn').focus(); $('#findIn').select(); }
function closeFind() { $('#findbar').classList.remove('show'); active && active.wv.stopFindInPage('clearSelection'); $('#findN').textContent = ''; }
$('#findIn').oninput = e => { if (!active) return; if (e.target.value) active.wv.findInPage(e.target.value); else { active.wv.stopFindInPage('clearSelection'); $('#findN').textContent = ''; } };
$('#findIn').onkeydown = e => { if (e.key === 'Enter' && e.target.value) active.wv.findInPage(e.target.value, { forward: !e.shiftKey, findNext: true }); if (e.key === 'Escape') closeFind(); };
$('#findNext').onclick = () => $('#findIn').value && active.wv.findInPage($('#findIn').value, { findNext: true });
$('#findPrev').onclick = () => $('#findIn').value && active.wv.findInPage($('#findIn').value, { forward: false, findNext: true });
$('#findClose').onclick = closeFind;

/* ---------------- keyboard shortcuts ---------------- */
function shortcut({ key, ctrl, shift, alt }) {
  const k = key.length === 1 ? key.toLowerCase() : key;
  if (ctrl && k === 't' && shift) return reopen();
  if (ctrl && k === 't') return newTab();
  if (ctrl && k === 'n') return newTab();
  if (ctrl && k === 'w') return active && closeTab(active);
  if (ctrl && k === 'l') { addr.focus(); addr.select(); return; }
  if ((ctrl && k === 'r') || k === 'F5') return active && active.wv.reload();
  if (ctrl && k === 'd') return toggleBookmark();
  if (ctrl && k === 'h') return togglePanel('history');
  if (ctrl && k === 'j') return togglePanel('downloads');
  if (ctrl && k === 'f') return openFind();
  if (ctrl && k === 'k') return togglePanel('orbit');
  if (ctrl && k === 'p') return active && active.wv.print();
  if (ctrl && k === 'Tab') { const i = tabs.indexOf(active); return activate(tabs[(i + (shift ? -1 : 1) + tabs.length) % tabs.length]); }
  if (ctrl && (k === '=' || k === '+')) return zoom(1);
  if (ctrl && k === '-') return zoom(-1);
  if (ctrl && k === '0') return zoom(0);
  if (alt && k === 'ArrowLeft') return active && active.wv.goBack();
  if (alt && k === 'ArrowRight') return active && active.wv.goForward();
  if (alt && k === 'Home') return go(homeUrl());
  if (k === 'F11') return window.app.win('full');
  if (k === 'F12') return active && active.wv.openDevTools();
}
window.app.on('shortcut', shortcut);
document.addEventListener('keydown', e => {
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl || e.altKey || ['F5', 'F11', 'F12'].includes(e.key)) {
    const before = e.defaultPrevented;
    if (ctrl && ['c', 'v', 'x', 'a', 'z', 'y'].includes(e.key.toLowerCase())) return;
    shortcut({ key: e.key, ctrl, shift: e.shiftKey, alt: e.altKey });
    if (!before && (ctrl || ['F5', 'F11', 'F12'].includes(e.key))) e.preventDefault();
  }
  if (e.key === 'Escape' && $('#findbar').classList.contains('show')) closeFind();
});

/* ---------------- window controls ---------------- */
$$('[data-win]').forEach(b => b.onclick = () => window.app.win(b.dataset.win));
$('#top').addEventListener('dblclick', e => { if (e.target.id === 'top' || e.target.classList.contains('drag')) window.app.win('max'); });
window.app.on('win-state', s => {
  $('#maxBtn').innerHTML = s === 'max'
    ? '<svg viewBox="0 0 24 24"><rect x="5.5" y="8.5" width="10" height="10" rx="2"/><path d="M8.5 8.5V6.5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-2"/></svg>'
    : '<svg viewBox="0 0 24 24"><rect x="6.5" y="6.5" width="11" height="11" rx="2"/></svg>';
});
window.app.on('open-tab', url => newTab(url, { background: false }));
window.app.on('search-tab', text => newTab(resolve(text)));

/* ---------------- toast ---------------- */
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2400); }

/* ---------------- session ---------------- */
let sessTimer;
function saveSession() {
  clearTimeout(sessTimer);
  sessTimer = setTimeout(() => store('session', { tabs: tabs.map(t => t.url), info: tabs.map(t => ({ title: t.title, fav: t.fav })), active: tabs.indexOf(active) }), 300);
}

/* ---------------- requests from the AI engine ---------------- */
function wcIdOf(t) { try { return t.wv.getWebContentsId(); } catch { return null; } }
function tabInfo(t) { return { id: t.id, wcId: t.asleep ? null : wcIdOf(t), url: t.url, title: t.title, active: t === active, loading: t.loading, asleep: !!t.asleep, by: t.by || null, mine: !!t.mine, audible: (() => { try { return !t.asleep && t.wv.isCurrentlyAudible(); } catch { return false; } })() }; }
async function waitWc(t, ms = 8000) { const end = Date.now() + ms; while (!wcIdOf(t) && Date.now() < end) await new Promise(r => setTimeout(r, 50)); return wcIdOf(t); }
const AGENT_OPS = {
  list: () => tabs.map(tabInfo),
  open: async ({ url, background, by }) => { const t = newTab(url ? resolve(url) : undefined, { background }); if (by) t.by = by; await waitWc(t); return tabInfo(t); },
  wake: async ({ id }) => { const t = tabs.find(x => x.id === id); if (!t) throw new Error('No such tab'); wakeTab(t); t.seen = Date.now(); await waitWc(t); return tabInfo(t); },
  mark: ({ id, by }) => { const t = tabs.find(x => x.id === id); if (t) { t.by = by || null; renderTabs(); } return !!t; },
  closeMany: ({ ids, why }) => { const gone = tabs.filter(t => ids.includes(t.id) && !t.mine && !(t === active && Date.now() - lastHuman < 60000)); gone.forEach(closeTab); if (gone.length && why) toast(why.replace('{n}', gone.length) + ' — Ctrl+Shift+T reopens'); return gone.map(t => t.id); },
  owner: ({ id, name, color }) => { const t = tabs.find(x => x.id === id); if (!t) return false; t.agent = name || null; t.agentColor = color; t.wv.classList.toggle('work', !!name); renderTabs(); paintTeam(); return true; },
  follow: ({ id, done, show }) => { if (show) { followAI(id); const a = aiActing.get(id) || { n: 0, end: 0 }; a.end = Date.now(); aiActing.set(id, a); return true; } const a = aiActing.get(id) || { n: 0, end: 0 }; if (done) { a.n = Math.max(0, a.n - 1); a.end = Date.now(); } else { a.n++; followAI(id); } aiActing.set(id, a); return true; },
  peek: ({ id }) => { const t = tabs.find(x => x.id === id); if (!t) return false; t.wv.classList.add('work'); setTimeout(() => { if (!t.agent) t.wv.classList.remove('work'); }, 8000); return true; },
  navigate: ({ id, url }) => { const t = tabs.find(x => x.id === id); if (!t) throw new Error('No such tab'); if (t.asleep) { t.url = resolve(url); wakeTab(t); return true; } t.wv.loadURL(resolve(url)).catch(() => {}); t.url = resolve(url); if (t === active) updateToolbar(); return true; },
  resolve: ({ url }) => resolve(url),
  activate: ({ id }) => { const t = tabs.find(x => x.id === id); if (!t) throw new Error('No such tab'); activate(t); return true; },
  close: ({ id }) => { const t = tabs.find(x => x.id === id); if (!t) throw new Error('No such tab'); closeTab(t); return true; },
  speak: ({ text }) => { speak(text); return true; },
  'browser-data': ({ area, op, url, title, query, key, value }) => {
    const SET_KEYS = { theme: v => THEMES[v] ? v : null, engine: v => ENGINES[v] ? v : null, home: v => ['start', 'mininet', 'custom'].includes(v) ? v : null,
      homeUrl: v => String(v || '').trim().slice(0, 300), startup: v => ['restore', 'home'].includes(v) ? v : null, adblock: v => !!(v === true || v === 'true'),
      datasaver: v => !!(v === true || v === 'true'), sleepAfter: v => [0, 10, 30, 60].includes(+v) ? +v : null, followAI: v => !!(v === true || v === 'true'),
      bookbar: v => !!(v === true || v === 'true'), sidebar: v => !!(v === true || v === 'true') };
    if (area === 'bookmarks') {
      if (op === 'list') return bookmarks.map(b => ({ title: b.title, url: b.url }));
      if (op === 'add') { if (!url) throw new Error('Give the url to bookmark'); const u = resolve(url); if (!bookmarks.some(b => b.url === u)) bookmarks.unshift({ url: u, title: title || display(u) }); storeBookmarks(); return { added: u }; }
      if (op === 'remove') { const n = bookmarks.length; bookmarks = bookmarks.filter(b => b.url !== url && b.url !== resolve(url || '')); storeBookmarks(); return { removed: n - bookmarks.length }; }
    }
    if (area === 'history') {
      if (op === 'search') { const q = String(query || '').toLowerCase(); return history.filter(h => !q || (h.title || '').toLowerCase().includes(q) || String(h.url).toLowerCase().includes(q)).slice(0, 50).map(h => ({ title: h.title, url: h.url, at: new Date(h.t).toISOString() })); }
      if (op === 'delete') { const n = history.length; history = history.filter(h => h.url !== url); storeHistory(); if (panelOpen === 'history') showPanel('history'); return { removed: n - history.length }; }
      if (op === 'clear') { history = []; storeHistory(); if (panelOpen === 'history') showPanel('history'); toast('History cleared'); return { cleared: true }; }
    }
    if (area === 'settings') {
      if (op === 'get') { const o = {}; Object.keys(SET_KEYS).forEach(k => o[k] = settings[k]); return o; }
      if (op === 'set') {
        if (!SET_KEYS[key]) throw new Error('Unknown setting. Allowed: ' + Object.keys(SET_KEYS).join(', '));
        const v = SET_KEYS[key](value); if (v === null) throw new Error('That value is not allowed for ' + key);
        settings[key] = v; saveSettings(); if (panelOpen === 'settings') showPanel('settings'); toast('Setting changed by an AI: ' + key);
        return { [key]: v };
      }
    }
    throw new Error('Unknown area/op');
  },
  toast: ({ text }) => { toast(text); return true; },
  'extensions-changed': ({ reload, matches }) => {
    if (panelOpen === 'extensions') showPanel('extensions');
    if (!reload) return true;
    const pats = (matches || ['<all_urls>']).map(p => p === '<all_urls>' ? /^(https?|mini):/i : new RegExp('^' + String(p).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i'));
    tabs.forEach(t => { if (t.asleep) return; const u = display(t.url) && /mininet\/MiniNet\.html/.test(t.url) ? 'mini://' + (t.url.split('#')[1] || 'home') : t.url; if (!t.url.startsWith(START) && pats.some(r => r.test(u))) t.wv.reload(); });
    return true;
  }
};
window.app.on('agent-req', async ({ id, op, args }) => {
  try { const result = await AGENT_OPS[op](args || {}, id); window.app.agentRespond({ id, ok: true, result }); }
  catch (e) { window.app.agentRespond({ id, ok: false, error: e.message }); }
});
/* team view: watch every AI's tab side by side */
let teamView = false;
function paintTeam() {
  const n = new Set(tabs.filter(t => t.agent).map(t => t.agent)).size;
  const b = $('#teamN'); if (b) { b.style.display = n ? 'block' : 'none'; b.textContent = n; }
  $('#bTeam').classList.toggle('active', teamView);
  $('#views').classList.toggle('grid', teamView);
  setTimeout(labelTiles, 150);
}
/* follow the AIs: whatever they do is shown on screen */
const aiWork = new Map(); let autoTeam = false, lastHuman = 0;
['mousedown', 'keydown'].forEach(ev => document.addEventListener(ev, () => { lastHuman = Date.now(); }, true));
function workingTabs() { const now = Date.now(); return tabs.filter(t => t.agent && now - (aiWork.get(t.id) || 0) < 25000); }
function followAI(id) {
  aiWork.set(id, Date.now());
  if (!settings.followAI) return;
  const t = tabs.find(x => x.id === id); if (!t) return;
  const busy = workingTabs();
  const agentsBusy = new Set(busy.map(x => x.agent)).size;   // one AI using several tabs is not a team — only switch to Team view for 2+ different AIs
  if (agentsBusy >= 2) { if (!teamView) { teamView = true; autoTeam = true; paintTeam(); } }
  else if (!teamView && active !== t && Date.now() - lastHuman > 4000) activate(t);
  labelTiles();
}
setInterval(() => { if (autoTeam && teamView && new Set(workingTabs().map(x => x.agent)).size < 2 && Date.now() - lastHuman > 4000) { teamView = false; autoTeam = false; paintTeam(); const w = workingTabs()[0]; if (w && settings.followAI) activate(w); } labelTiles(); }, 3000);
function labelTiles() {
  document.querySelectorAll('#views .tilelbl').forEach(x => x.remove());
  if (!teamView) return;
  const vr = $('#views').getBoundingClientRect();
  tabs.forEach(t => {
    if (!t.wv.classList.contains('work') && t !== active) return;
    const r = t.wv.getBoundingClientRect(); if (!r.width) return;
    const l = document.createElement('div'); l.className = 'tilelbl';
    l.style.cssText = `left:${r.left - vr.left + 8}px;top:${r.bottom - vr.top - 30}px;background:${t.agent ? (t.agentColor || '#2dd4bf') : 'var(--bg3)'}`;
    l.textContent = (t.agent ? t.agent + ' · ' : 'You · ') + (t.title || '').slice(0, 40);
    $('#views').appendChild(l);
  });
}
window.addEventListener('resize', () => setTimeout(labelTiles, 100));
$('#bTeam').onclick = () => { autoTeam = false; teamView = !teamView; paintTeam(); setTimeout(labelTiles, 150); if (teamView && !tabs.some(t => t.agent)) toast('Team view: tabs where AIs are working appear here side by side'); };
function speak(text) {
  try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(String(text).replace(/[*_`#>]/g, '')); u.rate = 1.03; speechSynthesis.speak(u); } catch {}
}

/* ---------------- start ---------------- */
window.app.settings({ adblock: settings.adblock, datasaver: settings.datasaver });
applySettings(); renderBookbar(); renderSide();
const sess = load('session', null);
if (settings.startup === 'restore' && sess && sess.tabs && sess.tabs.length) {
  // only the tab you were on loads now; the others wait asleep (with their titles) until you open them
  const want = Math.max(0, Math.min(sess.active, sess.tabs.length - 1));
  sess.tabs.forEach((u, i) => { const inf = (sess.info || [])[i] || {}; newTab(u.startsWith('file:') && u.includes('start.html') ? startUrl() : u.startsWith('file:') && u.includes('mininet/MiniNet.html') ? MININET + '?embedded=1#' + (u.split('#')[1] || 'home.mini') : u, { background: true, after: false, asleep: i !== want, title: inf.title && inf.title !== 'New tab' ? inf.title : siteName(u), fav: inf.fav || null }); });
  activate(tabs[want]);
} else newTab(homeUrl() === startUrl() ? startUrl() : homeUrl());
setInterval(updateToolbar, 1000);
