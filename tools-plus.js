// MiniNet Browser — stronger hands for AI agents.
// Adds/upgrades: scroll (sideways, inside panels, scroll-until), wait_for (gone, changed, page settled,
// stops moving), click (long-press, offsets, triple, by description), find (by description), assert,
// recover, and read_screen (Windows' built-in OCR for text drawn on canvases and images).
// Page-side code is written as plain functions and sent with Function.prototype.toString, so it is
// easy to read and test.
'use strict';
const netWatch = require('./net-watch');

/* ---------------- page-side helpers (run inside the web page) ---------------- */
function pagePrelude() {
  if (window.__mnP) return;
  const all = (sel, root = document) => { const out = [...root.querySelectorAll(sel)]; for (const h of root.querySelectorAll('*')) if (h.shadowRoot) out.push(...all(sel, h.shadowRoot)); return out; };
  const q = sel => document.querySelector(sel) || all(sel)[0] || null;
  const vis = e => { if (!e || !e.getBoundingClientRect) return false; const r = e.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false; const s = getComputedStyle(e); return s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity !== 0; };
  const inView = e => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth; };
  const name = e => (e.getAttribute('aria-label') || (/^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) ? ((e.labels && e.labels[0] && e.labels[0].innerText) || e.placeholder || e.title || e.value || e.name || '') : (e.innerText || e.title || e.alt || e.value || '')) || (e.querySelector && e.querySelector('img[alt]') ? e.querySelector('img[alt]').alt : '') || '').trim().replace(/\s+/g, ' ');
  const desc = e => !e ? '' : e === document.scrollingElement || e === document.documentElement || e === document.body ? 'the page' : e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.getAttribute('aria-label') ? ' "' + e.getAttribute('aria-label').slice(0, 40) + '"' : (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : ''));
  // the element a tool is aimed at: data-mn-target (set by the locator), a snapshot ref, a CSS selector or visible text
  const target = o => {
    if (o.useTarget) return q('[data-mn-target]');
    if (o.ref != null) return q('[data-mn-ref="' + o.ref + '"]');
    if (o.selector) { try { return q(o.selector); } catch (e) { return null; } }
    if (o.text) { const w = String(o.text).toLowerCase(); let best = null; for (const e of all('a,button,input,textarea,select,label,[role],h1,h2,h3,h4,li,td,p,span,div')) { if (!vis(e)) continue; const t = name(e).toLowerCase(); if (t && t.includes(w) && (!best || best.contains(e))) best = e; } return best; }
    return null;
  };
  window.__mnP = { all, q, vis, inView, name, desc, target };
}
const page = (fn, arg) => `(() => { (${pagePrelude.toString()})(); return (${fn.toString()})(${JSON.stringify(arg || {})}); })()`;

// Scroll one step: the page, a panel the target sits in, or (when the page itself does not move) the biggest
// visible scrolling panel — chat lists, inboxes and feeds usually scroll an inner panel, not the page.
async function pageScroll(o) {
  const P = window.__mnP, root = document.scrollingElement || document.documentElement;
  const vert = !['left', 'right'].includes(o.dir), sgn = ['up', 'left', 'top'].includes(o.dir) ? -1 : 1;
  const can = el => { if (el === root) return vert ? root.scrollHeight > innerHeight + 2 : root.scrollWidth > innerWidth + 2; const cs = getComputedStyle(el); const ov = vert ? cs.overflowY : cs.overflowX; return /(auto|scroll|overlay)/.test(ov) && (vert ? el.scrollHeight > el.clientHeight + 2 : el.scrollWidth > el.clientWidth + 2); };
  const pos = el => vert ? el.scrollTop : el.scrollLeft;
  const max = el => vert ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth;
  const room = el => sgn < 0 ? pos(el) > 1 : pos(el) < max(el) - 1;
  let box = null;
  const t = (o.useTarget || o.ref != null || o.selector || o.text) ? P.target(o) : null;
  if (t) { for (let e = t; e && e !== document.body && e !== root; e = e.parentElement || (e.getRootNode && e.getRootNode().host) || null) if (can(e)) { box = e; break; } if (!box) box = root; }
  if (!box) {
    if (can(root) && room(root)) box = root;
    else {
      let best = null, bestScore = 0;
      for (const e of P.all('*')) {
        if (!can(e)) continue; const r = e.getBoundingClientRect();
        const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0), h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
        if (w < 40 || h < 40) continue;
        let s = w * h; if (r.left <= innerWidth / 2 && r.right >= innerWidth / 2 && r.top <= innerHeight / 2 && r.bottom >= innerHeight / 2) s *= 2; if (room(e)) s *= 3;
        if (s > bestScore) { best = e; bestScore = s; }
      }
      box = best || root;
    }
  }
  const scroller = box === root ? (document.scrollingElement || document.documentElement) : box;
  const before = pos(scroller), pageSize = box === root ? (vert ? innerHeight : innerWidth) : (vert ? box.clientHeight : box.clientWidth);
  const behavior = o.smooth ? 'smooth' : 'instant';
  if (o.dir === 'top') scroller.scrollTo({ top: 0, behavior });
  else if (o.dir === 'bottom') scroller.scrollTo({ top: scroller.scrollHeight, behavior });
  else scroller.scrollBy({ [vert ? 'top' : 'left']: sgn * (o.amount || Math.round(pageSize * 0.85)), behavior });
  await new Promise(r => setTimeout(r, o.smooth ? 450 : 60));
  const after = pos(scroller), b = box.getBoundingClientRect();
  return { moved: Math.abs(after - before) > 0.5, scroller: box === root ? 'page' : 'panel ' + P.desc(box), pos: Math.round(after), max: Math.round(max(scroller)), atStart: after <= 1, atEnd: after >= max(scroller) - 1, anyScroller: can(box), cx: Math.round(Math.max(0, b.left) + Math.min(b.width, innerWidth) / 2), cy: Math.round(Math.max(0, b.top) + Math.min(b.height, innerHeight) / 2) };
}

// Is this text on screen? If it is on the page but out of view, bring it into view.
// is this text anywhere in the page (not only on screen)?
function pageHas({ needle }) { return !!document.body && document.body.innerText.toLowerCase().includes(String(needle).toLowerCase()); }
function pageUntil(o) {
  const want = String(o.needle).toLowerCase(), w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n, off = null;
  while ((n = w.nextNode())) {
    if (!n.nodeValue || !n.nodeValue.toLowerCase().includes(want)) continue;
    const el = n.parentElement; if (!el || !window.__mnP.vis(el)) continue;
    if (window.__mnP.inView(el)) return { found: 'visible', text: el.innerText.trim().slice(0, 100) };
    if (!off) off = el;
  }
  for (const e of window.__mnP.all('[aria-label],[title],img[alt]')) { const t = (e.getAttribute('aria-label') || e.title || e.alt || '').toLowerCase(); if (t.includes(want) && window.__mnP.vis(e)) { if (window.__mnP.inView(e)) return { found: 'visible', text: t.slice(0, 100) }; if (!off) off = e; } }
  if (off) { off.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); return { found: 'scrolled', text: (off.innerText || '').trim().slice(0, 100) }; }
  return null;
}

// Everything wait_for / assert need to look at, in one read
function pageProbe(o) {
  const P = window.__mnP;
  const out = { ready: document.readyState, resources: performance.getEntriesByType('resource').length };
  if (o.text != null) { const body = document.body ? document.body.innerText : ''; out.hasText = body.toLowerCase().includes(String(o.text).toLowerCase()) || P.all('[aria-label],[title],[placeholder]').some(e => P.vis(e) && (e.getAttribute('aria-label') || e.title || e.placeholder || '').toLowerCase().includes(String(o.text).toLowerCase())); }
  if (o.absent != null) { const body = document.body ? document.body.innerText : ''; out.hasAbsent = body.toLowerCase().includes(String(o.absent).toLowerCase()); }
  if (o.selector || o.ref != null) { const e = P.target({ selector: o.selector, ref: o.ref }); out.exists = !!e; out.visible = !!e && P.vis(e); if (e) { out.value = ('value' in e && e.tagName !== 'BUTTON' && e.tagName !== 'LI' ? String(e.value) : (e.innerText || '').trim()).slice(0, 2000); out.checked = !!e.checked; out.disabled = !!e.disabled; } }
  if (o.watch) { const e = o.watchTarget ? P.target(o.watchTarget) : null; out.watched = o.watchTarget ? (e ? (e.innerText || ('value' in e ? String(e.value) : '')).slice(0, 5000) : null) : (document.body ? document.body.innerText.length + ':' + document.body.innerText.slice(0, 3000) : ''); }
  if (o.stable) { const e = o.stableTarget ? P.target(o.stableTarget) : null; if (o.stableTarget) { if (!e) out.box = null; else { const r = e.getBoundingClientRect(); out.box = [r.left + scrollX, r.top + scrollY, r.width, r.height].map(v => Math.round(v)).join(','); } } else out.box = (document.body ? document.body.innerText.length : 0) + ':' + document.documentElement.scrollHeight + ':' + P.all('*').length; }
  if (o.spinner) {
    out.spinner = P.all('[aria-busy="true"],[role=progressbar],.spinner,.loader,.loading,[class*="spinner" i],[class*="loading-" i],[class*="-loading" i],[class*="loader" i]').filter(e => P.vis(e) && P.inView(e)).map(e => P.desc(e)).slice(0, 3);
  }
  out.url = location.href; out.title = document.title;
  return out;
}

// Find elements from a plain description: words of their text, the kind of thing (button, link, field…),
// colour and where it is on screen. Gives the best matches ref numbers that click/type accept.
function pageFind(o) {
  const P = window.__mnP, raw = String(o.q || '');
  const quoted = (raw.match(/"([^"]+)"|'([^']+)'|“([^”]+)”|‘([^’]+)’/) || []).slice(1).find(Boolean);
  const ROLES = { button: ['button', 'btn', 'buttons'], link: ['link', 'links'], field: ['field', 'input', 'box', 'textbox', 'textfield', 'searchbox', 'entry', 'textarea'], checkbox: ['checkbox', 'checkboxes', 'tickbox', 'check'], dropdown: ['dropdown', 'select', 'combobox', 'picker', 'menu'], image: ['image', 'picture', 'photo', 'icon', 'logo', 'avatar', 'img'], tab: ['tab', 'tabs'], heading: ['heading', 'title', 'header', 'headline'], toggle: ['toggle', 'switch'] };
  const COLORS = { red: 0, orange: 30, yellow: 55, green: 120, teal: 175, cyan: 185, blue: 220, purple: 275, violet: 275, pink: 330, black: -1, white: -2, gray: -3, grey: -3 };
  const POS = ['top', 'bottom', 'left', 'right', 'middle', 'center', 'centre', 'upper', 'lower'];
  const STOP = new Set(['the', 'a', 'an', 'that', 'which', 'says', 'say', 'saying', 'with', 'text', 'labelled', 'labeled', 'named', 'called', 'on', 'at', 'in', 'of', 'near', 'to', 'for', 'and', 'or', 'is', 'it', 'its', 'page', 'screen', 'corner', 'side', 'part', 'one', 'this', 'big', 'small', 'large', 'little', 'main']);
  const words = raw.toLowerCase().replace(/["“”‘’']/g, ' ').split(/[^\p{L}\p{N}#+@.&-]+/u).filter(Boolean);
  let role = null; const colors = [], pos = []; const terms = [];
  for (const w of words) {
    const r = Object.keys(ROLES).find(k => ROLES[k].includes(w));
    if (r && !role) { role = r; continue; }
    if (w in COLORS) { colors.push(w === 'grey' ? 'gray' : w === 'violet' ? 'purple' : w); continue; }
    if (POS.includes(w)) { pos.push(w === 'upper' ? 'top' : w === 'lower' ? 'bottom' : w === 'centre' || w === 'center' ? 'middle' : w); continue; }
    if (!STOP.has(w)) terms.push(w);
  }
  const phrase = (quoted || terms.join(' ')).toLowerCase().trim();
  const kind = e => { const t = e.tagName.toLowerCase(), r = (e.getAttribute('role') || '').toLowerCase(), ty = (e.type || '').toLowerCase();
    if (r === 'switch') return 'toggle'; if (t === 'button' || r === 'button' || (t === 'input' && /^(button|submit|reset)$/.test(ty))) return 'button';
    if (t === 'a' || r === 'link') return 'link'; if (t === 'input' && ty === 'checkbox' || r === 'checkbox' || r === 'radio' || ty === 'radio') return 'checkbox';
    if (t === 'select' || r === 'combobox' || r === 'listbox') return 'dropdown'; if (t === 'textarea' || t === 'input' || r === 'textbox' || r === 'searchbox' || e.isContentEditable) return 'field';
    if (t === 'img' || t === 'svg' || r === 'img') return 'image'; if (r === 'tab') return 'tab'; if (/^h[1-6]$/.test(t) || r === 'heading') return 'heading'; return 'text'; };
  const colorOf = c => { const m = String(c).match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/); if (!m || (m[4] !== undefined && +m[4] < 0.3)) return null;
    const r = m[1] / 255, g = m[2] / 255, b = m[3] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
    if (d < 0.12) return l < 0.2 ? 'black' : l > 0.85 ? 'white' : 'gray';
    let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h = (h * 60 + 360) % 360;
    let best = null, bd = 999; for (const [n, hv] of Object.entries(COLORS)) { if (hv < 0) continue; const dd = Math.min(Math.abs(h - hv), 360 - Math.abs(h - hv)); if (dd < bd) { bd = dd; best = n; } }
    return best === 'violet' ? 'purple' : best; };
  // a gradient background (background-image: linear-gradient(...)) counts too: its first strong colour stop
  const gradOf = st => { const g = st.backgroundImage; if (!g || !/gradient/.test(g)) return null; for (const m of g.match(/rgba?\([^)]*\)/g) || []) { const c = colorOf(m); if (c && c !== 'white' && c !== 'black' && c !== 'gray') return c; } return null; };
  const bgOf = e => { for (let n = e; n && n.nodeType === 1; n = n.parentElement) { const st = getComputedStyle(n); const c = gradOf(st) || colorOf(st.backgroundColor); if (c) return c; } return 'white'; };
  const CLICKY = 'a[href],button,input:not([type=hidden]),textarea,select,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=textbox],[role=combobox],[role=searchbox],[contenteditable=""],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])';
  // gather candidates cheaply: with words to match, only elements whose text or label contains one of them
  // (big pages have tens of thousands of elements); without words, the clickable things, images and headings
  const seen = new Set(), cands = [];
  const add = e => { if (!e || e.nodeType !== 1) return; const host = e.matches(CLICKY) ? e : (e.closest(CLICKY) || e); if (seen.has(host)) return; seen.add(host); if (P.vis(host)) cands.push(host); };
  const termList = phrase ? [...new Set([phrase, ...phrase.split(' ').filter(t => t.length > 1)])] : [];
  if (termList.length) {
    const roots = [document.body, ...P.all('*').filter(h => h.shadowRoot).map(h => h.shadowRoot)].filter(Boolean);
    for (const root of roots) { const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n; while ((n = tw.nextNode())) { const v = n.nodeValue; if (v.length < 300 && termList.some(t => v.toLowerCase().includes(t))) add(n.parentElement); if (cands.length > 3000) break; } }
    for (const e of P.all('[aria-label],[placeholder],[title],img[alt],input[value]')) { const v = ((e.getAttribute('aria-label') || '') + ' ' + (e.placeholder || '') + ' ' + (e.title || '') + ' ' + (e.alt || '') + ' ' + (e.tagName === 'INPUT' ? e.value : '')).toLowerCase(); if (termList.some(t => v.includes(t))) add(e); }
  }
  if (!termList.length || role || colors.length) for (const e of P.all(CLICKY + ',img,svg,[role=img],h1,h2,h3,h4,h5')) { if (cands.length > 4000) break; add(e); }
  const scored = [];
  for (const e of cands) {
    const nm = P.name(e).toLowerCase(), k = kind(e), r = e.getBoundingClientRect(); let s = 0; const why = [];
    if (phrase) {
      if (nm === phrase) { s += 6; why.push('text'); }
      else if (nm.startsWith(phrase)) { s += 5; why.push('text'); }
      else if (nm.includes(phrase)) { s += 3.5 + Math.min(1, phrase.length / Math.max(nm.length, 1)); why.push('text'); }
      else { const ts = phrase.split(' '); const hit = ts.filter(t => nm.includes(t)).length; if (hit) { s += 3 * hit / ts.length; why.push('some words'); } else if (!role && !colors.length) continue; }
      if (!nm && k === 'image') { const alt = (e.getAttribute('alt') || e.getAttribute('aria-label') || '').toLowerCase(); if (alt.includes(phrase)) s += 4; }
    }
    if (role) { if (k === role || (role === 'button' && k === 'link' && /button|btn/.test(e.className + ''))) { s += 3; why.push(role); } else s -= 2; }
    if (colors.length) { const bg = bgOf(e), fg = colorOf(getComputedStyle(e).color); if (colors.includes(bg)) { s += 2.5; why.push(bg); } else if (fg && colors.includes(fg)) { s += 1.5; why.push(fg + ' text'); } else s -= 1; }
    if (pos.length) { const cx = (r.left + r.width / 2) / innerWidth, cy = (r.top + r.height / 2) / innerHeight;
      for (const p of pos) { const ok = p === 'top' ? cy < 0.34 : p === 'bottom' ? cy > 0.66 : p === 'left' ? cx < 0.34 : p === 'right' ? cx > 0.66 : Math.abs(cx - 0.5) < 0.2 && Math.abs(cy - 0.5) < 0.25; if (ok) { s += 1.5; why.push(p); } else s -= 1; } }
    if (P.inView(e)) s += 0.5; else s -= 0.5;
    if (k !== 'text') s += 0.3;
    const real = why.some(w => w === 'text' || w === 'some words' || w === role);   // position or colour alone is not a match
    if (s > 0 && (real || (!phrase && !role))) scored.push({ e, s, k, nm, r, why });
  }
  scored.sort((a, b) => b.s - a.s);
  let n = Math.max(o.start - 1, ...P.all('[data-mn-ref]').map(e => +e.getAttribute('data-mn-ref') || 0));
  return { parsed: { text: phrase || null, kind: role, colors, position: pos }, matches: scored.slice(0, o.limit || 5).map(x => { n++; x.e.setAttribute('data-mn-ref', n);
    return { ref: n, kind: x.k, text: x.nm.slice(0, 80), color: bgOf(x.e), where: [Math.round(x.r.left + x.r.width / 2), Math.round(x.r.top + x.r.height / 2)], onScreen: P.inView(x.e), score: +x.s.toFixed(1), matched: x.why }; }) };
}

// Close whatever is in the way: open menus, pop-ups, sign-up nags and cookie banners (choosing the
// privacy-friendly answer). Never presses buttons that buy, send, delete or accept.
function pageUnblock() {
  const P = window.__mnP, done = [];
  const CLOSE = /^(close|close dialog|close modal|dismiss|×|✕|✖|x|not now|no thanks|no, thanks|maybe later|skip|later|cancel|got it|ok|okay|reject all|reject|decline|decline all|only necessary|necessary only|essential only|use necessary cookies only|continue without accepting|refuse all|deny)$/i;
  const label = b => (b.getAttribute('aria-label') || b.title || b.innerText || b.value || '').trim().replace(/\s+/g, ' ');
  // the privacy-friendly answer on a cookie banner, in its many wordings
  const privacy = t => /^(reject|decline|refuse|deny|disagree)( all| optional| non-essential| additional| unnecessary)?( cookies)?$/i.test(t) || /^(only|use) (strictly )?(necessary|essential|required)( cookies)?( only)?$/i.test(t) || /^(strictly )?(necessary|essential|required)( cookies)? only$/i.test(t) || /^continue without (accepting|agreeing)$/i.test(t) || /^allow (only )?(necessary|essential|required)( cookies)?( only)?$/i.test(t) || /^no,? thank(s| you)$/i.test(t) || /^(i )?(do not|don.t) (accept|agree|allow)$/i.test(t);
  const clickIt = (b, why) => { b.click(); done.push(why + ': "' + label(b).slice(0, 40) + '"'); };
  // only boxes that float over the page (fixed/sticky) or say they are dialogs — cheap even on huge pages
  const floating = [];
  for (const e of P.all('div,section,aside,form,footer,header,dialog,[role=dialog],[role=alertdialog],[role=region],[aria-modal=true]')) {
    const s = getComputedStyle(e); if (s.display === 'none' || s.visibility === 'hidden') continue;
    if (s.position === 'fixed' || s.position === 'sticky' || e.matches('[role=dialog],[role=alertdialog],[aria-modal=true],dialog[open]')) { if (P.vis(e) && !floating.some(f => f.contains(e))) floating.push(e); }
  }
  // consent pop-ups often live in their own embedded frame: then the whole frame is the banner
  if (window.top !== window && document.body && P.vis(document.body)) floating.push(document.body);
  // 1) cookie banners: pick the privacy-friendly button
  for (const box of floating) {
    if (!/cookie|consent|privacy|gdpr/i.test((box.innerText || '').slice(0, 600))) continue;
    const b = [...box.querySelectorAll('button,a,[role=button],input[type=button],input[type=submit]')].find(b => P.vis(b) && privacy(label(b)));
    if (b) { clickIt(b, 'cookie banner'); break; }
  }
  // 2) dialogs, pop-ups and overlays covering a good part of the screen
  const big = e => { const r = e.getBoundingClientRect(); return r.width * r.height > innerWidth * innerHeight * 0.15; };
  const boxes = floating.filter(e => e.isConnected && (e.matches('[role=dialog],[role=alertdialog],[aria-modal=true],dialog[open]') || (big(e) && (+getComputedStyle(e).zIndex || 0) >= 1)));
  for (const box of boxes.slice(0, 4)) {
    const btns = [...box.querySelectorAll('button,a,[role=button],[aria-label],input[type=button]')].filter(b => P.vis(b));
    const b = btns.find(b => CLOSE.test(label(b))) || btns.find(b => /close|dismiss/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.className + '')) && !/(delete|remove|buy|pay|send|submit|accept)/i.test(label(b)));
    if (b) clickIt(b, 'pop-up ' + P.desc(box));
    else if (box.tagName === 'DIALOG' && box.close) { box.close(); done.push('closed dialog ' + P.desc(box)); }
  }
  const err = /can.t be reached|this site can.t|ERR_[A-Z_]+|page isn.t working|aw, snap/i.test((document.title + ' ' + (document.body ? document.body.innerText.slice(0, 400) : '')));
  return { done, errorPage: err, url: location.href, title: document.title };
}

function pageRect(o) { const e = window.__mnP.target(o); if (!e) return null; e.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }); const r = e.getBoundingClientRect(); return { x: Math.max(0, r.left), y: Math.max(0, r.top), w: Math.min(r.width, innerWidth - Math.max(0, r.left)), h: Math.min(r.height, innerHeight - Math.max(0, r.top)) }; }

/* ---------------- installing the tools ---------------- */
function install(TOOLS, h) {
  const { tabWC, pointFor, js, fjs, framesOf, refFrames, text, sleep, waitLoad, displayUrl, pressKey } = h;
  const TAB = { tab: { type: 'integer', description: 'Tab id from list_tabs. Leave out to use your own tab (the active tab, or a tab of your own if another AI is busy there).' } };
  // ask each frame, but never wait long on one: busy ad frames or frozen pages answer nothing
  // (a frame that did not answer is skipped for 30 s, so loops like wait_for stay quick)
  const silent = new WeakMap();
  // frames can vanish while we look at them (ads reloading): treat a vanished frame as an embedded one that has nothing
  const sub = f => { try { return !!f.parent; } catch { return true; } };
  const ask = (f, fn, arg, ms) => {
    try {
      const isSub = sub(f);
      if (isSub && Date.now() - (silent.get(f) || 0) < 30000) return Promise.resolve(null);
      return fjs(f, page(fn, arg), ms || (isSub ? 2500 : 6000)).catch(e => { if (/did not answer/.test(e.message)) silent.set(f, Date.now()); return null; });
    } catch { return Promise.resolve(null); }
  };
  const wheel = async (wc, x, y, dir, amount) => {
    const d = Math.round(amount || 400), dx = dir === 'left' ? d : dir === 'right' ? -d : 0, dy = dir === 'up' ? d : dir === 'down' ? -d : 0;
    const n = Math.max(1, Math.round(d / 120));
    for (let i = 0; i < n; i++) { wc.sendInputEvent({ type: 'mouseWheel', x: Math.round(x), y: Math.round(y), deltaX: Math.round(dx / n), deltaY: Math.round(dy / n), canScroll: true }); await sleep(16); }
    await sleep(120);
  };
  const press = async (wc, p, { button = 'left', count = 1, hold = 0 } = {}) => {
    if (p.inFrame && p.frame) {
      await fjs(p.frame, `(async () => { const e = (window.__mnQ ? window.__mnQ('[data-mn-target]') : document.querySelector('[data-mn-target]')); if (!e) return false;
        const b = e.getBoundingClientRect(); const o = { bubbles: true, cancelable: true, view: window, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2, button: ${button === 'right' ? 2 : 0} };
        for (const t of ['pointerover', 'mouseover', 'pointerdown', 'mousedown']) e.dispatchEvent(new (t.startsWith('pointer') ? PointerEvent : MouseEvent)(t, o));
        if (typeof e.focus === 'function') e.focus(); await new Promise(r => setTimeout(r, ${+hold || 0}));
        for (const t of ['pointerup', 'mouseup']) e.dispatchEvent(new (t.startsWith('pointer') ? PointerEvent : MouseEvent)(t, o));
        ${button === 'right' ? "e.dispatchEvent(new MouseEvent('contextmenu', o));" : hold ? '' : `for (let i = 0; i < ${count}; i++) e.click(); if (${count} > 1) e.dispatchEvent(new MouseEvent('dblclick', o));`} return true; })()`);
      return;
    }
    const x = Math.round(p.x), y = Math.round(p.y);
    wc.sendInputEvent({ type: 'mouseMove', x, y });
    if (hold) { wc.sendInputEvent({ type: 'mouseDown', x, y, button, clickCount: 1 }); await sleep(+hold); wc.sendInputEvent({ type: 'mouseUp', x, y, button, clickCount: 1 }); return; }
    for (let c = 1; c <= count; c++) { wc.sendInputEvent({ type: 'mouseDown', x, y, button, clickCount: c }); wc.sendInputEvent({ type: 'mouseUp', x, y, button, clickCount: c }); }
  };
  async function findIn(wc, q, limit = 5) {
    const map = refFrames.get(wc.id) || new Map(); refFrames.set(wc.id, map);
    let start = Math.max(0, ...map.keys()) + 1; const out = []; let parsed = null;
    for (const f of framesOf(wc)) {
      const r = await ask(f, pageFind, { q, start, limit }, sub(f) ? 4000 : 8000);
      if (!r) continue; parsed = parsed || r.parsed;
      for (const m of r.matches) { map.set(m.ref, f); out.push({ ...m, inFrame: sub(f) }); start = Math.max(start, m.ref + 1); }
    }
    out.sort((a, b) => b.score - a.score);
    return { parsed, matches: out.slice(0, limit) };
  }

  // ---------- click: long-press, triple, offsets, by description ----------
  TOOLS.click = {
    description: 'Click an element with a real mouse click. Target it by ref from snapshot/find (best), by its visible text (text:"Reject all"), by a plain description (describe:"blue Continue button at the bottom"), by CSS selector, or by x/y. Options: double, triple (selects a line), right, hold_ms (long-press), dx/dy (click that many pixels away from the element, e.g. dx:40 = just right of a label). Waits for any page load and warns if a popup was covering the target.',
    schema: { ref: { type: 'integer' }, text: { type: 'string', description: 'Visible text of the thing to click' }, describe: { type: 'string', description: 'Plain description, e.g. "red Delete icon top right"' }, selector: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, double: { type: 'boolean' }, triple: { type: 'boolean' }, right: { type: 'boolean' }, hold_ms: { type: 'integer', description: 'Long-press: hold the button down this long (e.g. 800)' }, dx: { type: 'number' }, dy: { type: 'number' }, ...TAB },
    run: async a => {
      const { wc } = await tabWC(a.tab);
      let found = null;
      if (a.describe && a.ref == null && !a.selector && a.x == null) {
        const r = await findIn(wc, a.describe, 3);
        if (!r.matches.length) throw new Error(`Nothing on the page fits "${a.describe}". Take a snapshot, or use read_screen if the page draws its text as a picture.`);
        found = r.matches[0]; a = { ...a, ref: found.ref };
      }
      const p = await pointFor(wc, a);
      if (a.dx || a.dy) { if (p.inFrame) throw new Error('dx/dy offsets do not work inside embedded frames; click the element itself.'); p.x += (+a.dx || 0) * wc.getZoomFactor(); p.y += (+a.dy || 0) * wc.getZoomFactor(); }
      const before = wc.getURL();
      await press(wc, p, { count: a.triple ? 3 : a.double ? 2 : 1, button: a.right ? 'right' : 'left', hold: Math.min(+a.hold_ms || 0, 10000) });
      await waitLoad(wc, 15000, p.tag === 'a' || /submit|button/i.test(p.tag || '') ? 1200 : 700);
      const out = { clicked: found ? `[${found.ref}] ${found.kind} "${found.text}"` : (a.ref ?? a.text ?? a.selector ?? [a.x, a.y]), how: a.hold_ms ? `long-press ${a.hold_ms} ms` : a.triple ? 'triple' : a.double ? 'double' : a.right ? 'right' : undefined, element: p.tag ? `${p.tag} "${p.name || ''}"${p.inFrame ? ' (in embedded frame)' : ''}` : undefined, url: displayUrl(wc.getURL()), title: wc.getTitle(), navigated: wc.getURL() !== before };
      if (p.covered) out.warning = `Something was covering the target, so the click landed on ${p.covered}. Run recover (or close that popup), then click again.`;
      if (found && found.score < 4) out.note = 'That was the closest match to your description, not a sure one — check the result.';
      return text(out);
    }
  };

  // ---------- scroll: sideways, inside panels, scroll-until ----------
  TOOLS.scroll = {
    description: 'Scroll. direction up/down/left/right (one screen, or amount pixels) or top/bottom. It scrolls the page, or the panel the page really scrolls (chat lists, inboxes, feeds). within = scroll inside one box (ref/selector/text of something in it — carousels, side panels, timelines). until = keep scrolling until that text is on screen (stops at the end). Bring one element into view with ref/selector alone.',
    schema: { direction: { type: 'string', enum: ['up', 'down', 'left', 'right', 'top', 'bottom'] }, amount: { type: 'number', description: 'Pixels per step' }, until: { type: 'string', description: 'Keep scrolling until this text is on screen' }, max_steps: { type: 'integer', description: 'For until: give up after this many steps, default 20' }, within: { type: 'string', description: 'Visible text or CSS selector of the box (or something inside it) to scroll' }, within_ref: { type: 'integer' }, ref: { type: 'integer' }, selector: { type: 'string' }, smooth: { type: 'boolean' }, wheel: { type: 'boolean', description: 'Use the real mouse wheel (for apps that draw their own scrolling, like video timelines)' }, ...TAB },
    run: async a => {
      const { wc } = await tabWC(a.tab);
      if ((a.ref != null || a.selector) && !a.direction && !a.until) { await pointFor(wc, a); return text('scrolled element into view'); }
      let dir = a.direction || 'down';
      let aim = null, frame = wc.mainFrame;
      if (a.within_ref != null || a.within) {
        aim = await pointFor(wc, a.within_ref != null ? { ref: a.within_ref } : /^[#.\[]|^[a-z]+[#.\[]/i.test(a.within) ? { selector: a.within } : { text: a.within });
        frame = aim.frame || wc.mainFrame;
      }
      const step = async () => {
        if (a.wheel) { const z = wc.getZoomFactor(); const pt = aim || { x: (await fjs(wc.mainFrame, 'innerWidth', 5000).catch(() => 1000)) * z / 2, y: (await fjs(wc.mainFrame, 'innerHeight', 5000).catch(() => 600)) * z / 2 }; await wheel(wc, pt.x, pt.y, dir, a.amount); return { moved: true, scroller: 'mouse wheel' }; }
        let r = await fjs(frame, page(pageScroll, { dir, amount: +a.amount || 0, useTarget: !!aim, smooth: !!a.smooth }), 10000);
        if (!r.moved && !r.anyScroller && !['top', 'bottom'].includes(dir)) { const pt = aim || { x: r.cx * wc.getZoomFactor(), y: r.cy * wc.getZoomFactor() }; await wheel(wc, pt.x, pt.y, dir, a.amount); r = { ...r, scroller: 'mouse wheel (nothing scrollable found)', moved: undefined }; }
        return r;
      };
      if (a.until) {
        const max = Math.min(+a.max_steps || 20, 100);
        for (let i = 0; i <= max; i++) {
          for (const f of framesOf(wc)) { const hit = await ask(f, pageUntil, { needle: a.until }); if (hit) return text({ found: true, after_steps: i, text: hit.text, url: displayUrl(wc.getURL()) }); }
          if (i === max) break;
          const r = await step(); await sleep(250);
          if (r.moved === false && (r.atEnd || r.atStart)) { await sleep(800); for (const f of framesOf(wc)) { const hit = await ask(f, pageUntil, { needle: a.until }); if (hit) return text({ found: true, after_steps: i + 1, text: hit.text }); } const anywhere = (await Promise.all(framesOf(wc).map(f => ask(f, pageHas, { needle: a.until })))).some(Boolean);
            return text({ found: false, reason: anywhere ? `reached the ${r.atEnd ? 'end' : 'start'} of ${r.scroller} without seeing "${a.until}" on screen (it is somewhere on the page — try scroll with within, or find it)` : `"${a.until}" is not anywhere on this page (scrolled to the ${r.atEnd ? 'end' : 'start'})`, steps: i + 1 }); }
        }
        return text({ found: false, reason: `"${a.until}" did not appear after ${max} steps`, steps: max });
      }
      const r = await step();
      return text({ scrolled: dir, what: r.scroller, moved: r.moved, position: r.pos, max: r.max, at_end: r.atEnd || undefined, at_start: r.atStart || undefined });
    }
  };

  // ---------- wait_for: appear, gone, changed, page settled, stops moving ----------
  TOOLS.wait_for = {
    description: 'Wait until something is true, then return (fails after timeout). text/selector appear (default), gone:true = until it disappears (spinners, "Loading…"), changed:true = until the text of selector/ref (or the page) changes, settled:true = until loading finishes, the network goes quiet and loading spinners are gone, stable:true = until an element (ref/selector/text) or the page stops moving and changing. Or just wait ms.',
    schema: { text: { type: 'string' }, selector: { type: 'string' }, ref: { type: 'integer' }, gone: { type: 'boolean' }, changed: { type: 'boolean' }, settled: { type: 'boolean' }, stable: { type: 'boolean' }, ms: { type: 'integer' }, timeout: { type: 'integer', description: 'ms, default 10000 (max 120000)' }, ...TAB },
    run: async a => {
      const { wc } = await tabWC(a.tab);
      const end = Date.now() + Math.min(+a.timeout || 10000, 120000);
      const tgt = (a.ref != null || a.selector) ? { ref: a.ref, selector: a.selector } : null;
      if (!a.text && !tgt && !a.changed && !a.settled && !a.stable) { await sleep(Math.min(+a.ms || 1000, 60000)); return text('waited'); }
      const probeAll = async o => (await Promise.all(framesOf(wc).map(f => ask(f, pageProbe, o)))).filter(Boolean);   // all frames at once
      if (a.settled) {
        // settled = the page has been built, nothing new has been fetched for a moment and no loading spinner shows.
        // (Big pages on a slow connection keep pulling in pictures for a long time; that does not count as busy.)
        let last = -1, quietSince = Date.now(), spin = [], r = null;
        while (Date.now() < end) {
          [r] = await probeAll({ spinner: true });
          if (r) { if (r.resources !== last) { last = r.resources; quietSince = Date.now(); } spin = r.spinner || []; }
          const quiet = Date.now() - quietSince;
          const waiting = netWatch.busy(wc.id);   // a form sent with fetch / XHR is still waiting for its answer
          if (r && r.ready !== 'loading' && !spin.length && !waiting && Date.now() - netWatch.lastStart(wc.id) > 500 && (quiet > 800 && r.ready === 'complete' && !wc.isLoading() || quiet > 2000)) return text({ settled: true, url: displayUrl(wc.getURL()) });
          await sleep(200);
        }
        throw new Error('Timed out: the page is still busy' + (spin.length ? ' — a loading indicator is still showing (' + spin.join(', ') + ')' : r && r.ready === 'loading' ? ' — it is still being built' : ' — it keeps fetching new things'));
      }
      if (a.stable) {
        const st = tgt || (a.text ? { text: a.text } : null); let prev = null, same = 0;
        while (Date.now() < end) {
          const [r] = await probeAll({ stable: true, stableTarget: st });
          const box = r ? r.box : null;
          if (st && box === null) { same = 0; } else if (box === prev) { if (++same >= 3) return text({ stable: true }); } else { same = 0; prev = box; }
          await sleep(150);
        }
        throw new Error('Timed out: it kept moving or changing' + (st && prev === null ? ' (or it is not on the page)' : ''));
      }
      if (a.changed) {
        const watchTarget = tgt || (a.text ? { text: a.text } : null);
        const first = (await probeAll({ watch: true, watchTarget }))[0]; const start = first ? first.watched : null;
        while (Date.now() < end) { await sleep(250); const r = (await probeAll({ watch: true, watchTarget }))[0]; if (r && r.watched !== start) return text({ changed: true, now: String(r.watched || '').slice(0, 300) }); }
        throw new Error('Timed out: nothing changed');
      }
      // appear / gone
      while (Date.now() < end) {
        const rs = await probeAll(tgt ? { ...tgt, text: a.text } : { text: a.text });
        const present = rs.some(r => (a.text == null || r.hasText) && (!tgt || r.visible));
        if (a.gone ? !present : present) return text(a.gone ? 'gone' : 'found');
        await sleep(250);
      }
      throw new Error(a.gone ? 'Timed out: it is still there' : 'Timed out waiting');
    }
  };

  // ---------- find ----------
  TOOLS.find = {
    description: 'Find things on the page from a plain description — words of their text, what kind of thing (button, link, field, checkbox, dropdown, image, tab, heading, toggle), colour and where it is (top/bottom/left/right/middle). E.g. "blue Continue button at the bottom", "search field", "red delete icon top right", or quote exact text: \'"Sign in"\'. Returns the best matches with ref numbers to use in click/type.',
    schema: { describe: { type: 'string' }, limit: { type: 'integer', description: 'Default 5' }, ...TAB }, required: ['describe'],
    run: async a => {
      const { wc } = await tabWC(a.tab);
      const r = await findIn(wc, a.describe, Math.min(+a.limit || 5, 20));
      if (!r.matches.length) return text({ understood: r.parsed, matches: [], tip: 'Nothing fits. Try fewer words, take a snapshot, or use read_screen for text drawn as a picture.' });
      return text({ understood: r.parsed, matches: r.matches.map(m => ({ ref: m.ref, kind: m.kind, text: m.text, color: m.color, at: m.where, on_screen: m.onScreen, score: m.score, matched: m.matched.join(', '), ...(m.inFrame ? { in_embedded_frame: true } : {}) })) });
    }
  };

  // ---------- assert ----------
  TOOLS.assert = {
    description: 'Check that the page is in the state you expect before you carry on (fails with the reason if not). Any mix of: text (must be on the page), absent (must NOT be on the page), selector/ref (must be visible), value / value_contains (that field\'s value or that element\'s text), checked (true/false), url_contains, title_contains. timeout = keep re-checking up to that many ms (for things that take a moment).',
    schema: { text: { type: 'string' }, absent: { type: 'string' }, selector: { type: 'string' }, ref: { type: 'integer' }, value: { type: 'string' }, value_contains: { type: 'string' }, checked: { type: 'boolean' }, url_contains: { type: 'string' }, title_contains: { type: 'string' }, timeout: { type: 'integer' }, ...TAB },
    run: async a => {
      const { wc } = await tabWC(a.tab);
      const end = Date.now() + Math.min(+a.timeout || 0, 60000);
      const tgt = (a.ref != null || a.selector) ? { ref: a.ref, selector: a.selector } : null;
      let fails, passes;
      do {
        fails = []; passes = [];
        const rs = (await Promise.all(framesOf(wc).map(f => ask(f, pageProbe, { text: a.text, absent: a.absent, ...(tgt || {}) })))).filter(Boolean);
        const url = wc.getURL(), title = wc.getTitle();
        const chk = (ok, what) => (ok ? passes : fails).push(what);
        if (a.text != null) chk(rs.some(r => r.hasText), `text "${a.text}" is on the page`);
        if (a.absent != null) chk(!rs.some(r => r.hasAbsent), `text "${a.absent}" is not on the page`);
        const el = tgt ? rs.find(r => r.exists) : null;
        if (tgt) chk(!!el && el.visible, `${a.ref != null ? '[' + a.ref + ']' : a.selector} is visible${el && !el.visible ? ' (it exists but is hidden)' : ''}`);
        if (a.value != null) chk(!!el && el.value.trim() === String(a.value).trim(), `value is "${a.value}"` + (el ? ` (it is "${el.value.slice(0, 80)}")` : ''));
        if (a.value_contains != null) chk(!!el && el.value.toLowerCase().includes(String(a.value_contains).toLowerCase()), `value contains "${a.value_contains}"` + (el ? ` (it is "${el.value.slice(0, 80)}")` : ''));
        if (a.checked != null) chk(!!el && el.checked === !!a.checked, `is ${a.checked ? '' : 'not '}checked`);
        if (a.url_contains != null) chk(url.toLowerCase().includes(String(a.url_contains).toLowerCase()), `address contains "${a.url_contains}" (it is ${displayUrl(url).slice(0, 120)})`);
        if (a.title_contains != null) chk(title.toLowerCase().includes(String(a.title_contains).toLowerCase()), `title contains "${a.title_contains}" (it is "${title.slice(0, 80)}")`);
        if (!passes.length && !fails.length) throw new Error('Nothing to check — give text, absent, selector/ref, value, checked, url_contains or title_contains.');
        if (!fails.length) break;
        if (Date.now() < end) await sleep(300);
      } while (Date.now() < end);
      if (fails.length) throw new Error('CHECK FAILED: ' + fails.join('; ') + (passes.length ? ' | passed: ' + passes.join('; ') : ''));
      return text('PASS: ' + passes.join('; '));
    }
  };

  // ---------- recover ----------
  TOOLS.recover = {
    description: 'Get un-stuck: closes open menus and pop-ups (Escape), dismisses sign-up nags and dialogs, answers cookie banners with the privacy-friendly choice, reloads a crashed or error page, and optionally goes back (back:true) or to an address (url). Never presses buttons that buy, send, delete or accept. Use it when clicks keep missing, a popup is in the way, or the page looks wrong.',
    schema: { back: { type: 'boolean' }, url: { type: 'string' }, reload: { type: 'boolean' }, ...TAB },
    run: async a => {
      const { tab, wc } = await tabWC(a.tab); const did = [];
      if (wc.isCrashed && wc.isCrashed()) { wc.reload(); await waitLoad(wc); did.push('the page had crashed — reloaded it'); }
      if (wc.isLoading()) { await waitLoad(wc, 8000); }
      pressKey(wc, 'Escape'); await sleep(150); pressKey(wc, 'Escape'); await sleep(250); did.push('pressed Escape');
      for (let round = 0; round < 2; round++) {
        let any = false;
        const frames = framesOf(wc); const results = await Promise.all(frames.map(f => ask(f, pageUnblock, {})));
        let reloadNow = false;
        results.forEach((r, i) => { if (r && r.done.length) { any = true; did.push(...r.done); } if (r && r.errorPage && !sub(frames[i]) && !a.reload && !a.back && !a.url) reloadNow = true; });
        if (reloadNow) { wc.reload(); await waitLoad(wc); did.push('error page — reloaded'); }
        if (!any) break; await sleep(500);
      }
      if (a.reload) { wc.reload(); await waitLoad(wc); did.push('reloaded'); }
      if (a.back && wc.navigationHistory.canGoBack()) { wc.navigationHistory.goBack(); await waitLoad(wc); did.push('went back'); }
      if (a.url) { const t = await h.shellReq('resolve', { url: h.checkNavUrl ? h.checkNavUrl(a.url) : String(a.url) }); await wc.loadURL(t).catch(() => {}); await waitLoad(wc); did.push('opened ' + a.url); }
      return text({ tab: tab.id, did, url: displayUrl(wc.getURL()), title: wc.getTitle(), next: 'Take a snapshot to see the page as it is now.' });
    }
  };

  // ---------- read_screen (OCR) ----------
  TOOLS.read_screen = {
    description: 'Read text from the picture of the tab with Windows\' built-in OCR — for text snapshot/read_text cannot see: apps that draw on a canvas (video editors like CapCut, Google Flow, games, maps), text inside images, video frames, PDFs shown as images. Returns each line with an x,y you can click. find = only the lines containing that text. ref/selector = read just that part of the page.',
    schema: { find: { type: 'string' }, ref: { type: 'integer' }, selector: { type: 'string' }, ...TAB },
    run: async a => {
      const { wc } = await tabWC(a.tab);
      const z = wc.getZoomFactor(); const vw = await fjs(wc.mainFrame, 'innerWidth', 5000).catch(() => 0); const cssW = Math.round((vw || 1280) * z);
      let rect = null;
      if (a.ref != null || a.selector) {
        const frame = a.ref != null ? ((refFrames.get(wc.id) || new Map()).get(+a.ref) || wc.mainFrame) : wc.mainFrame;
        if (frame.parent) throw new Error('read_screen of one element inside an embedded frame is not supported — read the whole tab instead.');
        const r = await fjs(frame, page(pageRect, { ref: a.ref, selector: a.selector }));
        if (!r) throw new Error('That element is not on the page.');
        rect = { x: Math.floor(r.x * z), y: Math.floor(r.y * z), width: Math.max(1, Math.ceil(r.w * z)), height: Math.max(1, Math.ceil(r.h * z)) };
        await sleep(100);
      }
      let img = await Promise.race([rect ? wc.capturePage(rect) : wc.capturePage(), new Promise((_, no) => setTimeout(() => no(new Error('Could not take a picture of this tab in time (it may be hidden or still loading).')), 10000))]);
      if (img.isEmpty()) throw new Error('Could not take a picture of this tab (it may be hidden or still loading).');
      const areaCss = rect ? rect.width : cssW;            // width of the area in click coordinates
      const targetW = Math.max(200, Math.min(2600, areaCss * 2));   // bigger picture = better OCR on small text
      if (Math.abs(img.getSize().width - targetW) > 2) img = img.resize({ width: targetW, quality: 'best' });
      const scale = areaCss / img.getSize().width;
      const res = await h.ocr(img.toPNG());
      const lines = (res.lines || []).map(l => {
        const ws = (Array.isArray(l.w) ? l.w : l.w ? [l.w] : []);
        const x0 = Math.min(...ws.map(w => w.x)), y0 = Math.min(...ws.map(w => w.y)), x1 = Math.max(...ws.map(w => w.x + w.w)), y1 = Math.max(...ws.map(w => w.y + w.h));
        const P = (x, y) => [Math.round((rect ? rect.x : 0) + x * scale), Math.round((rect ? rect.y : 0) + y * scale)];
        return { text: l.t, at: ws.length ? P((x0 + x1) / 2, (y0 + y1) / 2) : null, words: ws.map(w => ({ t: w.t, at: P(w.x + w.w / 2, w.y + w.h / 2) })) };
      });
      if (a.find) {
        const q = String(a.find).toLowerCase(); const hits = [];
        for (const l of lines) { if (!l.text.toLowerCase().includes(q)) continue; const first = q.split(/\s+/)[0]; const w = l.words.find(w => w.t.toLowerCase().includes(first)); hits.push({ line: l.text, click_at: w && q.split(/\s+/).length === 1 ? w.at : l.at }); }
        return text(hits.length ? { found: hits.length, matches: hits, note: 'click_at is x,y for click' } : { found: 0, note: `"${a.find}" is not in the picture. The OCR read ${lines.length} lines.` , first_lines: lines.slice(0, 15).map(l => l.text) });
      }
      return text(`${lines.length} lines read (x,y = where to click):\n` + lines.map(l => `(${l.at ? l.at.join(',') : '?'}) ${l.text}`).join('\n'));
    }
  };
}

module.exports = { install, pagePrelude, pageScroll, pageUntil, pageProbe, pageFind, pageUnblock, pageRect, page };
