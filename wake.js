// MiniNet Browser — wake-ups: "wake me when it's done".
// An AI that starts something slow (a video or image generating, an upload, a download, a page loading, waiting for a
// WhatsApp or email reply) calls wake_me with what to wait for and what it will do next, then stops working.
// MiniNet watches by itself — no AI running — and when it happens it WAKES that AI:
//   · chat AIs (Claude, ChatGPT, Gemini, DeepSeek, Grok, Copilot, Perplexity, Mistral, Meta AI, Qwen, Kimi…): MiniNet
//     writes a wake-up message into the AI's own chat in a background tab, so the AI comes back by itself and carries on
//   · Codex: MiniNet resumes its last Codex session with the message
//   · MiniNet's own AIs (Orbit and its helpers, with any brain — also offline Ollama / LM Studio): started again
// If what it waited for never happens, the AI is woken anyway when max_hours runs out, so nobody sleeps forever.
const fs = require('fs');
const path = require('path');

// only real AI chat sites can be written to (MiniNet never "wakes" by posting on other sites)
const AI_CHAT_HOSTS = ['claude.ai', 'chatgpt.com', 'chat.openai.com', 'gemini.google.com', 'aistudio.google.com', 'chat.deepseek.com', 'grok.com', 'copilot.microsoft.com',
  'perplexity.ai', 'www.perplexity.ai', 'chat.mistral.ai', 'www.meta.ai', 'meta.ai', 'chat.qwen.ai', 'www.kimi.com', 'kimi.com', 'poe.com', 'chat.z.ai', 'huggingface.co'];
const NEW_CHAT = [   // where a NEW chat starts, for an AI whose chat address MiniNet does not know yet
  [/claude|anthropic/i, 'https://claude.ai/new'], [/chatgpt|openai|gpt/i, 'https://chatgpt.com/'], [/gemini|bard/i, 'https://gemini.google.com/app'],
  [/deepseek/i, 'https://chat.deepseek.com/'], [/grok|xai/i, 'https://grok.com/'], [/copilot/i, 'https://copilot.microsoft.com/'], [/perplexity/i, 'https://www.perplexity.ai/'],
  [/mistral|le ?chat/i, 'https://chat.mistral.ai/chat'], [/meta ?ai|llama/i, 'https://www.meta.ai/'], [/qwen/i, 'https://chat.qwen.ai/'], [/kimi|moonshot/i, 'https://www.kimi.com/']];
const PAGE_CONDS = ['text', 'gone', 'url_contains', 'title_contains', 'selector', 'done_loading'];
const ALL_CONDS = [...PAGE_CONDS, 'download', 'whatsapp_from', 'email_from', 'seconds'];
const TICK = 4000, RETRY_MS = 90e3, MAX_DELIVERY_TRIES = 3;
const CONTINUE_AFTER = 3 * 60e3, CONTINUE_GAP = 5 * 60e3, MAX_CONTINUES = 12;   // missions: wake a quiet AI after 3 min, at most every 5 min, 12 times
// where the newest conversation is listed, for AIs whose chat address MiniNet does not know (wake the existing chat, not a new one)
const RECENT = { 'claude.ai': { list: 'https://claude.ai/recents', link: 'a[href^="/chat/"]' }, 'chatgpt.com': { list: 'https://chatgpt.com/', link: 'nav a[href^="/c/"], aside a[href^="/c/"], a[href^="/c/"]' } };

function aiChatUrl(u) { try { const x = new URL(u); return x.protocol === 'https:' && AI_CHAT_HOSTS.some(h => x.hostname === h || x.hostname.endsWith('.' + h)) ? x.href : null; } catch { return null; } }
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const oneLine = s => String(s || '').replace(/\s*\n+\s*/g, ' — ').replace(/\s+/g, ' ').trim();
const ago = ms => ms < 90e3 ? Math.round(ms / 1000) + ' seconds' : ms < 5400e3 ? Math.round(ms / 60e3) + ' minutes' : (ms / 3600e3).toFixed(1) + ' hours';

// the chat box of an AI chat site: the lowest, widest visible text box — marked so the type tool can find it
const FIND_BOX = `(() => {
  const vis = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 120 && r.height > 12 && s.visibility !== 'hidden' && s.display !== 'none' && r.top < innerHeight && r.bottom > 0; };
  const c = [...document.querySelectorAll('textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]')].filter(e => vis(e) && !e.disabled && !e.readOnly && !e.closest('[aria-hidden="true"]') && !(e.parentElement && e.parentElement.closest('[contenteditable="true"]')));
  if (!c.length) return null;
  const score = e => { const r = e.getBoundingClientRect(); return r.bottom + r.width / 3; };
  c.sort((a, b) => score(b) - score(a));
  document.querySelectorAll('[data-mn-wake]').forEach(e => e.removeAttribute('data-mn-wake'));
  c[0].setAttribute('data-mn-wake', '1');
  return { tag: c[0].tagName, w: Math.round(c[0].getBoundingClientRect().width) };
})()`;
const LEFT_IN_BOX = `(() => { const e = document.querySelector('[data-mn-wake]'); return e ? String(e.value != null && e.tagName === 'TEXTAREA' ? e.value : e.innerText || '').trim().length : -1; })()`;
const CLICK_SEND = `(() => { const box = document.querySelector('[data-mn-wake]'); const near = box ? (box.closest('form') || box.parentElement.parentElement.parentElement || document) : document;
  const b = [...near.querySelectorAll('button'), ...document.querySelectorAll('button')].find(x => !x.disabled && /send|submit/i.test((x.getAttribute('aria-label') || '') + ' ' + (x.getAttribute('data-testid') || '') + ' ' + (x.title || '') + ' ' + (x.className || '')));
  if (!b) return false; b.click(); return true; })()`;

function install(TOOLS, x) {
  const { tabWC, js, sleep, waitLoad, pressKey, shellReq, notify = () => {}, audit = () => {}, downloadsDir, events, eventSeq, startHelper, helperInfo, orbitWake, codexWake,
    missions = () => [], activity = () => ({ busy: 0, last: 0 }), paused = () => false } = x;
  const continued = new Map();   // mission id -> { n, last }
  let dir = '', watches = [], seq = 0, homes = {}, busy = false, timer = null;
  const file = () => path.join(dir, 'wakeups.json');
  const save = () => { try { const t = file() + '.tmp'; fs.writeFileSync(t, JSON.stringify({ seq, homes, watches: watches.slice(-300) }, null, 1)); fs.renameSync(t, file()); } catch {} };
  const load = () => { try { const d = JSON.parse(fs.readFileSync(file(), 'utf8')); seq = d.seq || 0; homes = d.homes || {}; watches = d.watches || []; } catch {} };

  /* ---------- how to wake each kind of AI ---------- */
  function channelFor(who, chatUrl) {
    if (/^Orbit · Helper \d+$/.test(who)) return { kind: 'helper' };
    if (who === 'Orbit') return { kind: 'orbit' };
    if (/codex/i.test(who)) return { kind: 'codex' };
    const u = aiChatUrl(chatUrl) || homes[norm(who)];
    if (u) return { kind: 'chat', url: u };
    const nc = NEW_CHAT.find(([re]) => re.test(who));
    if (nc) { const host = new URL(nc[1]).hostname; return RECENT[host] ? { kind: 'chat', url: nc[1], recent: true } : { kind: 'chat', url: nc[1], fresh: true }; }
    return { kind: 'inbox' };
  }
  function describeChannel(c) {
    return c.kind === 'chat' ? (c.recent ? `by writing in your most recent chat on ${new URL(c.url).hostname} (give chat_url to be sure it is this one)` : c.fresh ? `by starting a new chat at ${c.url} with your note (tell me your chat address with chat_url to be woken in this same chat)` : `by writing in your chat at ${c.url}`)
      : c.kind === 'codex' ? 'by resuming your Codex session' : c.kind === 'helper' ? 'by starting you again as a MiniNet helper with the same brain' : c.kind === 'orbit' ? 'by writing in the Orbit chat'
      : 'MiniNet does not know how to reach you: it will keep the wake-up in wake_list and tell the owner';
  }

  /* ---------- what to wait for ---------- */
  function describeCond(w) {
    const c = w.cond;
    if (c.text != null) return `"${c.text}" appeared on the page`;
    if (c.gone != null) return `"${c.gone}" disappeared from the page`;
    if (c.url_contains != null) return `the tab's address now contains "${c.url_contains}"`;
    if (c.title_contains != null) return `the page title now contains "${c.title_contains}"`;
    if (c.selector != null) return `${c.selector} is now on the page`;
    if (c.done_loading) return 'the page finished loading';
    if (c.download != null) return c.download ? `a file with "${c.download}" in its name finished downloading` : 'a new download finished';
    if (c.whatsapp_from != null) return `a new WhatsApp message arrived${c.whatsapp_from ? ' in the chat "' + c.whatsapp_from + '"' : ''}`;
    if (c.email_from != null) return `a new email arrived${c.email_from ? ' from "' + c.email_from + '"' : ''}`;
    if (c.seconds != null) return `${c.seconds} seconds passed`;
    if (c.mission) return `your mission ${c.mission} is not finished and you went quiet`;
    return 'the condition was met';
  }
  async function met(w) {
    const c = w.cond;
    if (c.seconds != null) return Date.now() >= w.t + c.seconds * 1000 ? { what: describeCond(w) } : null;
    if (c.download != null) {
      let files = []; try { files = fs.readdirSync(downloadsDir()); } catch {}
      for (const n of files) {
        if (/\.(crdownload|part|tmp|download)$/i.test(n) || (c.download && !n.toLowerCase().includes(String(c.download).toLowerCase()))) continue;
        try { const st = fs.statSync(path.join(downloadsDir(), n)); if (st.isFile() && st.mtimeMs > w.t - 2000 && Date.now() - st.mtimeMs > 3000) return { what: `the file "${n}" finished downloading (${Math.round(st.size / 1024)} KB, in Downloads)` }; } catch {}
      }
      return null;
    }
    if (c.whatsapp_from != null || c.email_from != null) {
      const type = c.whatsapp_from != null ? 'whatsapp' : 'email', want = String(c.whatsapp_from != null ? c.whatsapp_from : c.email_from).toLowerCase();
      const e = events().find(ev => ev.id > w.since && ev.type === type && (!want || String(type === 'whatsapp' ? ev.chat : ev.from || '').toLowerCase().includes(want)));
      return e ? { what: type === 'whatsapp' ? `a new WhatsApp message arrived in "${e.chat}"` : `a new email arrived from ${e.from}: "${String(e.subject || '').slice(0, 120)}"` } : null;
    }
    // page conditions, checked with MiniNet's own tools (run directly: they do not take the tab or need approval)
    try {
      if (c.done_loading) { await TOOLS.wait_for.run({ tab: w.tab, settled: true, timeout: 1500 }); return { what: describeCond(w) }; }
      const a = c.text != null ? { text: c.text } : c.gone != null ? { absent: c.gone } : c.url_contains != null ? { url_contains: c.url_contains } : c.title_contains != null ? { title_contains: c.title_contains } : { selector: c.selector };
      await TOOLS.assert.run({ ...a, tab: w.tab });
      return { what: describeCond(w) };
    } catch (e) {
      if (/No tab with id|tab is closed/i.test(e.message)) return { what: `the tab ${w.tab} was closed before it happened`, odd: true };
      return null;
    }
  }

  /* ---------- waking ---------- */
  function message(w, hit) {
    const late = Date.now() - w.t;
    const head = hit.timeout ? `⏰ MiniNet wake-up for ${w.by}: what you were waiting for did NOT happen within ${ago(late)} (${describeCond(w)} — not yet).`
      : `⏰ MiniNet wake-up for ${w.by}: ${hit.what}${w.tab != null ? ` in MiniNet tab ${w.tab}` : ''} (${ago(late)} after you asked me to watch).`;
    if (w.cond.mission) return oneLine(`⏰ MiniNet: your mission #${w.cond.mission} "${w.then}" is not finished yet (${hit.what}). Call mission_report to see where you stopped, then carry on — finish with mission_finish, or use ask_user if you need the owner. ${w.channel.fresh ? 'This is a new chat because MiniNet did not know your old one. ' : ''}(keep-going wake-up #${w.id})`);
    return oneLine(`${head} Your note to yourself: "${w.then}". ${w.channel.fresh ? 'This is a new chat because MiniNet did not know your old one — use the MiniNet connector to carry on. ' : ''}Carry on with the job now (wake-up #${w.id}).`);
  }
  async function typeInChat(url, msg, recent) {
    const host = new URL(url).hostname, R = recent && RECENT[host];
    const t = await shellReq('open', { url: R ? R.list : url, background: true });
    const id = t.id;
    try {
      const { wc } = await tabWC(id);
      await waitLoad(wc, 30000);
      if (R) {   // the newest conversation in the list = the chat the AI was just working in
        let href = null;
        for (let i = 0; i < 25 && !href; i++) { href = await js(wc, `(() => { const a = document.querySelector(${JSON.stringify(R.link)}); return a ? a.href : null; })()`).catch(() => null); if (!href) await sleep(1000); }
        if (href) { await wc.loadURL(href).catch(() => {}); await waitLoad(wc, 30000); } else await wc.loadURL(url).catch(() => {});
      }
      let box = null;
      for (let i = 0; i < 45 && !box; i++) { box = await js(wc, FIND_BOX).catch(() => null); if (!box) await sleep(1000); }
      if (!box) throw new Error(/login|signin|sign-in|auth/i.test(wc.getURL()) ? `the owner is not signed in to ${host} in MiniNet` : `could not find the message box on ${host}`);
      await TOOLS.type.run({ tab: id, selector: '[data-mn-wake]', text: msg });
      await sleep(700);
      pressKey(wc, 'Enter');
      await sleep(2500);
      let left = await js(wc, LEFT_IN_BOX).catch(() => -1);
      if (left > 0) { await js(wc, CLICK_SEND).catch(() => false); await sleep(2500); left = await js(wc, LEFT_IN_BOX).catch(() => -1); }
      if (left > 0) throw new Error('the message stayed in the box on ' + host + ' (it was not sent)');
      return { tab: id };
    } finally {
      setTimeout(() => { TOOLS.close_tab && TOOLS.close_tab.run({ tab: id }).catch(() => {}); }, 5 * 60e3);   // the AI keeps running on the site's side; tidy up the tab later
    }
  }
  async function deliver(w) {
    const msg = w.message, c = w.channel;
    if (c.kind === 'chat') { const r = await typeInChat(c.url, msg, c.recent); return `wrote in the ${c.recent ? 'most recent ' : ''}chat (${new URL(c.url).hostname}, tab ${r.tab})`; }
    if (c.kind === 'codex') { await codexWake(msg); return 'resumed Codex'; }
    if (c.kind === 'orbit') { await orbitWake(msg); return 'wrote in the Orbit chat'; }
    if (c.kind === 'helper') {
      const task = `You were WOKEN UP by MiniNet. ${msg}\nThe waiting is OVER: do the note now ("${w.then}"). Do not call wake_me again for the same thing.` + (w.helperTask ? `\n\nOnly for background, your task before you rested was: ${w.helperTask}` : '');
      const r = await startHelper({ task, brain: w.helperBrain || null, by: 'Wake-up #' + w.id });
      return 'started ' + r.started + (w.helperBrain ? ' (' + w.helperBrain.provider + (w.helperBrain.model ? ':' + w.helperBrain.model : '') + ')' : '');
    }
    throw new Error('no way to reach this AI');
  }
  async function fire(w, hit) {
    w.status = 'waking'; w.firedAt = w.firedAt || Date.now(); w.happened = hit.what || 'timed out'; w.message = w.message || message(w, hit); save();
    notify({ type: 'wake', text: `${w.by}: ${hit.timeout ? 'wake-up time ran out' : hit.what} — waking it` });
    if (w.channel.kind === 'inbox') { w.status = 'waiting_for_ai'; save(); audit('wake', 'inbox', `#${w.id} for ${w.by}: ${w.happened} (no way to reach it — kept for wake_list)`); notify({ type: 'wake', text: `${w.by} could not be woken automatically: ${w.happened}` }); return; }
    try {
      w.tries = (w.tries || 0) + 1;
      w.how = await deliver(w);
      w.status = 'woke'; w.wokeAt = Date.now(); save();
      audit('wake', 'woke', `#${w.id} woke ${w.by}: ${w.how}`);
      notify({ type: 'wake', text: `Woke ${w.by} (${w.how})` });
    } catch (e) {
      w.lastError = e.message; w.status = w.tries >= MAX_DELIVERY_TRIES ? 'wake_failed' : 'retry'; w.retryAt = Date.now() + RETRY_MS; save();
      audit('wake', 'error', `#${w.id} for ${w.by}: ${e.message}`);
      if (w.status === 'wake_failed') notify({ type: 'wake', text: `Could not wake ${w.by}: ${e.message}` });
    }
  }
  async function keepGoing() {
    if (paused()) return;
    for (const m of missions()) {
      const act = activity(m.client), quiet = Date.now() - Math.max(act.last, m.lastStepAt || 0, m.startedAt);
      if (act.busy || quiet < CONTINUE_AFTER) continue;                                                     // working, or waiting for the owner inside a tool
      if (watches.some(w => w.by === m.client && ['watching', 'waking', 'retry'].includes(w.status))) continue;   // resting on purpose (wake_me)
      const c = continued.get(m.id) || { n: 0, last: 0 };
      if (c.n >= MAX_CONTINUES) { if (!c.told) { c.told = true; continued.set(m.id, c); notify({ type: 'wake', text: `${m.client}'s mission "${m.goal.slice(0, 60)}" stalled after ${MAX_CONTINUES} wake-ups — it needs you` }); } continue; }
      if (Date.now() - c.last < CONTINUE_GAP) continue;
      const channel = channelFor(m.client); if (channel.kind === 'inbox') continue;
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
    asked: new Date(w.t).toISOString(), ...(w.happened ? { happened: w.happened } : {}), ...(w.wokeAt ? { woke: new Date(w.wokeAt).toISOString(), how: w.how } : {}), ...(w.lastError && w.status !== 'woke' ? { problem: w.lastError } : {}) });
  TOOLS.wake_me = {
    level: 'browser',
    description: 'Rest instead of waiting. When something takes a while — a video or image generating, an upload or download, a page loading, waiting for a WhatsApp or email reply — tell MiniNet what to wait for and what you will do next, then STOP (do not keep checking). MiniNet watches by itself and WAKES YOU when it happens: it writes a wake-up message into your chat (Claude, ChatGPT, Gemini, DeepSeek, Grok…), resumes Codex, or restarts MiniNet\'s own AI helpers (offline Ollama too). Give ONE thing to wait for: text (appears on the page), gone (text disappears, e.g. "Generating"), url_contains, title_contains, selector, done_loading, download (part of the file name, or "" for any new download), whatsapp_from (chat name, or "" for any), email_from (sender, or "" for any) or seconds. then = what you will do when woken (it is written into the wake-up so you can carry on). chat_url = the address of the chat you are in (e.g. https://claude.ai/chat/… or https://claude.ai/code/session_…) so MiniNet wakes you in that same chat; MiniNet remembers it for next time.',
    schema: { text: { type: 'string' }, gone: { type: 'string' }, url_contains: { type: 'string' }, title_contains: { type: 'string' }, selector: { type: 'string' }, done_loading: { type: 'boolean' },
      download: { type: 'string' }, whatsapp_from: { type: 'string' }, email_from: { type: 'string' }, seconds: { type: 'integer' },
      then: { type: 'string', description: 'What you will do when woken up.' }, chat_url: { type: 'string', description: 'Your chat\'s address, so you are woken in the same chat.' }, max_hours: { type: 'number', description: 'Wake me anyway after this long (default 12, max 72).' }, tab: { type: 'integer' } },
    required: ['then'],
    run: async (a, who) => {
      const given = ALL_CONDS.filter(k => a[k] != null && a[k] !== false);
      if (given.length !== 1) throw new Error('Give exactly one thing to wait for: ' + ALL_CONDS.join(', ') + (given.length ? ` (you gave ${given.join(', ')})` : '') + '.');
      const k = given[0];
      if (a.chat_url && !aiChatUrl(a.chat_url)) throw new Error('chat_url must be the address of an AI chat site (' + AI_CHAT_HOSTS.slice(0, 8).join(', ') + '…).');
      if (k === 'seconds' && !(+a.seconds > 0)) throw new Error('seconds must be more than 0.');
      const channel = channelFor(who, a.chat_url);
      if (a.chat_url && aiChatUrl(a.chat_url)) { homes[norm(who)] = aiChatUrl(a.chat_url); }
      const w = { id: ++seq, by: who, t: Date.now(), cond: { [k]: k === 'done_loading' ? true : k === 'seconds' ? +a.seconds : String(a[k]) }, tab: PAGE_CONDS.includes(k) ? (a.tab != null ? +a.tab : null) : null,
        then: String(a.then).slice(0, 1500), channel, maxHours: Math.min(72, Math.max(0.05, +a.max_hours || 12)), status: 'watching', since: eventSeq() };
      if (PAGE_CONDS.includes(k) && w.tab == null) throw new Error('Say which tab to watch (tab).');
      if (channel.kind === 'helper') { try { const i = await helperInfo(who); w.helperTask = i.task; w.helperBrain = i.brain || null; w.parent = +((String(i.by || '').match(/^Wake-up #(\d+)/) || [])[1]) || null; } catch {} }
      const parent = w.parent && watches.find(p => p.id === w.parent);
      if (parent && norm(parent.then) === norm(w.then)) throw new Error(`You were already woken up for this. Do it now instead of waiting again: ${parent.then}`);
      w.chain = parent ? (parent.chain || 0) + 1 : 0;
      if (w.chain >= 5) throw new Error('This job has already been woken up 5 times in a row — finish it now or report what is blocking it.');
      // already true? then there is nothing to wait for
      const now = await met(w).catch(() => null);
      if (now && !now.odd && k !== 'seconds') return { content: [{ type: 'text', text: JSON.stringify({ already_done: true, what: now.what, note: 'It has already happened — carry on now, no wake-up needed.' }, null, 2) }] };
      watches.push(w); save();
      audit('wake', 'watch', `#${w.id} for ${who}: wait until ${describeCond(w)}; wake ${channel.kind}${channel.url ? ' ' + channel.url : ''}`);
      notify({ type: 'wake', text: `Watching for ${who}: ${describeCond(w)}` });
      return { content: [{ type: 'text', text: JSON.stringify({ watching: w.id, waiting_for: describeCond(w), wake_by: describeChannel(channel), wake_anyway_after_hours: w.maxHours, note: 'You can stop now — do not keep checking. MiniNet will wake you when it happens.' }, null, 2) }] };
    }
  };
  TOOLS.wake_list = {
    level: 'read',
    description: 'Your wake-ups: what MiniNet is watching for you, and the ones that already happened (when, and how you were woken). Owner\'s own AIs see everyone\'s.',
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
    init(userData) { dir = path.join(userData, 'wake'); fs.mkdirSync(dir, { recursive: true }); load(); for (const w of watches) if (w.status === 'waking') w.status = 'retry'; clearInterval(timer); timer = setInterval(() => tick().catch(() => {}), TICK); },
    list: () => watches.slice(-50).reverse().map(view),
    setHome(who, u) { const ok = aiChatUrl(u); if (ok) { homes[norm(who)] = ok; save(); } return !!ok; },
    describeReach: who => 'MiniNet will wake you ' + describeChannel(channelFor(who)).replace(/^by /, 'by '),
    cancel: id => TOOLS.wake_cancel.run({ wake_up: id }, 'owner'),
    _test: { tick, watches: () => watches, channelFor, message, typeInChat, aiChatUrl, continued }
  };
}
module.exports = { install, aiChatUrl, AI_CHAT_HOSTS };
