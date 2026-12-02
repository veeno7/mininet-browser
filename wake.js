// MiniNet Browser — wake-ups: "wake me when it's done".
// An AI that starts something slow (a video or image generating, an upload, a download, a page loading, waiting for a
// WhatsApp or email reply) calls wake_me with what to wait for and what it will do next, then stops working.
// MiniNet watches by itself — no AI running — and when it happens it WAKES that AI where it lives:
//   · Claude Desktop / Codex Desktop (the apps on this computer): MiniNet opens that AI's own existing conversation
//     in the app and writes the wake-up there, then reads the AI's answer (desktop-wake.js). Never a website, never a
//     new conversation: if the exact conversation cannot be opened and checked, nothing is sent and the owner is told.
//   · MiniNet's own AIs (Orbit and its helpers, with any brain — also offline Ollama / LM Studio): started again
// If what it waited for never happens, the AI is woken anyway when max_hours runs out, so nobody sleeps forever.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const desk = require('./desktop-wake');

const PAGE_CONDS = ['text', 'gone', 'url_contains', 'title_contains', 'selector', 'done_loading', 'changes'];
const ALL_CONDS = [...PAGE_CONDS, 'download', 'whatsapp_from', 'email_from', 'seconds', 'minutes', 'at'];
const TICK = 4000, RETRY_MS = 90e3, MAX_DELIVERY_TRIES = 3;
// Missions (safety net): an AI that stops with its mission unfinished — and did NOT ask to be woken for something — is
// nudged in its conversation after a quiet spell (desktop apps 2 min, MiniNet helpers 3 min; a mission can set its own
// with nudge_after_seconds), at most 12 times in a row. MiniNet never writes while the app shows the AI still working.
// The main way to rest is wake_me: the AI says what it is waiting for and is woken when THAT happens, however long it takes.
const CONTINUE_AFTER = 3 * 60e3, CONTINUE_GAP = 5 * 60e3, MAX_CONTINUES = 12;
const DESK_CONTINUE_AFTER = 120e3;
// "at": a clock time — "21:30" (today, or tomorrow if that has passed; this computer's clock) or a full date-time
function parseAt(v, from = Date.now()) {
  const s = String(v).trim(), m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (m) {
    let h = +m[1]; const ap = (m[4] || '').toLowerCase(); if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0;
    if (h > 23 || +m[2] > 59) return null;
    const d = new Date(from); d.setHours(h, +m[2], +(m[3] || 0), 0); if (d.getTime() <= from) d.setDate(d.getDate() + 1); return d.getTime();
  }
  const t = Date.parse(s); return isNaN(t) ? null : t;
}
const hashText = t => crypto.createHash('sha1').update(String(t || '').replace(/\s+/g, ' ').trim()).digest('hex');
const SOFT_RETRY_MS = 45e3;   // the app is busy, the owner has a draft in its message box, the app is starting…

const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const oneLine = s => String(s || '').replace(/\s*\n+\s*/g, ' — ').replace(/\s+/g, ' ').trim();
const ago = ms => ms < 90e3 ? Math.round(ms / 1000) + ' seconds' : ms < 5400e3 ? Math.round(ms / 60e3) + ' minutes' : (ms / 3600e3).toFixed(1) + ' hours';

function install(TOOLS, x) {
  const { notify = () => {}, audit = () => {}, downloadsDir, events, eventSeq, startHelper, helperInfo, orbitWake,
    missions = () => [], activity = () => ({ busy: 0, last: 0 }), paused = () => false, watchEvents = () => {} } = x;
  const continued = new Map();   // mission id -> { n, last }
  let dir = '', watches = [], seq = 0, homes = {}, busy = false, timer = null;
  const file = () => path.join(dir, 'wakeups.json');
  const save = () => { try { const t = file() + '.tmp'; fs.writeFileSync(t, JSON.stringify({ seq, homes, watches: watches.slice(-300) }, null, 1)); fs.renameSync(t, file()); } catch {} };
  const load = () => {
    try { const d = JSON.parse(fs.readFileSync(file(), 'utf8')); seq = d.seq || 0; homes = d.homes || {}; watches = d.watches || []; } catch {}
    for (const k of Object.keys(homes)) if (!homes[k] || !homes[k].app) delete homes[k];   // old website addresses are not used any more
    for (const w of watches) if (w.channel && ['chat', 'codex'].includes(w.channel.kind)) w.channel = { kind: 'inbox', was: w.channel.kind };
  };

  /* ---------- how to wake each kind of AI ---------- */
  function channelFor(who) {
    if (/^Orbit · Helper \d+$/.test(who)) return { kind: 'helper' };
    if (who === 'Orbit') return { kind: 'orbit' };
    const h = homes[norm(who)];
    if (h && h.app) return { kind: 'desktop', home: h };
    return { kind: 'inbox' };
  }
  function describeChannel(c) {
    return c.kind === 'desktop' ? `by opening your conversation "${c.home.title || c.home.id}" in the ${desk.LABEL[c.home.app]} app on this computer and writing the wake-up there (never a website or a new conversation)`
      : c.kind === 'helper' ? 'by starting you again as a MiniNet helper with the same brain' : c.kind === 'orbit' ? 'by writing in the Orbit chat'
      : 'MiniNet cannot reach you by itself: it keeps the wake-up in wake_list and tells the owner';
  }
  // which desktop conversation is this AI in? (Claude Desktop / Codex Desktop) — remembered as its home
  async function bind(who, link, key, tool) {
    const app = desk.appFor(who);
    if (!app) return null;
    const r = await desk.find(app, link, key, tool);
    homes[norm(who)] = r.home; save();
    return r;
  }

  /* ---------- what to wait for ---------- */
  function describeOne(k, v, w) {
    if (k === 'text') return `"${v}" appeared on the page`;
    if (k === 'gone') return `"${v}" disappeared from the page`;
    if (k === 'url_contains') return `the tab's address now contains "${v}"`;
    if (k === 'title_contains') return `the page title now contains "${v}"`;
    if (k === 'selector') return `${v} is now on the page`;
    if (k === 'done_loading') return 'the page finished loading';
    if (k === 'changes') return v ? `the part of the page at ${v} changed` : 'the page changed';
    if (k === 'download') return v ? `a file with "${v}" in its name finished downloading` : 'a new download finished';
    if (k === 'whatsapp_from') return `a new WhatsApp message arrived${v ? ' in the chat "' + v + '"' : ''}`;
    if (k === 'email_from') return `a new email arrived${v ? ' from "' + v + '"' : ''}`;
    if (k === 'seconds') return `${v} seconds passed`;
    if (k === 'minutes') return `${v} minutes passed`;
    if (k === 'at') return `it is ${new Date(w.atMs).toLocaleString()} (this computer's clock)`;
    if (k === 'mission') return `your mission ${v} is not finished and you went quiet`;
    return 'the condition was met';
  }
  function describeCond(w) { return Object.entries(w.cond).map(([k, v]) => describeOne(k, v, w)).join(' — or — '); }
  async function pageText(w) { const r = await TOOLS.read_text.run({ tab: w.tab, selector: w.cond.changes || undefined, length: 400000 }); return (r.content || []).map(c => c.text || '').join('\n'); }
  async function metOne(w, k, v) {
    const one = what => ({ what: what || describeOne(k, v, w) });
    if (k === 'seconds') return Date.now() >= w.t + v * 1000 ? one() : null;
    if (k === 'minutes') return Date.now() >= w.t + v * 60e3 ? one() : null;
    if (k === 'at') return Date.now() >= w.atMs ? one(`it is now ${new Date().toLocaleTimeString()} (you asked to be woken at ${new Date(w.atMs).toLocaleString()})`) : null;
    if (k === 'download') {
      let files = []; try { files = fs.readdirSync(downloadsDir()); } catch {}
      for (const n of files) {
        if (/\.(crdownload|part|tmp|download)$/i.test(n) || (v && !n.toLowerCase().includes(String(v).toLowerCase()))) continue;
        try { const st = fs.statSync(path.join(downloadsDir(), n)); if (st.isFile() && st.mtimeMs > w.t - 2000 && Date.now() - st.mtimeMs > 3000) return one(`the file "${n}" finished downloading (${Math.round(st.size / 1024)} KB, in Downloads)`); } catch {}
      }
      return null;
    }
    if (k === 'whatsapp_from' || k === 'email_from') {
      const type = k === 'whatsapp_from' ? 'whatsapp' : 'email', want = String(v).toLowerCase();
      const e = events().find(ev => ev.id > w.since && ev.type === type && (!want || String(type === 'whatsapp' ? ev.chat : (ev.from || '') + ' ' + (ev.name || '')).toLowerCase().includes(want)));
      return e ? one(type === 'whatsapp' ? `a new WhatsApp message arrived in "${e.chat}"${e.preview ? ': "' + String(e.preview).slice(0, 120) + '"' : ''}` : `a new email arrived from ${e.name ? e.name + ' <' + e.from + '>' : e.from}: "${String(e.subject || '').slice(0, 120)}"`) : null;
    }
    // page conditions, checked with MiniNet's own tools (run directly: they do not take the tab or need approval)
    try {
      if (k === 'changes') { const h = hashText(await pageText(w)); return w.baseline && h !== w.baseline ? one() : null; }
      if (k === 'done_loading') { await TOOLS.wait_for.run({ tab: w.tab, settled: true, timeout: 1500 }); return one(); }
      const a = k === 'text' ? { text: v } : k === 'gone' ? { absent: v } : k === 'url_contains' ? { url_contains: v } : k === 'title_contains' ? { title_contains: v } : { selector: v };
      await TOOLS.assert.run({ ...a, tab: w.tab });
      return one();
    } catch (e) {
      if (/No tab with id|tab is closed/i.test(e.message)) return { what: `the tab ${w.tab} was closed before it happened`, odd: true };
      return null;
    }
  }
  // several things to wait for: whichever happens first wakes the AI
  async function met(w) {
    for (const [k, v] of Object.entries(w.cond)) { if (k === 'mission') continue; const hit = await metOne(w, k, v).catch(() => null); if (hit) return hit; }
    return null;
  }

  /* ---------- waking ---------- */
  const marker = w => `(MiniNet wake-up #${w.id}, ref ${w.ref || (w.ref = crypto.randomBytes(3).toString('hex'))})`;
  function message(w, hit) {
    const late = Date.now() - w.t, desktop = w.channel.kind === 'desktop';
    const from = desktop ? 'This message was written into this conversation by MiniNet Browser, because you asked it to wake you — it is not from the owner. ' : '';
    const head = hit.timeout ? `⏰ MiniNet wake-up for ${w.by}: what you were waiting for did NOT happen within ${ago(late)} (${describeCond(w)} — not yet).`
      : `⏰ MiniNet wake-up for ${w.by}: ${hit.what}${w.tab != null ? ` in MiniNet tab ${w.tab}` : ''} (${ago(late)} after you asked me to watch).`;
    if (w.cond.mission) return oneLine(`⏰ MiniNet: your mission #${w.cond.mission} "${w.then}" is not finished yet (${hit.what}). ${from}Call mission_report to see where you stopped (your checkpoint), then carry on with the MiniNet tools — finish with mission_finish, or use ask_user if you need the owner. ${marker(w)}`);
    return oneLine(`${head} ${from}Your note to yourself: "${w.then}". Carry on with the job now, using the MiniNet tools. ${marker(w)}`);
  }
  async function deliver(w) {
    const msg = w.message, c = w.channel;
    if (c.kind === 'desktop') {
      const r = await desk.wake(c.home, msg, marker(w));
      const where = `${desk.LABEL[c.home.app]} conversation "${r.title || c.home.title || c.home.id}"`;
      watchAnswer(w, r);
      return r.already ? `the wake-up was already in the ${where} (sent before MiniNet restarted)` : `opened the ${where} in the app and sent the wake-up there`;
    }
    if (c.kind === 'orbit') { await orbitWake(msg); return 'wrote in the Orbit chat'; }
    if (c.kind === 'helper') {
      const task = `You were WOKEN UP by MiniNet. ${msg}\nThe waiting is OVER: do the note now ("${w.then}"). Do not call wake_me again for the same thing.` + (w.helperTask ? `\n\nOnly for background, your task before you rested was: ${w.helperTask}` : '');
      const r = await startHelper({ task, brain: w.helperBrain || null, by: 'Wake-up #' + w.id });
      return 'started ' + r.started + (w.helperBrain ? ' (' + w.helperBrain.provider + (w.helperBrain.model ? ':' + w.helperBrain.model : '') + ')' : '');
    }
    throw new Error('no way to reach this AI');
  }
  // after a desktop app was woken: note when the AI starts, whether it uses MiniNet again, and what it answered
  function watchAnswer(w, sent) {
    w.answer = 'waiting'; save();
    desk.answer(w.channel.home, marker(w), sent, { onStart: () => { w.startedAt = Date.now(); save(); } }).then(r => {
      const act = activity(w.by);
      w.answer = r.ok ? 'answered' : 'unknown'; w.reply = String(r.reply || '').slice(0, 3000); w.answeredAt = Date.now();
      if (act.last > (w.wokeAt || 0)) w.usedMiniNetAgain = new Date(act.last).toISOString();
      save();
      audit('wake', r.ok ? 'answered' : 'no-answer', `#${w.id} ${w.by}: ${w.reply.slice(0, 300)}`);
      notify({ type: 'wake', text: r.ok ? `${w.by} is awake and answered: ${w.reply.slice(0, 140)}` : `${w.by}: ${w.reply.slice(0, 140)}` });
    }).catch(e => { w.answer = 'unknown'; w.reply = e.message; save(); });
  }
  async function fire(w, hit) {
    if (w.cond.mission && !missions().some(m => m.id === w.cond.mission)) { w.status = 'cancelled'; w.lastError = 'the mission was finished or stopped before the wake-up was needed'; save(); return; }
    w.status = 'waking'; w.firedAt = w.firedAt || Date.now(); w.happened = hit.what || 'timed out'; w.message = w.message || message(w, hit); save();
    if (!w.toldFire) { w.toldFire = true; notify({ type: 'wake', text: `${w.by}: ${hit.timeout ? 'wake-up time ran out' : hit.what} — waking it` }); }
    if (w.channel.kind === 'inbox') {
      w.status = 'waiting_for_ai'; save();
      audit('wake', 'inbox', `#${w.id} for ${w.by}: ${w.happened} (no way to reach it — kept for wake_list)`);
      notify({ type: 'wake', text: `${w.by} could not be woken automatically (MiniNet does not know its conversation): ${w.happened}` });
      return;
    }
    try {
      w.how = await deliver(w);
      w.status = 'woke'; w.wokeAt = Date.now(); delete w.waitingOn; save();
      audit('wake', 'woke', `#${w.id} woke ${w.by}: ${w.how}`);
      notify({ type: 'wake', text: `Woke ${w.by} (${w.how})` });
    } catch (e) {
      w.lastError = e.message;
      if (e.soft && Date.now() < w.t + (w.maxHours + 2) * 3600e3) {
        // not a failure: the app is busy, the owner is writing in its message box, or it is still starting — try again soon
        w.status = 'retry'; w.retryAt = Date.now() + SOFT_RETRY_MS;
        if (w.waitingOn !== e.code) { w.waitingOn = e.code; if (e.code === 'owner_draft') notify({ type: 'wake', text: `Waiting to wake ${w.by}: you have an unsent draft in its message box` }); }
        save(); return;
      }
      w.tries = (w.tries || 0) + 1;
      w.status = w.tries >= MAX_DELIVERY_TRIES ? 'wake_failed' : 'retry'; w.retryAt = Date.now() + RETRY_MS; save();
      audit('wake', 'error', `#${w.id} for ${w.by}: ${e.message}`);
      if (w.status === 'wake_failed') notify({ type: 'wake', text: `Could not wake ${w.by}: ${e.message}` });
    }
  }
  async function keepGoing() {
    if (paused()) return;
    for (const m of missions()) {
      const act = activity(m.client), quiet = Date.now() - Math.max(act.last, m.lastStepAt || 0, m.startedAt);
      const channel = m.home && m.home.app ? { kind: 'desktop', home: m.home } : channelFor(m.client), onDesk = channel.kind === 'desktop';
      const after = m.nudgeAfter ? m.nudgeAfter * 1000 : onDesk ? DESK_CONTINUE_AFTER : CONTINUE_AFTER;
      if (act.busy || quiet < after) continue;                                                              // working, or waiting for the owner inside a tool
      if (watches.some(w => w.by === m.client && ['watching', 'waking', 'retry'].includes(w.status))) continue;   // resting on purpose (wake_me), or being woken
      const c = continued.get(m.id) || { n: 0, last: 0 };
      if (c.n >= MAX_CONTINUES) { if (!c.told) { c.told = true; continued.set(m.id, c); notify({ type: 'wake', text: `${m.client}'s mission "${m.goal.slice(0, 60)}" stalled after ${MAX_CONTINUES} wake-ups — it needs you` }); } continue; }
      if (Date.now() - c.last < Math.max(after, onDesk ? 60e3 : CONTINUE_GAP)) continue;
      if (channel.kind === 'inbox') continue;
      c.n++; c.last = Date.now(); continued.set(m.id, c);
      const w = { id: ++seq, by: m.client, t: Date.now(), cond: { mission: m.id }, tab: null, then: m.goal.slice(0, 300), channel, maxHours: 1, status: 'watching', since: eventSeq(), auto: true };
      watches.push(w); save();
      await fire(w, { what: `${m.proven} of ${m.total} checks proven${m.lastStep ? ', last step: ' + m.lastStep.slice(0, 80) : ''}; you stopped ${ago(quiet)} ago` });
    }
  }
  async function tick() {
    if (busy) return; busy = true;
    try {
      await keepGoing().catch(() => {});
      for (const w of watches) {
        if (w.status === 'retry' && Date.now() >= w.retryAt) { await fire(w, { what: w.happened }); continue; }
        if (w.status !== 'watching') continue;
        if (Date.now() > w.t + w.maxHours * 3600e3) { await fire(w, { timeout: true }); continue; }
        const hit = await met(w).catch(() => null);
        if (hit) await fire(w, hit);
      }
    } finally { busy = false; }
  }

  /* ---------- tools ---------- */
  const view = w => ({ wake_up: w.id, for: w.by, waiting_for: describeCond(w), ...(w.tab != null ? { tab: w.tab } : {}), then: w.then, status: w.status, wake_by: describeChannel(w.channel),
    asked: new Date(w.t).toISOString(), ...(w.happened ? { happened: w.happened } : {}), ...(w.wokeAt ? { woke: new Date(w.wokeAt).toISOString(), how: w.how } : {}),
    ...(w.answer ? { answer: w.answer, ...(w.reply ? { reply: w.reply.slice(0, 600) } : {}), ...(w.usedMiniNetAgain ? { used_mininet_again: w.usedMiniNetAgain } : {}) } : {}),
    ...(w.status === 'retry' && w.waitingOn ? { waiting_on: w.waitingOn } : {}), ...(w.lastError && w.status !== 'woke' ? { problem: w.lastError } : {}) });
  TOOLS.wake_me = {
    level: 'browser',
    description: 'Rest instead of waiting — waiting costs tokens, resting costs nothing. When something takes a while (a video or image generating, an upload or download, a page that is slow, a reply you need on WhatsApp, email or a website, a job running by itself), tell MiniNet what to wait for and what you will do next, then STOP your turn. MiniNet watches by itself and WAKES YOU the moment it happens, however long that takes: if you are in the Claude Desktop or Codex Desktop app on this computer, it opens your same conversation and writes the wake-up there (never a website, never a new conversation); MiniNet\'s own helpers are started again. MiniNet finds your conversation by itself. Wait for one or more of these (whichever happens first wakes you): text (appears on the page), gone (text disappears, e.g. "Generating"), changes (the page — or the part at this CSS selector — changes, e.g. a new reply in a chat: "" for the whole page), url_contains, title_contains, selector, done_loading, download (part of the file name, or "" for any new download), whatsapp_from (chat name, or "" for any), email_from (sender, or "" for any), seconds, minutes, at (a clock time like "21:30", or a date-time). Page conditions need tab. then = what you will do when woken (it is written into the wake-up so you can carry on).',
    schema: { text: { type: 'string' }, gone: { type: 'string' }, url_contains: { type: 'string' }, title_contains: { type: 'string' }, selector: { type: 'string' }, done_loading: { type: 'boolean' },
      changes: { type: 'string', description: 'Wake me when the page changes ("") or the part of it at this CSS selector changes.' },
      download: { type: 'string' }, whatsapp_from: { type: 'string' }, email_from: { type: 'string' }, seconds: { type: 'integer' }, minutes: { type: 'number' },
      at: { type: 'string', description: 'A clock time ("21:30", this computer\'s clock) or a date-time ("2026-12-02T09:00+01:00").' },
      then: { type: 'string', description: 'What you will do when woken up.' }, chat_url: { type: 'string', description: 'Only if MiniNet says it cannot find your conversation: its desktop-app link — claude://claude.ai/chat/<id> (Claude Desktop) or codex://threads/<thread id> (Codex Desktop).' }, max_hours: { type: 'number', description: 'Wake me anyway after this long (default 12, max 72).' }, tab: { type: 'integer' } },
    required: ['then'],
    run: async (a, who) => {
      const given = ALL_CONDS.filter(k => a[k] != null && a[k] !== false);
      if (!given.length) throw new Error('Say what to wait for — one or more of: ' + ALL_CONDS.join(', ') + '. With several, whichever happens first wakes you.');
      const cond = {};
      for (const k of given) cond[k] = k === 'done_loading' ? true : ['seconds', 'minutes'].includes(k) ? +a[k] : String(a[k]);
      if (cond.seconds != null && !(cond.seconds > 0)) throw new Error('seconds must be more than 0.');
      if (cond.minutes != null && !(cond.minutes > 0)) throw new Error('minutes must be more than 0.');
      const pageWait = given.some(k => PAGE_CONDS.includes(k));
      const w = { id: ++seq, by: who, t: Date.now(), cond, tab: pageWait ? (a.tab != null ? +a.tab : null) : null,
        then: String(a.then).slice(0, 1500), channel: null, maxHours: Math.min(72, Math.max(0.05, +a.max_hours || 12)), status: 'watching', since: eventSeq() };
      if (pageWait && w.tab == null) { seq--; throw new Error('Say which tab to watch (tab).'); }
      if (cond.at != null) { w.atMs = parseAt(cond.at); if (!w.atMs) { seq--; throw new Error('at must be a clock time like "21:30" or a date-time like "2026-12-02T09:00".'); } if (w.atMs > w.t + 72 * 3600e3) { seq--; throw new Error('at must be within the next 72 hours.'); } w.maxHours = Math.max(w.maxHours, (w.atMs - w.t) / 3600e3 + 0.1); }
      if (cond.changes != null) { try { w.baseline = hashText(await pageText(w)); } catch (e) { seq--; throw new Error('Cannot read that ' + (cond.changes ? 'part of the page (' + cond.changes + ')' : 'page') + ': ' + e.message); } }
      if (cond.whatsapp_from != null || cond.email_from != null) watchEvents();   // start MiniNet's WhatsApp / Gmail watcher
      // where do you live? Claude Desktop / Codex Desktop: find your exact conversation now (an error here means nothing is scheduled)
      let found = null;
      if (desk.appFor(who)) { try { found = await bind(who, a.chat_url, a.then); } catch (e) { seq--; throw new Error('No wake-up was set. ' + e.message); } }
      else if (a.chat_url) { seq--; throw new Error('MiniNet wakes only the Claude Desktop and Codex Desktop apps by their conversation, never a website — chat_url is not used for ' + who + '.'); }
      w.channel = found ? { kind: 'desktop', home: found.home } : channelFor(who);
      if (w.channel.kind === 'helper') { try { const i = await helperInfo(who); w.helperTask = i.task; w.helperBrain = i.brain || null; w.parent = +((String(i.by || '').match(/^Wake-up #(\d+)/) || [])[1]) || null; } catch {} }
      const parent = w.parent && watches.find(p => p.id === w.parent);
      if (parent && norm(parent.then) === norm(w.then)) throw new Error(`You were already woken up for this. Do it now instead of waiting again: ${parent.then}`);
      w.chain = parent ? (parent.chain || 0) + 1 : 0;
      if (w.chain >= 5) throw new Error('This job has already been woken up 5 times in a row — finish it now or report what is blocking it.');
      // already true? then there is nothing to wait for
      const now = await met(w).catch(() => null);
      if (now && !now.odd) return { content: [{ type: 'text', text: JSON.stringify({ already_done: true, what: now.what, note: 'It has already happened — carry on now, no wake-up needed.' }, null, 2) }] };
      watches.push(w); save();
      audit('wake', 'watch', `#${w.id} for ${who}: wait until ${describeCond(w)}; wake ${w.channel.kind}${w.channel.home ? ' ' + w.channel.home.link : ''}`);
      notify({ type: 'wake', text: `Watching for ${who}: ${describeCond(w)}` });
      return { content: [{ type: 'text', text: JSON.stringify({ watching: w.id, waiting_for: describeCond(w), wake_by: describeChannel(w.channel), ...(found ? { your_conversation: { app: desk.LABEL[found.home.app], title: found.home.title, link: found.home.link, found_by: found.how } } : {}),
        wake_anyway_after_hours: w.maxHours, note: 'You can stop now — do not keep checking. MiniNet will wake you when it happens.' }, null, 2) }] };
    }
  };
  TOOLS.wake_list = {
    level: 'read',
    description: 'Your wake-ups: what MiniNet is watching for you, and the ones that already happened (when, how you were woken, and what you answered). Owner\'s own AIs see everyone\'s.',
    schema: { all: { type: 'boolean' } },
    run: async (a, who) => ({ content: [{ type: 'text', text: JSON.stringify(watches.filter(w => a.all || w.by === who).slice(-30).reverse().map(view), null, 2) }] })
  };
  TOOLS.wake_cancel = {
    level: 'browser',
    description: 'Stop a wake-up you asked for (MiniNet stops watching).',
    schema: { wake_up: { type: 'integer' } }, required: ['wake_up'],
    run: async (a, who) => { const w = watches.find(x => x.id === +a.wake_up); if (!w) throw new Error('No wake-up #' + a.wake_up); if (w.by !== who && who !== 'owner') throw new Error('That wake-up belongs to ' + w.by + '.'); if (['watching', 'retry'].includes(w.status)) { w.status = 'cancelled'; save(); } return { content: [{ type: 'text', text: JSON.stringify(view(w)) }] }; }
  };

  return {
    init(userData) {
      dir = path.join(userData, 'wake'); fs.mkdirSync(dir, { recursive: true }); desk.setDir(dir); load();
      for (const w of watches) { if (w.status === 'waking') { w.status = 'retry'; w.retryAt = Date.now() + 10e3; } if (w.answer === 'waiting') w.answer = 'unknown'; }
      if (watches.some(w => w.status === 'watching' && w.cond && (w.cond.whatsapp_from != null || w.cond.email_from != null))) setTimeout(() => { try { watchEvents(); } catch {} }, 15e3);
      clearInterval(timer); timer = setInterval(() => tick().catch(() => {}), TICK);
    },
    stop() { clearInterval(timer); timer = null; },
    list: () => watches.slice(-50).reverse().map(view),
    // a mission remembers its conversation, so MiniNet can wake the AI there if it stops before the mission is finished
    bindHome: (who, link, goal) => bind(who, link, goal, /mission[ _]?start|start a mission/i),
    describeReach: who => 'MiniNet will wake you ' + describeChannel(channelFor(who)),
    describeHome: home => describeChannel({ kind: 'desktop', home }),
    cancel: id => TOOLS.wake_cancel.run({ wake_up: id }, 'owner'),
    _test: { tick, watches: () => watches, channelFor, message, continued, homes: () => homes }
  };
}
module.exports = { install };
