/* MiniNet Browser — AI features: Orbit assistant, agent connections, extensions, live "AI is driving" bar.
   Runs in the browser UI after shell.js (uses its tabs/active/newTab/resolve/showPanel/toast helpers). */

/* ================= AI-is-driving indicator ================= */
let driveTimer = null, aiPaused = false;
const aiBar = $('#aiBar');
window.app.on('agent-event', ev => {
  if (ev.type === 'wake' && ev.text) toast('⏰ ' + ev.text);
  if (ev.type === 'activity') {
    if (ev.status === 'start') {
      aiBar.classList.add('show'); aiBar.classList.remove('paused');
      $('#views').classList.add('driving');
      $('#aiText').textContent = `${ev.client} is using the browser · ${ev.summary}`;
      $('#aiStop').textContent = 'Stop AI';
      clearTimeout(driveTimer);
    } else {
      clearTimeout(driveTimer);
      driveTimer = setTimeout(() => { if (!aiPaused) { aiBar.classList.remove('show'); $('#views').classList.remove('driving'); } }, 4000);
    }
    if (panelOpen === 'agents') renderAgentLog();
  }
  if (ev.type === 'paused') {
    aiPaused = ev.paused;
    $('#views').classList.remove('driving');
    if (aiPaused) { aiBar.classList.add('show', 'paused'); $('#aiText').textContent = 'AI control is paused'; $('#aiStop').textContent = 'Resume'; }
    else { aiBar.classList.remove('show', 'paused'); }
    if (panelOpen === 'agents') showPanel('agents');
  }
  if (ev.type === 'server' && ev.error) toast(ev.error);
  if (ev.type === 'approvals' && panelOpen === 'agents') showPanel('agents');
  if (ev.type === 'business' && panelOpen === 'business' && ev.what !== 'event') showPanel('business');
});
$('#aiStop').onclick = () => { window.app.agentPause(!aiPaused); if (!aiPaused) orbitAbort(); };

/* ================= Permission & questions from AIs ================= */
const openCards = new Map();
function card(id, html, wire) {
  const el = document.createElement('div'); el.className = 'perm'; el.innerHTML = html;
  $('#permWrap').appendChild(el); openCards.set(id, el);
  return new Promise(resolve => wire(el, v => { el.remove(); openCards.delete(id); resolve(v); }));
}
window.app.on('agent-req-cancel', ({ id }) => { const el = openCards.get(id); if (el) { el.remove(); openCards.delete(id); } });
AGENT_OPS.approve = ({ client, plan, action }, id) => card(id, `
  <div class="hd"><img src="icon.png"><b>${esc(client)} wants to use your browser</b></div>
  ${plan ? `<div class="plan">${esc(plan)}</div>` : `<div class="plan">First step: ${esc(action || 'act on a page')}</div>`}
  <small>Once allowed, it carries on by itself — signing in, accepting cookies, clicking Continue. <b>Always allow</b> means it never has to ask again (change it any time in AI control). You can press Stop AI whenever you like.</small>
  <input placeholder="Optional message to the AI">
  <div class="acts"><button class="btn sun" data-a="allow">Just this time</button><button class="btn" data-a="always">Always allow</button><button class="btn" data-a="deny">Deny</button></div>`,
  (el, done) => {
    const msg = () => el.querySelector('input').value.trim();
    el.querySelector('[data-a=always]').onclick = () => done({ allow: true, always: true, reason: msg() });
    el.querySelector('[data-a=allow]').onclick = () => done({ allow: true, reason: msg() });
    el.querySelector('[data-a=deny]').onclick = () => done({ allow: false, reason: msg() });
  });
AGENT_OPS.permission = ({ host, what = [] }, id) => card(id, `
  <div class="hd"><img src="icon.png"><b>${esc(host)} wants ${esc(what.join(' and '))}</b></div>
  <small>Only allow sites you trust. Your choice is remembered for this site — change it any time in Settings → Site permissions.</small>
  <div class="acts"><button class="btn" data-a="allow">Allow</button><button class="btn sun" data-a="block">Block</button></div>`,
  (el, done) => {
    el.querySelector('[data-a=allow]').onclick = () => done({ allow: true });
    el.querySelector('[data-a=block]').onclick = () => done({ allow: false });
  });
AGENT_OPS.ask = ({ client, question, options = [] }, id) => card(id, `
  <div class="hd"><img src="icon.png"><b>${esc(client)} is asking you</b></div>
  <div class="plan">${esc(question)}</div>
  ${options.length ? `<div class="acts" style="margin-bottom:8px">${options.map((o, i) => `<button class="btn" data-o="${i}">${esc(o)}</button>`).join('')}</div>` : ''}
  <input placeholder="Type your answer…"><div class="acts"><button class="btn sun" data-a="send">Send answer</button></div>`,
  (el, done) => {
    el.querySelectorAll('[data-o]').forEach(b => b.onclick = () => done({ answer: options[+b.dataset.o] }));
    const inp = el.querySelector('input');
    const send = () => inp.value.trim() && done({ answer: inp.value.trim() });
    el.querySelector('[data-a=send]').onclick = send; inp.onkeydown = e => { if (e.key === 'Enter') send(); };
    setTimeout(() => inp.focus(), 50);
  });

/* ================= Orbit — built-in AI assistant ================= */
const PROVIDERS = {
  anthropic: { name: 'Claude (Anthropic)', kind: 'anthropic', url: 'https://api.anthropic.com/v1/messages', model: 'claude-sonnet-5-5', key: true, vision: true, keyHelp: 'console.anthropic.com' },
  openai: { name: 'ChatGPT (OpenAI)', kind: 'openai', url: 'https://api.openai.com/v1/chat/completions', model: 'gpt-4.1', key: true, vision: true, keyHelp: 'platform.openai.com' },
  groq: { name: 'Groq (fast, free tier)', kind: 'openai', url: 'https://api.groq.com/openai/v1/chat/completions', model: 'llama-3.3-70b-versatile', key: true, vision: false, keyHelp: 'console.groq.com' },
  gemini: { name: 'Gemini (Google)', kind: 'openai', url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', model: 'gemini-3.8-flash', key: true, vision: true, keyHelp: 'aistudio.google.com/apikey' },
  openrouter: { name: 'OpenRouter (hundreds of models)', kind: 'openai', url: 'https://openrouter.ai/api/v1/chat/completions', model: 'anthropic/claude-sonnet-4.5', key: true, vision: true, keyHelp: 'openrouter.ai' },
  deepseek: { name: 'DeepSeek', kind: 'openai', url: 'https://api.deepseek.com/chat/completions', model: 'deepseek-flash', key: true, vision: false, keyHelp: 'platform.deepseek.com' },
  kimi: { name: 'Kimi (Moonshot AI)', kind: 'openai', url: 'https://api.moonshot.ai/v1/chat/completions', model: 'kimi-k3', key: true, vision: false, keyHelp: 'platform.moonshot.ai' },
  qwen: { name: 'Qwen (Alibaba Model Studio)', kind: 'openai', url: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions', model: 'qwen-plus', key: true, vision: false, keyHelp: 'modelstudio.console.alibabacloud.com' },
  mistral: { name: 'Mistral', kind: 'openai', url: 'https://api.mistral.ai/v1/chat/completions', model: 'mistral-large-latest', key: true, vision: false, keyHelp: 'console.mistral.ai' },
  xai: { name: 'Grok (xAI)', kind: 'openai', url: 'https://api.x.ai/v1/chat/completions', model: 'grok-4', key: true, vision: true, keyHelp: 'console.x.ai' },
  lmstudio: { name: 'LM Studio (free, on this computer)', kind: 'openai', url: 'http://localhost:1234/v1/chat/completions', model: 'local-model', key: false, vision: false, keyHelp: 'lmstudio.ai' },
  ollama: { name: 'Ollama (free, runs on this computer)', kind: 'openai', url: 'http://localhost:11434/v1/chat/completions', model: 'qwen2.5:7b', key: false, vision: false, keyHelp: 'ollama.com' },
  custom: { name: 'Custom (OpenAI-compatible)', kind: 'openai', url: '', model: '', key: true, vision: false, keyHelp: '' }
};
const orbit = Object.assign({ provider: 'ollama', models: {}, urls: {}, speak: false, instructions: '', voice: 'auto', backups: [] }, load('orbit', {}));
function saveOrbit() { store('orbit', orbit); }
function prov(pk = orbit.provider) { return PROVIDERS[pk] || PROVIDERS.ollama; }
function modelName(pk = orbit.provider) { return orbit.models[pk] || prov(pk).model; }
function provUrl(pk = orbit.provider) { return orbit.urls[pk] || prov(pk).url; }

let convo = load('orbitChat', []);   // the chat survives closing the browser (pictures are left out to keep it small)
let saveChatT = 0;
function saveChat() { clearTimeout(saveChatT); saveChatT = setTimeout(() => { try { const slim = convo.slice(-80).map(m => m.role !== 'tool' ? m : { ...m, results: m.results.map(r => ({ ...r, content: r.content.map(c => c.type === 'image' ? { type: 'text', text: '[screenshot]' } : { ...c, text: String(c.text || '').slice(0, 4000) }) })) }); store('orbitChat', slim); } catch {} }, 400); }
let _unused = [];          // neutral format: {role:'user',text} | {role:'assistant',text,calls:[]} | {role:'tool',results:[]}
let running = false, abortFlag = false, toolDefs = null;
function orbitAbort() { abortFlag = true; }

PANELS.orbit = { title: 'Orbit', wide: true, render: renderOrbit };
function renderOrbit(body) {
  body.className = 'chat';
  body.innerHTML = `<div id="oTeam" style="display:none"></div><div id="oMsgs"></div>
    <div id="oInput">
      <textarea id="oText" rows="2" placeholder="Ask Orbit to do anything on the web…  (Enter to send)"></textarea>
      <div class="orow">
        <button class="ic sm mic" id="oMic" title="Speak (voice input)"><svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg></button>
        <button class="ic sm ${orbit.speak ? 'active' : ''}" id="oSpeak" title="Speak replies out loud"><svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/></svg></button>
        <span class="oModel" id="oModel"></span><span class="grow"></span>
        <button class="ic sm" id="oNew" title="New chat"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>
        <button class="ic sm" id="oSet" title="Orbit settings"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/></svg></button>
        <button class="btn sun sm" id="oSend">${running ? 'Stop' : 'Send'}</button>
      </div>
    </div>`;
  $('#oModel').textContent = prov().name.split(' (')[0] + ' · ' + (modelName() || 'no model');
  paintConvo(); paintHelpers();
  const ta = $('#oText');
  ta.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendOrbit(); } };
  ta.oninput = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 160) + 'px'; };
  $('#oSend').onclick = () => running ? orbitAbort() : sendOrbit();
  $('#oNew').onclick = () => { if (running) return; convo = []; paintConvo(); };
  $('#oSet').onclick = () => renderOrbitSettings(body);
  $('#oSpeak').onclick = e => { orbit.speak = !orbit.speak; saveOrbit(); e.currentTarget.classList.toggle('active', orbit.speak); if (!orbit.speak) speechSynthesis.cancel(); toast(orbit.speak ? 'Orbit will speak its replies' : 'Spoken replies off'); };
  $('#oMic').onclick = toggleMic;
  setTimeout(() => ta.focus(), 50);
}
function mdLite(s) {
  return esc(s).replace(/```([\s\S]*?)```/g, (m, c) => '<pre>' + c.replace(/^\w*\n/, '') + '</pre>')
    .replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(https?:\/\/[^\s<)]+)/g, '<a data-href="$1">$1</a>').replace(/\n/g, '<br>');
}
function paintConvo() {
  saveChat();
  const box = $('#oMsgs'); if (!box) return;
  if (!convo.length) {
    box.innerHTML = `<div class="oHello"><img src="icon.png"><b>Hi, I'm Orbit</b>I can browse, click, type, shop, post and build for you — on the real web and inside MiniNet.
      <div class="chips">${['🎬 Make a short video: create an image in Google Flow, turn it into a video, then edit it in CapCut with a title and save it to my Downloads', '💡 Brainstorm ways I could earn online with my skills, research which are real today, and tell me which you can set up for me in this browser', 'Summarize this page', 'Find the top story on Hacker News and summarize it', 'Search YouTube for afrobeats mixes', 'Build an extension that adds a dark mode to every site'].map(c => `<span class="chip">${c}</span>`).join('')}</div></div>`;
    box.querySelectorAll('.chip').forEach(c => c.onclick = () => { $('#oText').value = c.textContent; sendOrbit(); });
    return;
  }
  let html = '';
  for (const m of convo) {
    if (m.role === 'user') html += `<div class="om u">${esc(m.text)}</div>`;
    if (m.role === 'assistant') {
      if (m.text) html += `<div class="om a">${mdLite(m.text)}</div>`;
      for (const c of m.calls || []) html += `<div class="step" data-call="${esc(c.id)}">⚙ <b>${esc(stepLabel(c))}</b><span class="st">${c.status === 'ok' ? '<span class="ok">✓</span>' : c.status === 'err' ? '<span class="bad">✗</span>' : '…'}</span></div>`;
    }
    if (m.role === 'error') html += `<div class="om err">⚠ ${esc(m.text)}</div>`;
    if (m.role === 'note') html += `<div class="step" style="opacity:.85">${esc(m.text)}</div>`;
  }
  if (running) html += '<div class="thinking"><i></i><i></i><i></i></div>';
  box.innerHTML = html;
  box.querySelectorAll('a[data-href]').forEach(a => a.onclick = () => newTab(a.dataset.href));
  box.scrollTop = box.scrollHeight;
  const sb = $('#oSend'); if (sb) sb.textContent = running ? 'Stop' : 'Send';
}
function stepLabel(c) {
  const a = c.args || {};
  if (c.name === 'click') return a.ref != null ? `Click [${a.ref}]` : 'Click';
  if (c.name === 'type') return `Type “${String(a.text || '').slice(0, 40)}”`;
  if (c.name === 'navigate' || c.name === 'open_tab') return (c.name === 'navigate' ? 'Go to ' : 'Open ') + String(a.url || '').slice(0, 50);
  if (c.name === 'snapshot') return 'Read the page';
  if (c.name === 'screenshot') return 'Look at the page';
  if (c.name === 'save_extension') return `Build extension “${a.name}”`;
  return c.name.replace(/_/g, ' ');
}

async function systemPrompt(pk = orbit.provider) {
  if (LOCAL_BRAINS.has(pk)) return localPrompt();
  const base = await window.app.agentInstructions();
  const tab = active ? `The user is currently looking at tab ${active.id}: "${active.title}" — ${display(active.url) || 'the start page'}.` : '';
  return `You are Orbit, the AI assistant built into MiniNet Browser. You act for the user inside their own browser using tools.
${base}
${tab}
Today is ${new Date().toDateString()}.
Work step by step: use snapshot to see the page, act with click/type using [ref] numbers, then check the result. Keep going until the task is done, then reply briefly in plain language.
The user's request is your permission: carry it out fully by yourself — sign up, log in, accept or reject cookies, press Continue, fill forms, check out — without stopping to ask.
Only use ask_user when you need a choice the request didn't cover (which size, which account, a price much higher than expected, or a payment they didn't ask for).
${orbit.instructions ? 'User\'s custom instructions: ' + orbit.instructions : ''}`;
}

// Short prompt for small local models (they read every token slowly on a laptop CPU)
function localPrompt() {
  // keep this text identical between steps so the local model can reuse its cache (no changing tab info here)
  return `You are Orbit, an assistant that uses the user's web browser with tools.
Steps: open_tab or navigate to a site, snapshot to see numbered elements, click/type using ref numbers, read_text to read (read_text with find:"word" shows just the lines about that word). Your own tab is already open — use it; do not open new tabs. To search the web: navigate with url set to the search words (e.g. url:"1 dollar to naira"). To search inside a site: type in its search box with submit:true. After each move you get the start of the page text; use read_text with find for the rest.
Rules: every fact in your answer (names, numbers, titles, prices) must be copied exactly from a tool result in this task — never from memory, never guessed. If you could not find it, say "I could not find it" and why.
Do the whole task yourself, then answer in one or two short sentences.
${orbit.instructions ? 'User notes: ' + orbit.instructions : ''}`;
}
async function getTools() { if (!toolDefs) toolDefs = await window.app.agentTools(); return toolDefs; }
function contentText(content) { return (content || []).filter(c => c.type === 'text').map(c => c.text).join('\n'); }

function toAnthropic(sys, tools, convo, pk = orbit.provider) {
  const msgs = [];
  const toolRounds = convo.filter(m => m.role === 'tool').length;
  let roundIdx = 0;
  const push = (role, blocks) => { const last = msgs[msgs.length - 1]; if (last && last.role === role) last.content.push(...blocks); else msgs.push({ role, content: blocks }); };
  for (const m of convo) {
    if (m.role === 'user') push('user', [{ type: 'text', text: m.text }]);
    if (m.role === 'assistant') {
      const b = []; if (m.text) b.push({ type: 'text', text: m.text });
      for (const c of m.calls || []) b.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args || {} });
      if (b.length) push('assistant', b);
    }
    if (m.role === 'tool') {
      roundIdx++;
      const recent = toolRounds - roundIdx < 2;
      push('user', m.results.map(r => ({
        type: 'tool_result', tool_use_id: r.id, is_error: !!r.isError,
        content: r.content.map(c => c.type === 'image'
          ? (recent ? { type: 'image', source: { type: 'base64', media_type: c.mimeType, data: c.data } } : { type: 'text', text: '[older screenshot removed]' })
          : { type: 'text', text: recent ? c.text : c.text.slice(0, 1500) })
      })));
    }
  }
  return { model: modelName(pk), max_tokens: 4096, system: sys, tools: tools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema })), messages: msgs };
}
function toOpenAI(sys, tools, convo, pk = orbit.provider) {
  const msgs = [{ role: 'system', content: sys }];
  const toolRounds = convo.filter(m => m.role === 'tool').length;
  let roundIdx = 0;
  for (const m of convo) {
    if (m.role === 'user') msgs.push({ role: 'user', content: m.text });
    if (m.role === 'assistant') {
      const o = { role: 'assistant', content: m.text || '' };
      if (m.calls && m.calls.length) o.tool_calls = m.calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args || {}) } }));
      msgs.push(o);
    }
    if (m.role === 'tool') {
      roundIdx++;
      const recent = toolRounds - roundIdx < 2;
      const imgs = [];
      for (const r of m.results) {
        let t = contentText(r.content); if (!recent) t = t.slice(0, 1500); else if (LOCAL_BRAINS.has(pk) && t.length > 3500) t = t.slice(0, 3500) + '\n[… cut to fit a local model — use read_text with offset for more]';
        msgs.push({ role: 'tool', tool_call_id: r.id, content: (r.isError ? 'ERROR: ' : '') + (t || 'done') });
        r.content.filter(c => c.type === 'image').forEach(c => imgs.push(c));
      }
      if (imgs.length && recent && prov(pk).vision) msgs.push({ role: 'user', content: [{ type: 'text', text: 'Screenshot from the tool above:' }, ...imgs.map(c => ({ type: 'image_url', image_url: { url: `data:${c.mimeType};base64,${c.data}` } }))] });
    }
  }
  return { model: modelName(pk), messages: msgs, tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } })), tool_choice: 'auto', ...(LOCAL_BRAINS.has(pk) ? { max_tokens: 700, temperature: 0.2 } : {}) };
}

// Local Ollama: if the chosen model isn't installed, use the best installed model that can use tools
let ollamaChecked = 0;
async function ollamaPick() {
  if (Date.now() - ollamaChecked < 60000) return; ollamaChecked = Date.now();
  try {
    const base = provUrl('ollama').replace(/\/v1\/chat\/completions.*$/, '');
    const r = await window.app.llm({ url: base + '/api/tags', method: 'GET' });
    const names = ((r.ok && r.data && r.data.models) || []).map(m => m.name);
    if (!names.length) return;
    const tuned = names.find(n => /^orbit-/.test(n));   // a model set up for MiniNet (sized context) wins
    if (tuned && modelName('ollama') !== tuned) { orbit.models.ollama = tuned; saveOrbit(); toast('Orbit is using your local model ' + tuned); return; }
    if (names.includes(modelName('ollama')) || names.includes(modelName('ollama') + ':latest')) return;
    const pref = [/^qwen3/, /^qwen2\.5/, /^llama3\.[123]/, /^mistral/, /^gemma3/, /^granite/, /^phi4/, /./];
    for (const p of pref) { const m = names.find(n => p.test(n) && !/embed/i.test(n)); if (m) { orbit.models.ollama = m; saveOrbit(); toast('Orbit is using your local model ' + m); return; } }
  } catch {}
}
const LOCAL_BRAINS = new Set(['ollama', 'lmstudio']);
const LITE_TOOLS = new Set(['open_tab', 'navigate', 'go_back', 'snapshot', 'read_text', 'click', 'type', 'press_key', 'scroll', 'ask_user', 'wake_me', 'get_email_code', 'business_info', 'find_client', 'save_client', 'log_client', 'save_deal', 'verify_payment']);
// Ask one brain (provider) for the next step
async function callBrain(pk, cv, sysExtra = '', exclude = null, model = null) {
  const p = prov(pk), sys = (await systemPrompt(pk)) + (sysExtra ? '\n' + sysExtra : '');
  let tools = await getTools(); if (exclude) tools = tools.filter(t => !exclude.has(t.name));
  if (LOCAL_BRAINS.has(pk)) tools = tools.filter(t => LITE_TOOLS.has(t.name)).map(t => ({ ...t, description: t.description.split(/(?<=\.)\s/)[0].slice(0, 140),
    inputSchema: { ...t.inputSchema, properties: Object.fromEntries(Object.entries(t.inputSchema.properties || {}).map(([k, v]) => [k, { type: v.type, ...(v.items ? { items: v.items } : {}), ...(v.enum ? { enum: v.enum } : {}) }])) } }));   // small local models: fewer, shorter tools
  const url = provUrl(pk);
  if (!url) throw new Error('Set the API address for the custom provider in Orbit settings.');
  if (!modelName(pk) && !model) throw new Error('Choose a model in Orbit settings.');
  if (p.kind === 'anthropic') {
    const r = await window.app.llm({ url, headers: { 'anthropic-version': '2023-06-01' }, body: model ? { ...toAnthropic(sys, tools, cv, pk), model } : toAnthropic(sys, tools, cv, pk), keyName: 'key.' + pk, keyHeader: 'x-api-key', keyPrefix: '' });
    if (!r.ok) throw new Error(r.error);
    const blocks = r.data.content || [];
    return { text: blocks.filter(b => b.type === 'text').map(b => b.text).join('\n').trim(), calls: blocks.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, name: b.name, args: b.input || {} })) };
  }
  if (pk === 'ollama' && !model) await ollamaPick();
  const extra = pk === 'openrouter' ? { 'HTTP-Referer': 'https://mininet.browser', 'X-Title': 'MiniNet Browser' } : {};
  const r = await window.app.llm({ url, headers: extra, body: model ? { ...toOpenAI(sys, tools, cv, pk), model } : toOpenAI(sys, tools, cv, pk), keyName: p.key ? 'key.' + pk : null, timeoutMs: LOCAL_BRAINS.has(pk) ? 900000 : 180000 });
  if (!r.ok) {
    if ((pk === 'ollama' || pk === 'lmstudio') && /timed out/i.test(r.error)) throw new Error(p.name.split(' (')[0] + ' took too long to answer (' + r.error + '). The page may be too big for the local model — try a smaller step.');
    if ((pk === 'ollama' || pk === 'lmstudio') && /ECONNREFUSED/i.test(r.error)) throw new Error(p.name.split(' (')[0] + ' is not running. Start it on this computer (and pull a model that supports tools, e.g. "ollama pull qwen2.5:7b").');
    throw new Error(r.error);
  }
  const msg = (r.data.choices && r.data.choices[0] && r.data.choices[0].message) || {};
  return {
    text: (msg.content || '').trim(),
    calls: (msg.tool_calls || []).map((c, i) => { let a = {}; try { a = JSON.parse(c.function.arguments || '{}'); } catch {} return { id: c.id || ('call_' + Date.now() + i), name: c.function.name, args: a }; })
  };
}

async function anyBrainReady() { for (const k of [orbit.provider, ...(orbit.backups || [])]) { if (!PROVIDERS[k]) continue; if (!prov(k).key || await window.app.secretHas('key.' + k)) return true; } return false; }
/* Brain router: try the main brain, and if it is out of quota, offline or failing, switch to the next backup brain.
   A brain that failed rests for a while (longer for quota limits) before it is tried again. */
const brainRest = new Map();   // provider -> { until, why }
function classifyFail(msg) {
  const m = String(msg || '');
  if (/429|quota|rate.?limit|resource.?exhausted|too many requests|insufficient.?(credit|balance|funds)|billing/i.test(m)) return { kind: 'free limit reached', rest: 15 * 60e3 };
  if (/401|403|invalid.*key|unauthori[sz]ed|permission|no api key/i.test(m)) return { kind: 'key refused', rest: 60 * 60e3 };
  if (/not running|fetch failed|ECONN|ENOTFOUND|network|timed? ?out|socket|EAI_AGAIN/i.test(m)) return { kind: 'not reachable', rest: 60e3 };
  if (/\b5\d\d\b|overloaded|unavailable|internal server/i.test(m)) return { kind: 'overloaded', rest: 2 * 60e3 };
  if (/model.*(not found|does not exist|not supported)|no such model|tool.*not supported|does not support tools/i.test(m)) return { kind: 'model unavailable', rest: 30 * 60e3 };
  return null;   // a real error in the request — don't hide it by switching
}
function brainOrder() {
  const list = [orbit.provider, ...(orbit.backups || [])].filter((k, i, a) => PROVIDERS[k] && a.indexOf(k) === i);
  const now = Date.now(), ready = list.filter(k => !(brainRest.get(k) && brainRest.get(k).until > now));
  return ready.length ? ready : list;   // all resting? try them anyway
}
async function callModel(cv = convo, sysExtra = '', exclude = null, brain = null) {
  const order = brain ? [brain.provider] : brainOrder();
  let lastErr = null; const errs = [];
  for (let i = 0; i < order.length; i++) {
    const pk = order[i];
    if (prov(pk).key && !(await window.app.secretHas('key.' + pk))) { lastErr = new Error(prov(pk).name + ' has no API key'); continue; }
    try {
      const res = await callBrain(pk, cv, sysExtra, exclude, brain && brain.model);
      brainRest.delete(pk);
      if (pk !== orbit.provider) res.brain = pk;
      return res;
    } catch (e) {
      lastErr = e; errs.push(prov(pk).name.split(' (')[0] + ': ' + e.message);
      const c = classifyFail(e.message);
      if (!c || i === order.length - 1) break;
      brainRest.set(pk, { until: Date.now() + c.rest, why: c.kind });
      const next = order[i + 1];
      cv.push({ role: 'note', text: `🧠 ${prov(pk).name.split(' (')[0]}: ${c.kind} — switching to ${prov(next).name.split(' (')[0]}.` });
      if (cv === convo) paintConvo();
    }
  }
  if (errs.length > 1) throw new Error(errs.join('  •  '));
  throw lastErr || new Error('No AI brain is available. Add a key or start Ollama in Orbit settings.');
}

// One agent loop, shared by Orbit and its helper agents
// Which facts in an answer (numbers, "quoted" names, version numbers) never appeared in any tool result of this task
function unverified(answer, cv) {
  const seen = cv.filter(m => m.role === 'tool').flatMap(m => m.results.map(r => contentText(r.content))).join('\n').toLowerCase().replace(/[,\u00a0]/g, '');
  const task = String((cv.find(m => m.role === 'user') || {}).text || '').toLowerCase().replace(/,/g, '');
  const claims = new Set();
  for (const m of answer.matchAll(/["“]([^"”]{3,80})["”]/g)) claims.add(m[1].trim());
  for (const m of answer.matchAll(/\bv?\d[\d,]*(?:\.\d+)+\b|\b\d[\d,]{2,}\b/g)) claims.add(m[0]);
  return [...claims].filter(c => { const k = c.toLowerCase().replace(/,/g, ''); return !seen.includes(k) && !task.includes(k); }).slice(0, 5);
}
const READ_TOOLS = new Set(['read_text', 'snapshot', 'screenshot']);
const MOVE_TOOLS = new Set(['navigate', 'open_tab', 'click', 'type', 'press_key', 'go_back', 'scroll']);
async function runLoop(cv, { client = 'Orbit', owner, sysExtra = '', exclude = null, brain = null, shouldStop = () => false, onPaint = () => {}, onStep = () => {}, onTrace = () => {} } = {}) {
  let finalText = '', factChecked = false, readSinceMove = true, nudges = 0;
  for (let step = 0; step < 80; step++) {
    if (shouldStop()) { cv.push({ role: 'error', text: 'Stopped.' }); break; }
    const res = await callModel(cv, sysExtra, exclude, brain);
    const msg = { role: 'assistant', text: res.text, calls: res.calls.map(c => ({ ...c, status: 'run' })) };
    cv.push(msg); onPaint();
    if (res.text) finalText = res.text;
    if (!res.calls.length) {
      if (!readSinceMove && nudges < 2 && cv.some(m => m.role === 'tool')) {
        nudges++; onTrace({ check: 'answered without reading the page' });
        cv.push({ role: 'user', text: 'You have not read the page since your last action. Call read_text now (use find:"<key word>" for long pages), then answer from what it shows.' });
        continue;
      }
      // fact check: numbers and quoted names in the answer must appear in something a tool actually returned
      const unseen = res.text ? unverified(res.text, cv) : [];
      if (unseen.length && !factChecked) {
        factChecked = true; onTrace({ check: 'unverified: ' + unseen.join(', ') });
        cv.push({ role: 'user', text: `Check your answer: ${unseen.map(x => '"' + x + '"').join(', ')} did not appear in any page you read in this task. Do not answer yet: call read_text with find set to a key word from the task, look at what it returns, then answer only with what it shows. Only say you could not find it after you have looked.` });
        continue;
      }
      if (unseen.length) finalText = res.text + '\n\n⚠ Not confirmed on the page: ' + unseen.join(', ');
      break;
    }
    const results = [];
    for (const c of msg.calls) {
      if (shouldStop()) { results.push({ id: c.id, name: c.name, content: [{ type: 'text', text: 'Stopped by user' }], isError: true }); c.status = 'err'; continue; }
      if (c.name === 'type' && LOCAL_BRAINS.has(orbit.provider) && c.args && c.args.submit == null && !c.args.append) c.args.submit = 'auto';
      const r = await window.app.agentCall(c.name, c.args, client, owner);
      c.status = r.ok && !r.result.isError ? 'ok' : 'err';
      if (READ_TOOLS.has(c.name) && c.status === 'ok') readSinceMove = true;
      if (MOVE_TOOLS.has(c.name) && c.status === 'ok') {
        readSinceMove = false;
        // small local models often answer without looking: show them the page text right away
        if (LOCAL_BRAINS.has(orbit.provider)) {
          let tabId = c.args && c.args.tab; try { const j = JSON.parse(contentText(r.result.content)); tabId = j.opened || j.tab || tabId; } catch {}
          await new Promise(z => setTimeout(z, 1500));
          const look = await window.app.agentCall('read_text', { ...(tabId ? { tab: tabId } : {}), length: 1800 }, client, owner);
          if (look.ok && !look.result.isError) { r.result.content = [...r.result.content, { type: 'text', text: '\nPage text now (start):\n' + contentText(look.result.content) }]; readSinceMove = true; }
        }
      }
      onTrace({ tool: c.name, args: JSON.stringify(c.args || {}).slice(0, 120), ok: c.status === 'ok', saw: (r.ok ? contentText(r.result.content) : 'Error: ' + r.error).replace(/\s+/g, ' ').slice(0, 160) });
      results.push({ id: c.id, name: c.name, content: r.ok ? r.result.content : [{ type: 'text', text: 'Error: ' + r.error }], isError: !r.ok });
      onStep(c); onPaint();
    }
    cv.push({ role: 'tool', results });
  }
  return finalText;
}

async function sendOrbit(textOverride) {
  if (running) return;
  const ta = $('#oText');
  const text = (textOverride || (ta && ta.value) || '').trim();
  if (!text) return;
  if (!(await anyBrainReady())) { toast('Add your ' + prov().name + ' API key first (or a backup brain)'); return renderOrbitSettings($('#panelBody')); }
  if (ta) ta.value = '';
  convo.push({ role: 'user', text });
  running = true; abortFlag = false; paintConvo();
  await window.app.agentRelease('Orbit');   // a new request starts from the tab you are looking at
  let finalText = '';
  try {
    finalText = await runLoop(convo, { sysExtra: 'For jobs with several independent parts (for example: edit a video, answer Instagram messages and research prices), you may start helper agents with start_helper — each works in its own tab at the same time — then use check_helpers to collect their reports. For a single job, just do it yourself.', shouldStop: () => abortFlag, onPaint: paintConvo });
  } catch (e) {
    convo.push({ role: 'error', text: e.message });
  }
  running = false; paintConvo();
  if (orbit.speak && finalText) speak(finalText);
}

/* ---------------- helper agents (a team of Orbits, each in its own tab) ---------------- */
const helpers = []; let helperSeq = 0;
const HELPER_EXCLUDE = new Set(['start_helper', 'stop_helper', 'check_helpers', 'close_other_tabs']);
function helperView(h) { return { name: h.name, brain: h.brain ? h.brain.provider + (h.brain.model ? ':' + h.brain.model : '') : 'Orbit\'s brain', task: h.task.slice(0, 300), status: h.status, tab: h.tab, steps: h.steps, seconds: Math.round(((h.ended || Date.now()) - h.t0) / 1000), started_by: h.by, report: (h.result || '').slice(0, 3000), error: h.error || undefined, trace: (h.trace || []).slice(-15) }; }
async function brainReady(b) { return !!PROVIDERS[b.provider] && (!prov(b.provider).key || await window.app.secretHas('key.' + b.provider)); }
async function startHelper({ task, url, by, brain }) {
  if (!task) throw new Error('Give the helper a task.');
  if (brain && (brain.provider === 'orbit' || !brain.provider)) brain = null;
  if (brain && !PROVIDERS[brain.provider]) throw new Error('Unknown brain "' + brain.provider + '". Use one of: ' + Object.keys(PROVIDERS).join(', ') + '.');
  if (brain && !(await brainReady(brain))) throw new Error(prov(brain.provider).name + ' has no API key yet — the owner can add it in Orbit settings. Free offline choice: brain "ollama".');
  if (helpers.filter(h => h.status === 'running').length >= 8) throw new Error('8 helpers are already running — wait for some to finish (check_helpers) or stop one.');
  if (!brain && !(await anyBrainReady())) throw new Error('Helpers use the AI brains chosen in Orbit settings, and none has an API key yet. Ask the owner to add one (or pick free Ollama) in Orbit settings.');
  const n = ++helperSeq, name = 'Orbit · Helper ' + n, owner = 'helper:' + n;
  const h = { n, name, owner, task, brain: brain || null, by: by || 'Orbit', status: 'running', steps: 0, result: '', tab: null, stop: false, t0: Date.now(), trace: [], cv: [{ role: 'user', text: task }] };
  helpers.push(h);
  const r = await window.app.agentCall('open_tab', { url: url || 'https://www.google.com', background: true }, name, owner);
  if (r.ok) { try { h.tab = JSON.parse(r.result.content[0].text).opened; } catch {} }
  paintHelpers();
  const sys = `You are ${name}, a helper agent started by ${h.by}. Do only this job: ${task}
Your own tab is tab ${h.tab}${url ? ` and it already shows ${url} — start there, and do not guess other addresses` : ''}. Work there (pass tab ${h.tab}, or leave tab out). Other AIs are working in other tabs at the same time — do not touch their tabs.
If the owner must sign in somewhere, use ask_user to let them, then continue. When finished, reply with a short report of what you did and what you found.`;
  runLoop(h.cv, { client: name, owner, sysExtra: sys, exclude: HELPER_EXCLUDE, brain, shouldStop: () => h.stop, onStep: () => { h.steps++; }, onTrace: t => h.trace.push(t), onPaint: paintHelpers })
    .then(t => { h.result = t || '(finished without a report)'; h.status = h.stop ? 'stopped' : 'done'; })
    .catch(e => { h.status = 'failed'; h.error = e.message; })
    .finally(() => { h.ended = Date.now(); paintHelpers(); window.app.agentRelease(owner); toast(name + (h.status === 'done' ? ' finished' : ' ' + h.status)); });
  return { started: name, tab: h.tab, note: 'Working in the background. Use check_helpers to follow it.' };
}
AGENT_OPS.helper = async ({ op, task, url, by, name, brain }) => {
  if (op === 'start') return startHelper({ task, url, by, brain });
  if (op === 'get') { const h = helpers.find(x => x.name === name); if (!h) throw new Error('No helper ' + name); return { task: h.task, brain: h.brain, by: h.by }; }
  if (op === 'list') return helpers.map(helperView);
  if (op === 'stop') { let k = 0; helpers.forEach(h => { if (h.status === 'running' && (name === 'all' || h.name.toLowerCase() === String(name).toLowerCase())) { h.stop = true; k++; } }); paintHelpers(); return { stopping: k }; }
  throw new Error('bad helper op');
};
AGENT_OPS['orbit-wake'] = async ({ text }) => {
  for (let i = 0; i < 120 && running; i++) await new Promise(z => setTimeout(z, 5000));   // Orbit is busy: wait for it (up to 10 minutes)
  if (running) throw new Error('Orbit is still busy');
  sendOrbit(String(text || '').slice(0, 4000));
  return true;
};
let helpersPaintT = 0;
function paintHelpers() {
  clearTimeout(helpersPaintT);
  helpersPaintT = setTimeout(() => {
    const box = $('#oTeam'); if (!box) return;
    if (!helpers.length) { box.innerHTML = ''; box.style.display = 'none'; return; }
    box.style.display = 'block';
    box.innerHTML = `<div class="tmh"><b>Team</b><small>${helpers.filter(h => h.status === 'running').length} working</small></div>` + helpers.slice(-8).map(h => `<div class="tm">
      <span class="dot ${h.status}"></span><div class="tx"><div>${esc(h.name.replace('Orbit · ', ''))} <small>· ${h.steps} steps${h.tab ? ' · tab ' + h.tab : ''}</small></div><small title="${esc(h.task)}">${esc(h.status === 'running' ? h.task : (h.result || h.error || h.task)).slice(0, 140)}</small></div>
      ${h.tab ? `<button class="btn sm" data-ht="${h.tab}">View</button>` : ''}${h.status === 'running' ? `<button class="btn sm" data-hs="${esc(h.name)}">Stop</button>` : ''}</div>`).join('');
    box.querySelectorAll('[data-ht]').forEach(b => b.onclick = () => { const t = tabs.find(x => x.id === +b.dataset.ht); if (t) activate(t); });
    box.querySelectorAll('[data-hs]').forEach(b => b.onclick = () => AGENT_OPS.helper({ op: 'stop', name: b.dataset.hs }));
  }, 80);
}

function renderOrbitSettings(body) {
  body.className = '';
  body.style.padding = '';
  const p = prov();
  body.innerHTML = `
    <div class="set"><b>AI provider</b><small>Orbit uses your own account — your key is stored encrypted on this computer only.</small>
      <select class="inp" id="osProv">${Object.entries(PROVIDERS).map(([k, v]) => `<option value="${k}" ${orbit.provider === k ? 'selected' : ''}>${v.name}</option>`).join('')}</select>
      <label style="display:block">Model<input class="inp" id="osModel" value="${esc(modelName())}" placeholder="model name"></label>
      ${orbit.provider === 'custom' || orbit.provider === 'ollama' || orbit.provider === 'lmstudio' ? `<label style="display:block">API address<input class="inp" id="osUrl" value="${esc(provUrl())}" placeholder="https://…/v1/chat/completions"></label>` : ''}
      ${p.key ? `<label style="display:block">API key <span id="osHas" style="color:var(--dim)"></span><input class="inp" id="osKey" type="password" placeholder="paste your key"></label>
        <small>Get a key at ${esc(p.keyHelp)}</small>` : `<small>No key needed. Install Ollama, then run <code>ollama pull ${esc(modelName())}</code>. Pick a model that supports tools (qwen2.5, llama3.1, mistral-nemo).</small>`}
    </div>
    <div class="set"><b>🧠 Backup brains</b><small>If the main AI runs out of free quota, goes offline or fails, Orbit and its helpers switch to the next one automatically and carry on. Tick the ones you have set up (pick each in the list above once to add its key).</small>
      <div id="osBk">${Object.entries(PROVIDERS).filter(([k]) => k !== orbit.provider && k !== 'custom' || (k === 'custom' && orbit.urls.custom)).map(([k, v]) => `<label style="display:flex;gap:8px;align-items:center;justify-content:flex-start;text-align:left;margin:4px 0"><input type="checkbox" data-bk="${k}" ${(orbit.backups || []).includes(k) ? 'checked' : ''}> <span style="flex:1">${esc(v.name)}</span> <small style="margin:0;color:var(--dim)">${esc(modelName(k) || '')}</small></label>`).join('')}</div></div>
    <div class="set"><b>Voice input</b><small>Talking to Orbit needs a Groq, OpenAI or Gemini key.</small>
      <select class="inp" id="osVoice"><option value="local" ${!orbit.voice || orbit.voice === 'auto' || orbit.voice === 'local' ? 'selected' : ''}>Free — runs on this computer, no key (recommended)</option><option value="groq" ${orbit.voice === 'groq' ? 'selected' : ''}>Groq Whisper (key from Groq)</option><option value="openai" ${orbit.voice === 'openai' ? 'selected' : ''}>OpenAI Whisper (key from OpenAI)</option><option value="gemini" ${orbit.voice === 'gemini' ? 'selected' : ''}>Gemini (key from Google)</option></select>
      <label style="display:flex;gap:8px;align-items:center;margin-top:6px"><input type="checkbox" id="osVoiceTr" ${orbit.voiceTranslate ? 'checked' : ''}> Translate what I say into English (speak Yoruba, French, Pidgin…)</label><small id="voiceProg"></small></div>
    <div class="set"><b>Custom instructions</b><small>Anything Orbit should always know or do.</small>
      <textarea class="inp" id="osInst" style="font:inherit;min-height:80px">${esc(orbit.instructions)}</textarea></div>
    <button class="btn sun wide" id="osSave">Save</button>
    <button class="btn wide" id="osBack">Back to chat</button>`;
  if (p.key) window.app.secretHas('key.' + orbit.provider).then(h => { const el = $('#osHas'); if (el) el.textContent = h ? '· saved ✓ (leave empty to keep)' : '· not set'; });
  $('#osProv').onchange = e => { orbit.provider = e.target.value; saveOrbit(); toolDefs = null; renderOrbitSettings(body); };
  $('#osSave').onclick = async () => {
    orbit.models[orbit.provider] = $('#osModel').value.trim();
    if ($('#osUrl')) orbit.urls[orbit.provider] = $('#osUrl').value.trim();
    orbit.voice = $('#osVoice').value; orbit.voiceTranslate = !!($('#osVoiceTr') && $('#osVoiceTr').checked); orbit.instructions = $('#osInst').value.trim();
    orbit.backups = [...body.querySelectorAll('[data-bk]')].filter(x => x.checked).map(x => x.dataset.bk);
    const k = $('#osKey') && $('#osKey').value.trim();
    if (k) await window.app.secretSet('key.' + orbit.provider, k);
    saveOrbit(); toast('Orbit settings saved'); renderOrbit(body);
  };
  $('#osBack').onclick = () => renderOrbit(body);
}

/* voice input — free Whisper on this computer by default; Groq / OpenAI / Gemini keys are optional */
let rec = null, chunks = [];
async function voiceEngine() {
  if (orbit.voice === 'local' || orbit.voice === 'auto' || !orbit.voice) return 'local';
  return orbit.voice;
}
// record until the button is pressed again, then turn speech into text and hand it to onText
async function recordVoice(btn, onText, opts = {}) {
  if (rec && rec.state === 'recording') { rec.stop(); return; }
  const which = await voiceEngine();
  if (which === 'local') {
    const st = await window.app.voice('status');
    if (!st.installed) { opts.onState && opts.onState('error', st.installing ? 'free voice is still downloading — try again in a minute' : 'setting up free voice (one time, about 150 MB) — try again when it says ready'); toast(st.installing ? 'Voice is still downloading…' : 'Setting up free voice (one time, about 150 MB)…'); if (!st.installing) window.app.voice('install').then(r => toast(r && r.ok ? 'Free voice is ready — press the mic and speak' : 'Voice setup failed: ' + ((r && r.error) || ''))); return; }
  } else if (!(await window.app.secretHas('key.' + which))) { opts.onState && opts.onState('error', 'no key saved for ' + which + ' — switch Voice to "Free" in Orbit settings'); toast('Voice is set to ' + which + ' but no key is saved — switch Voice to "Free" in Orbit settings'); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    rec = new MediaRecorder(stream); chunks = [];
    rec.ondataavailable = e => chunks.push(e.data);
    let meter = null;
    if (opts.onLevel) try {   // a live sound meter, so the owner can see they are being heard
      const ac = new AudioContext(), an = ac.createAnalyser(); an.fftSize = 512; ac.createMediaStreamSource(stream).connect(an);
      const buf = new Uint8Array(an.fftSize);
      const tick = () => { if (!rec || rec.state !== 'recording') { ac.close().catch(() => {}); return; } an.getByteTimeDomainData(buf); let sum = 0; for (const v of buf) sum += (v - 128) * (v - 128); opts.onLevel(Math.min(1, Math.sqrt(sum / buf.length) / 40)); meter = requestAnimationFrame(tick); };
      meter = requestAnimationFrame(tick);
    } catch {}
    rec.onstop = async () => {
      if (meter) cancelAnimationFrame(meter);
      stream.getTracks().forEach(t => t.stop()); btn && btn.classList.remove('rec'); opts.onState && opts.onState('working');
      const blob = new Blob(chunks, { type: 'audio/webm' });
      toast(orbit.voiceTranslate ? 'Got it — transcribing and translating to English…' : 'Got it — writing down what you said…');
      let r;
      try {
        if (which === 'local') r = await window.app.voice('transcribe', { wav: new Uint8Array(await toWavBytes(blob)), translate: !!orbit.voiceTranslate });
        else if (which === 'gemini') r = await geminiTranscribe(blob);
        else {
          const cfg = which === 'groq' ? { url: 'https://api.groq.com/openai/v1/audio/transcriptions', model: 'whisper-large-v3-turbo' } : { url: 'https://api.openai.com/v1/audio/transcriptions', model: 'whisper-1' };
          r = await window.app.transcribe({ ...cfg, keyName: 'key.' + which, audio: new Uint8Array(await blob.arrayBuffer()), mime: 'audio/webm' });
        }
      } catch (e) { r = { ok: false, error: e.message }; }
      if (!r || !r.ok) { opts.onState && opts.onState('error', (r && r.error) || 'failed'); return toast('Voice: ' + ((r && r.error) || 'failed')); }
      const t = (r.text || '').trim().replace(/^\[[^\]]*\]\s*/g, '');
      if (!t || /^\(?(blank_audio|silence|music)\)?$/i.test(t)) { opts.onState && opts.onState('empty'); return toast('I did not hear anything — try again a bit closer to the mic'); }
      onText(t);
    };
    rec.start(); btn && btn.classList.add('rec'); opts.onState ? opts.onState('listening') : toast('Listening… press the mic again when you finish');
  } catch (e) { opts.onState && opts.onState('error', 'microphone not available (' + e.message + ')'); toast('Microphone not available: ' + e.message); }
}
async function toggleMic() { return recordVoice($('#oMic'), t => sendOrbit(t)); }
window.app.on('voice-progress', p => { if (p.label === 'ready') return; const el = document.getElementById('voiceProg'); if (el) el.textContent = p.label + ' ' + p.pct + '%'; else if (p.pct % 25 === 0) toast(p.label + ' downloading… ' + p.pct + '%'); });
async function toWavBytes(blob) { const b64 = await toWavBase64(blob); const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u.buffer; }
// Gemini listens to audio directly: convert the recording to 16 kHz mono WAV and ask it for a transcript
async function toWavBase64(blob) {
  const ctx = new AudioContext();
  const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
  const rate = 16000, len = Math.ceil(buf.duration * rate);
  const off = new OfflineAudioContext(1, len, rate);
  const src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  const out = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const w = (o, str) => [...str].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); out.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true); out.setUint32(24, rate, true);
  out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); w(36, 'data'); out.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
  ctx.close();
  let bin = ''; const bytes = new Uint8Array(out.buffer);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
async function geminiTranscribe(blob) {
  try {
    const data = await toWavBase64(blob);
    const r = await window.app.llm({ url: PROVIDERS.gemini.url, keyName: 'key.gemini', body: { model: orbit.models.gemini || PROVIDERS.gemini.model,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Transcribe this audio exactly. Reply with only the words spoken, nothing else.' }, { type: 'input_audio', input_audio: { data, format: 'wav' } }] }] } });
    if (!r.ok) return { ok: false, error: r.error };
    return { ok: true, text: ((r.data.choices && r.data.choices[0].message.content) || '').trim() };
  } catch (e) { return { ok: false, error: e.message }; }
}

window.app.on('ask-orbit', text => { showPanel('orbit'); setTimeout(() => { $('#oText').value = 'About this: "' + text.slice(0, 2000) + '"\n'; $('#oText').focus(); }, 60); });

/* ================= Connect AI agents ================= */
PANELS.agents = { title: 'Connect your AI', render: renderAgents };
const AI_ICON = { claude: ['#d97757', 'C'], 'claude-code': ['#b4572f', '>_'], codex: ['#10a37f', 'Cx'], cursor: ['#3b3b4f', 'Cu'], windsurf: ['#0ea5a3', 'W'], vscode: ['#2f80ed', 'VS'], gemini: ['#4f7df3', 'G'],
  web: ['#7c5cff', '🌍'], orbit: ['#ff9a4d', '◎'], scripts: ['#55597a', '{ }'] };
const aiIcon = id => { const [bg, t] = AI_ICON[id] || ['#55597a', '?']; return `<span class="cxi" style="background:${bg}">${t}</span>`; };
async function renderAgents(body) {
  body.className = 'cx';
  const c = await window.app.agentConfig();
  const apps = await window.app.aiApps('status').catch(() => []);
  const found = apps.filter(a => a.installed || a.connected), others = apps.filter(a => !a.installed && !a.connected);
  const nConn = apps.filter(a => a.connected).length;
  const aw = await window.app.away('get').catch(() => null);
  const row = a => `<div class="cxr${a.connected ? ' on' : ''}">${aiIcon(a.id)}<div class="cxt"><b>${esc(a.name)}</b><small>${a.connected ? '<span class="ok">● Connected</span>' : esc(a.line)}</small></div>
    ${a.connected ? `<button class="btn sm" data-ai-rm="${a.id}" title="Remove MiniNet from ${esc(a.name)}">Remove</button>` : `<button class="btn sm sun" data-ai-add="${a.id}">Connect</button>`}</div>`;
  body.innerHTML = `
    <div class="cxhero ${c.enabled ? (c.paused ? 'paused' : 'live') : 'off'}">
      <label class="cxsw"><span><b>AI can use this browser</b><small>${!c.enabled ? 'Off — no AI can control it' : c.paused ? 'Paused — AIs wait until you press Resume' : nConn ? `On · ${nConn} app${nConn > 1 ? 's' : ''} connected` : 'On · connect an app below'}</small></span><input type="checkbox" class="tog" id="cxOn" ${c.enabled ? 'checked' : ''}></label>
      <div class="cxseg"><button data-mode="ask" class="${c.mode !== 'auto' ? 'on' : ''}">Ask me first</button><button data-mode="auto" class="${c.mode === 'auto' ? 'on' : ''}">Let them work</button></div>
      ${c.enabled ? `<button class="btn wide" id="cxPause">${c.paused ? '▶ Resume AI' : '⏸ Pause all AI'}</button>` : ''}
    </div>
    ${aw ? awayCard(aw) : ''}
    <div class="cxh">Your AI apps <small>${found.length ? 'found on this computer' : 'none found yet'}</small></div>
    <div class="cxl">${found.map(row).join('') || '<small class="cxnone">No AI apps found. Install one of the apps below, or use MiniNet\'s own AI, Orbit.</small>'}</div>
    ${others.length ? `<details class="cxmore"><summary>More apps (${others.length})</summary><div class="cxl">${others.map(row).join('')}</div></details>` : ''}
    <div class="cxh">Also works with</div>
    <div class="cxl">
      <div class="cxr">${aiIcon('web')}<div class="cxt"><b>ChatGPT, Claude.ai, Grok</b><small>AI on the web — through a private link</small></div><button class="btn sm" id="cxWeb">Get link</button></div>
      <div class="cxr">${aiIcon('orbit')}<div class="cxt"><b>Orbit</b><small>MiniNet's own AI — free with Ollama</small></div><button class="btn sm" id="cxOrbit">Open</button></div>
      <div class="cxr">${aiIcon('scripts')}<div class="cxt"><b>Terminal &amp; scripts</b><small>Any program, over MCP or HTTP</small></div><button class="btn sm" id="cxCopy">Copy</button></div>
    </div>
    <details class="cxadv" id="cxAdv"><summary>Advanced — keys, links, port, activity</summary><div id="cxAdvBody"></div></details>`;
  $('#cxOn').onchange = async e => { await window.app.agentConfig({ enabled: e.target.checked }); setTimeout(() => showPanel('agents'), 300); };
  body.querySelectorAll('.cxseg [data-mode]').forEach(b => b.onclick = async () => { await window.app.agentConfig({ mode: b.dataset.mode }); toast(b.dataset.mode === 'auto' ? 'Connected AIs can work straight away' : 'AIs will ask you once before they start'); showPanel('agents'); });
  if ($('#cxPause')) $('#cxPause').onclick = () => { window.app.agentPause(!c.paused); setTimeout(() => showPanel('agents'), 300); };
  if ($('#cxAway')) $('#cxAway').onchange = async e => { const r = await window.app.away('set', { on: e.target.checked }); toast(r.on ? 'Away mode on — your AIs keep working while you are gone' : 'Away mode off'); showPanel('agents'); };
  if ($('#cxClaudeIn')) $('#cxClaudeIn').onclick = async () => {
    await window.app.away('claude-login'); toast('Claude\'s sign-in opened — approve it in your browser, then come back here');
    let n = 0; const t = setInterval(async () => { const r = await window.app.away('claude-check').catch(() => null); if ((r && r.claude && r.claude.signedIn) || ++n > 40) { clearInterval(t); if (r && r.claude && r.claude.signedIn) toast('Claude is signed in ✓ — it can work in the background now'); showPanel('agents'); } }, 6000);
  };
  if ($('#cxAwayBat')) $('#cxAwayBat').onchange = async e => { await window.app.away('set', { battery: e.target.checked }); showPanel('agents'); };
  const act = async (id, op) => {
    const a = apps.find(x => x.id === id);
    if (op === 'remove' && !confirm(`Remove MiniNet Browser from ${a.name}? It will no longer be able to use this browser.`)) return;
    const r = await window.app.aiApps(op, id).catch(e => ({ ok: false, error: e.message }));
    if (r && r.ok) toast(op === 'remove' ? `${a.name}: removed` : `${a.name} connected ✓ — ${r.after}`); else toast(`${a.name}: ${(r && r.error) || 'could not change its settings'}`);
    showPanel('agents');
  };
  body.querySelectorAll('[data-ai-add]').forEach(b => b.onclick = () => act(b.dataset.aiAdd, 'connect'));
  body.querySelectorAll('[data-ai-rm]').forEach(b => b.onclick = () => act(b.dataset.aiRm, 'remove'));
  const adv = $('#cxAdv'); let advDone = false;
  adv.addEventListener('toggle', () => { if (adv.open && !advDone) { advDone = true; renderAgentsAdvanced($('#cxAdvBody')); } });
  $('#cxWeb').onclick = () => { adv.open = true; setTimeout(() => { const t = document.getElementById('tunBox'); if (t) t.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, 250); };
  $('#cxOrbit').onclick = () => showPanel('orbit');
  $('#cxCopy').onclick = async () => { const m = await window.app.mcpConfigs(); window.app.copy(`MiniNet Browser — AI connection\nMCP (HTTP): ${m.http.url}\nHeader: Authorization: Bearer ${m.http.token}\n\nMCP (stdio):\n${JSON.stringify(m.stdio, null, 2)}\n\nPlain HTTP: ${m.curl}`); toast('Copied the connection details — keep them private'); };
}
function awayCard(a) {
  const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 90 ? m + ' min ago' : Math.round(m / 60) + ' h ago'; };
  const bits = [];
  if (a.missions && a.missions.length) bits.push(a.missions.length + ' mission' + (a.missions.length > 1 ? 's' : '') + ' running');
  if (a.waiting) bits.push(a.waiting + ' wake-up' + (a.waiting > 1 ? 's' : '') + ' waiting');
  if (a.background && a.background.length) bits.push('an AI is working in the background');
  if (a.keepingAwake) bits.push('keeping the laptop awake');
  const line = !a.on ? 'Off — your AIs stop when you leave the screen' : bits.length ? bits.join(' · ') : 'On — nothing running right now';
  const recent = (a.recent || []).filter(w => w.how || w.happened).slice(0, 3).map(w => `<div class="cxw"><b>${esc(w.by)}</b> ${esc(w.status === 'woke' ? (w.answer === 'answered' ? 'woke and answered' : 'woken') : w.status.replace(/_/g, ' '))} <small>${ago(w.at)}${w.reply ? ' — ' + esc(w.reply.slice(0, 90)) : w.happened ? ' — ' + esc(w.happened.slice(0, 90)) : ''}</small></div>`).join('');
  return `<div class="cxaway ${a.on ? 'live' : ''}">
    <label class="cxsw"><span><b>🌙 While you're away</b><small>${esc(line)}</small></span><input type="checkbox" class="tog" id="cxAway" ${a.on ? 'checked' : ''}></label>
    <small class="cxawh">Keeps your AIs working on their missions for days: MiniNet starts with Windows, reopens if it closes, keeps the laptop awake while an AI has work, and wakes Codex in the background even when the screen is locked.</small>
    ${a.on ? `<label class="cxbat"><input type="checkbox" id="cxAwayBat" ${a.battery ? 'checked' : ''}> Keep working on battery too${a.onBattery ? ' (on battery now)' : ''}</label>` : ''}
    ${a.on ? `<div class="cxwho"><div><b>Codex</b> <small>${a.codex ? '<span class="ok">● works in the background</span>' : 'not found on this computer'}</small></div>
      <div><b>Claude</b> <small>${!a.claude || !a.claude.found ? 'Claude Desktop not found' : a.claude.signedIn ? '<span class="ok">● works in the background</span> — Claude Code takes over a Claude Desktop chat\'s mission when the screen is locked' : 'needs one sign-in to work in the background' + (a.screenOn ? ' — until then the screen stays on so it never locks' : '')}</small>
      ${a.claude && a.claude.found && !a.claude.signedIn ? '<button class="btn sm sun" id="cxClaudeIn">Sign in once</button>' : ''}</div></div>` : ''}
    ${a.on && recent ? `<div class="cxwl">${recent}</div>` : ''}
  </div>`;
}
async function renderAgentsAdvanced(body) {
  const c = await window.app.agentConfig();
  const m = await window.app.mcpConfigs();
  body.innerHTML = `
    ${c.approved.length ? '<div class="set"><b>AIs you allowed</b>' + c.approved.map(a => `<div class="pi"><div class="tx"><div>✓ ${esc(a.client)}${a.always ? ' <span class="ok">· always allowed</span>' : ''}</div><small>${esc(a.plan || (a.always ? 'never needs to ask' : 'allowed'))}</small></div><button class="btn sm" data-revoke="${esc(a.client)}">Remove</button></div>`).join('') + '</div>' : ''}
    <div class="set"><b>🌍 Connector link — Claude.ai, ChatGPT &amp; any AI on the internet</b>
      <small>A private, secure web link so cloud AIs (Claude.ai, ChatGPT, Gemini agents…) can use this browser as their eyes and hands. Approval cards still protect you.</small>
      <div id="tunBox"></div></div>

    <div class="set"><b>🔑 One link per AI app</b>
      <small>Give ChatGPT, Grok and others their <b>own</b> link, so each shows up by name and can be removed alone. Access: <b>Look only</b> · <b>Browser</b> (use websites) · <b>Business</b> (browser + clients, deals, payment checks) · <b>Full</b>.</small>
      <div id="agLinks">${(c.links || []).map(l => `<div class="pi"><div class="tx"><div>${esc(l.name)} · <select class="inp" data-lvl="${l.id}" style="width:auto;display:inline;margin:0;padding:2px 4px">${['read', 'browser', 'business', 'full'].map(v => `<option value="${v}" ${l.level === v ? 'selected' : ''}>${({ read: 'Look only', browser: 'Browser', business: 'Business', full: 'Full' })[v]}</option>`).join('')}</select></div><small>${l.lastUsed ? 'last used ' + new Date(l.lastUsed).toLocaleString() : 'not used yet'}</small></div><button class="btn sm" data-lcopy="${l.id}">Copy link</button><button class="btn sm" data-ldel="${l.id}">Remove</button></div>`).join('') || '<small>No extra links yet.</small>'}</div>
      <div style="display:flex;gap:6px;margin-top:6px"><input class="inp" id="agLName" placeholder="App name, e.g. ChatGPT or Grok" style="margin:0"><select class="inp" id="agLLevel" style="width:auto;margin:0"><option value="browser">Browser</option><option value="business">Business</option><option value="read">Look only</option><option value="full">Full</option></select><button class="btn sun sm" id="agLAdd">Add</button></div>
      <small style="margin-top:6px"><b>ChatGPT</b> (Plus/Pro/Business, on the web): Settings → Security → turn on <b>Developer mode</b> → Plugins/Apps → <b>+</b> → paste the link, no sign-in. In a chat: + → Developer mode → pick MiniNet.<br><b>Grok</b> (paid plan): grok.com/connectors → New Connector → Custom → paste the link.<br><b>Claude.ai</b>: Customize → Connectors → Add custom connector → paste the link.</small></div>

    <div class="set"><b>💻 Local link — AIs on this computer (Ollama tools, LM Studio, scripts)</b>
      <small>Permanent while this browser is open. Any MCP app on this computer can use it directly; OpenAPI tools can use the second link.</small>
      <div class="codebox">http://127.0.0.1:${c.port}/t/••••••/mcp</div>
      <button class="btn sm" data-copy-raw="${esc(`http://127.0.0.1:${c.port}/t/${c.token}/mcp`)}">Copy MCP link</button> <button class="btn sm" data-copy-raw="${esc(`http://127.0.0.1:${c.port}/t/${c.token}/openapi.json`)}">Copy OpenAPI link</button>
      <small style="margin-top:6px">Running a local model? Choose <b>Ollama</b> in Orbit settings and it drives the browser for free.</small></div>


    <div class="set"><b>Claude Code</b><small>Run this once in a terminal:</small>
      <div class="codebox">${esc(m.claudeCode.replace(c.token, '<your-key>'))}</div><button class="btn sm" data-copy-raw="${esc(m.claudeCode)}">Copy</button></div>

    <div class="set"><b>Cursor, Windsurf, Codex &amp; other MCP apps</b><small>Add this to the app's MCP settings:</small>
      <div class="codebox" id="agJson">${esc(JSON.stringify(m.stdio, null, 2))}</div><button class="btn sm" data-copy="agJson">Copy</button>
      <small style="margin-top:8px">Or connect over HTTP: <code>${esc(m.http.url)}</code> with header <code>Authorization: Bearer &lt;key&gt;</code></small></div>

    <div class="set"><b>ChatGPT &amp; your own scripts</b><small>Use Orbit with your OpenAI key, or call the HTTP API from any program or agent:</small>
      <div class="codebox">${esc(m.curl.replace(c.token, '<your-key>'))}</div><button class="btn sm" data-copy-raw="${esc(m.curl)}">Copy</button></div>

    <div class="set"><b>Secret key</b><small>Anyone with this key on your computer can drive the browser. Keep it private.</small>
      <div class="codebox" id="agTok">${'•'.repeat(24)}</div>
      <button class="btn sm" id="agShow">Show</button> <button class="btn sm" data-copy-raw="${esc(c.token)}">Copy</button> <button class="btn sm" id="agNew">Make a new key</button>
      <label style="margin-top:10px">Port <input class="inp" id="agPort" value="${c.port}" style="width:90px;margin:0"></label></div>

    <div class="set" style="border:0"><b>Recent AI activity</b><div id="agLog"></div></div>
    <div class="set" style="border:0"><b>What AI can do here</b><small id="agTools"></small>
      <small style="margin-top:6px">AI can control web pages, tabs and extensions. It can never change MiniNet Browser's own code, read your files, or open local file:// pages.</small></div>`;
  body.querySelectorAll('[data-revoke]').forEach(b => b.onclick = async () => { await window.app.agentConfig({ revoke: b.dataset.revoke }); showPanel('agents'); });
  body.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => { window.app.copy($('#' + b.dataset.copy).textContent); toast('Copied'); });
  body.querySelectorAll('[data-copy-raw]').forEach(b => b.onclick = () => { window.app.copy(b.dataset.copyRaw); toast('Copied'); });
  $('#agShow').onclick = () => { $('#agTok').textContent = c.token; };
  $('#agNew').onclick = async () => { if (confirm('Make a new key? Apps using the old key will need the new one (Claude Desktop updates automatically).')) { await window.app.agentConfig({ regenerate: true }); showPanel('agents'); } };
  $('#agPort').onchange = async e => { await window.app.agentConfig({ port: +e.target.value }); setTimeout(() => showPanel('agents'), 300); };
  $('#agLAdd').onclick = async () => { const name = $('#agLName').value.trim(); if (!name) return toast('Type the app name first'); await window.app.agentConfig({ addLink: { name, level: $('#agLLevel').value } }); showPanel('agents'); };
  body.querySelectorAll('[data-ldel]').forEach(b => b.onclick = async () => { if (!confirm('Remove this link? That AI app will lose access at once.')) return; await window.app.agentConfig({ removeLink: b.dataset.ldel }); showPanel('agents'); });
  body.querySelectorAll('[data-lvl]').forEach(sel => sel.onchange = async () => { await window.app.agentConfig({ linkLevel: { id: sel.dataset.lvl, level: sel.value } }); toast('Access changed'); });
  body.querySelectorAll('[data-lcopy]').forEach(b => b.onclick = async () => { const l = (c.links || []).find(x => x.id === b.dataset.lcopy); const t = await window.app.tunnel('status'); const base = t.provider === 'relay' && t.relayUrl ? t.relayUrl : t.status === 'on' && t.url; if (!base) return toast('Turn on the connector link first'); window.app.copy(`${base}/t/${l.token}/mcp`); toast(l.name + ' link copied — keep it private'); });
  // The public link carries its own key ("Internet connector"), never the master key: it can be removed on its own
  // in the list above, and the master key is refused from the internet anyway.
  let net = (c.links || []).find(l => l.name === 'Internet connector');
  if (!net) { const c2 = await window.app.agentConfig({ addLink: { name: 'Internet connector', level: 'full' } }); net = (c2.links || []).find(l => l.name === 'Internet connector'); }
  paintTunnel(await window.app.tunnel('status'), net ? net.token : '');
  window.app.agentTools().then(t => { const el = $('#agTools'); if (el) el.textContent = t.map(x => x.name).join(' · '); });
  renderAgentLog();
}
let tunState = { status: 'off' };
let tunEditing = false;
let relSetup = null;   // progress of the one-time always-on link setup
function paintTunnel(t, token) {
  tunState = t || tunState;
  const box = $('#tunBox'); if (!box) return;
  const tk = token || box.dataset.token || ''; box.dataset.token = tk;
  const t2 = tunState;
  const ngrok = t2.provider === 'ngrok', relay = t2.provider === 'relay';
  const tabs = `<div class="seg" style="display:flex;gap:6px;margin:8px 0;flex-wrap:wrap">
      <button class="btn sm ${relay ? 'sun' : ''}" data-prov="relay">♾️ Always-on link (Cloudflare · free · best)</button>
      <button class="btn sm ${ngrok ? 'sun' : ''}" data-prov="ngrok">🔒 ngrok link</button>
      <button class="btn sm ${t2.provider === 'cloudflare' ? 'sun' : ''}" data-prov="cloudflare">⚡ Quick link (changes each time)</button></div>`;
  const wire = () => {
    box.querySelectorAll('[data-prov]').forEach(b => b.onclick = async () => { tunEditing = b.dataset.prov === 'ngrok' && !t2.hasNgrokKey; paintTunnel(await window.app.tunnel('setup', { provider: b.dataset.prov })); });
    const rs = $('#relSetup'); if (rs) rs.onclick = async () => { relSetup = { step: 'tool', text: 'Starting…' }; paintTunnel(await window.app.tunnel('relay-setup')); };
    const ro = $('#relOpen'); if (ro) ro.onclick = () => newTab(relSetup.url);
    const rc = $('#relCopyUrl'); if (rc) rc.onclick = () => { window.app.copy(relSetup.url); toast('Approval link copied — open it on your phone if you like'); };
    const rw = $('#relWin'); if (rw) rw.onchange = async () => paintTunnel(await window.app.tunnel('login-item', { on: rw.checked }));
    const o = $('#tunOpenNg'); if (o) o.onclick = () => newTab('https://dashboard.ngrok.com/get-started/your-authtoken');
    const d = $('#tunOpenDom'); if (d) d.onclick = () => newTab('https://dashboard.ngrok.com/domains');
    const ps = $('#tunPaste'); if (ps) ps.onclick = async () => { const t = (await window.app.readClipboard() || '').trim(); if (!t) return toast('Nothing copied yet — copy the token on the ngrok page first'); $('#tunKey').value = t; toast('Pasted'); };
    const gb = $('#tunGrab'); if (gb) gb.onclick = async () => { const r = await window.app.ngrokTokenFromPage(); if (r.token) { $('#tunKey').value = r.token; toast('Got your token from the ngrok page — now press Save'); } else toast(r.error); };
    const ey = $('#tunEye'); if (ey) ey.onclick = () => { const k = $('#tunKey'); k.type = k.type === 'password' ? 'text' : 'password'; };
    const sv = $('#tunSave'); if (sv) sv.onclick = async () => {
      const key = $('#tunKey').value.trim(), dom = $('#tunDom').value.trim();
      if (!key && !t2.hasNgrokKey) return toast('Paste your ngrok authtoken first');
      const opts = { provider: 'ngrok', domain: dom }; if (key) opts.ngrokKey = key;
      tunEditing = false;
      await window.app.tunnel('setup', opts);
      paintTunnel(await window.app.tunnel('start'));
    };
    const ed = $('#tunEdit'); if (ed) ed.onclick = () => { tunEditing = true; paintTunnel(); };
    const st = $('#tunStart'); if (st) st.onclick = async () => paintTunnel(await window.app.tunnel('start'));
    const sp = $('#tunStop'); if (sp) sp.onclick = async () => paintTunnel(await window.app.tunnel('stop'));
  };
  if (relay) {
    const busy = relSetup && !['done', 'error'].includes(relSetup.step);
    const steps = relSetup ? `<div class="codebox" style="white-space:normal;word-break:normal;font-family:inherit;font-size:12.5px">${relSetup.step === 'error' ? `<span class="bad">${esc(relSetup.error || 'Setup stopped')}</span>` : esc(relSetup.text || '')}
        ${relSetup.step === 'approve' ? `<div style="font-size:22px;letter-spacing:3px;margin:6px 0"><b>${esc(relSetup.code)}</b></div>
          <button class="btn sun sm" id="relOpen">Open Cloudflare approval</button> <button class="btn sm" id="relCopyUrl">Copy link for my phone</button>` : ''}</div>` : '';
    if (!t2.hasRelay || busy) {
      box.innerHTML = tabs + `<small>Your link lives on <b>your own free Cloudflare account</b>, so it never goes down. When this laptop is asleep or MiniNet is closed, your AI stays connected and simply hears "MiniNet is offline right now" — and the moment the laptop is back, everything works again. Paste the link into Claude <b>once</b>; no more removing and re-adding.</small>
        <ol style="margin:8px 0 8px 18px;padding:0;font-size:12.5px;line-height:1.6"><li>Press Set up (needs Node.js, which you have).</li><li>Approve MiniNet in Cloudflare — sign in and press Allow (works from your phone too).</li><li>Copy the link into Claude once.</li></ol>
        ${steps}${busy ? '' : '<button class="btn sun wide" id="relSetup">Set up the always-on link (about 3 minutes)</button>'}`;
      return wire();
    }
    const base = (t2.relayUrl || '').replace(/\/+$/, ''), mcp = `${base}/t/${tk}/mcp`, api = `${base}/t/${tk}/openapi.json`;
    const light = t2.status === 'on' ? '🟢 Laptop connected' : t2.status === 'starting' ? '🟡 Connecting…' : '⚪ Turned off';
    box.innerHTML = tabs + `<div style="margin:4px 0"><b>${light}</b>${t2.error && t2.status !== 'on' ? ` <small class="muted">${esc(t2.error)}</small>` : ''}</div>
      <div class="codebox">${esc(base)}/t/••••••/mcp</div>
      <button class="btn sun sm" id="tunCopy">Copy connector link</button> <button class="btn sm" id="tunCopyApi">Copy ChatGPT Actions link</button> ${t2.status === 'off' ? '<button class="btn sm" id="tunStart">Turn on</button>' : '<button class="btn sm" id="tunStop">Turn off</button>'} <button class="btn sm" id="relSetup">Set up again</button>
      ${steps}
      <label style="display:flex;gap:6px;align-items:center;justify-content:flex-start;text-align:left;margin:8px 0;font-size:12.5px"><input type="checkbox" id="relWin" ${t2.startsWithWindows ? 'checked' : ''}> Start MiniNet when Windows starts</label>
      <small><b>Claude.ai:</b> Customize → Connectors → + Add custom connector → name "MiniNet Browser", paste the connector link, choose <b>No sign in</b>. Do it once — this link never changes and never needs reconnecting.<br>
      ${t2.awake ? '☕ Keeping the laptop awake while the link is on and it is plugged in. (Closing the lid still follows your Windows lid setting.)<br>' : ''}Keep the link private: it is the key to your browser.</small>`;
    $('#tunCopy').onclick = () => { window.app.copy(mcp); toast('Connector link copied — keep it private'); };
    $('#tunCopyApi').onclick = () => { window.app.copy(api); toast('ChatGPT Actions link copied'); };
    return wire();
  }
  if (ngrok && (tunEditing || !t2.hasNgrokKey) && t2.status !== 'on') {
    box.innerHTML = tabs + `<small>One-time setup, about 1 minute. The link then <b>never changes</b> — paste it into your AI once and it keeps working every time this browser is open.</small>
      <ol style="margin:8px 0 8px 18px;padding:0;font-size:12.5px;line-height:1.6">
        <li>Make a free ngrok account and copy your <b>authtoken</b> — <a href="#" id="tunOpenNg">open ngrok</a></li>
        <li>Paste it here (or let MiniNet take it from the ngrok page):<input class="inp" id="tunKey" type="password" placeholder="${t2.hasNgrokKey ? 'saved ✓ — paste again to change' : 'ngrok authtoken'}">
          <div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn sm" id="tunPaste">📋 Paste</button><button class="btn sm" id="tunGrab">✨ Use the token from my ngrok page</button><button class="btn sm" id="tunEye">👁 Show</button></div></li>
        <li>Your free permanent address (optional — leave blank to use the one ngrok gives your account): <a href="#" id="tunOpenDom">see my domain</a><input class="inp" id="tunDom" value="${esc(t2.domain || '')}" placeholder="something.ngrok-free.app"></li>
      </ol>
      ${t2.error ? `<small class="bad">${esc(t2.error)}</small>` : ''}
      <button class="btn sun wide" id="tunSave">Save and turn on the permanent link</button>`;
    return wire();
  }
  if (t2.status === 'on' && t2.url) {
    const mcp = `${t2.url}/t/${tk}/mcp`, api = `${t2.url}/t/${tk}/openapi.json`;
    box.innerHTML = tabs + `<div class="codebox">${esc(t2.url)}/t/••••••/mcp</div>
      <button class="btn sun sm" id="tunCopy">Copy connector link</button> <button class="btn sm" id="tunCopyApi">Copy ChatGPT Actions link</button> <button class="btn sm" id="tunStop">Turn off</button>${ngrok ? ' <button class="btn sm" id="tunEdit">Settings</button>' : ''}
      <small style="margin-top:8px"><b>Claude.ai:</b> Customize → Connectors → + Add custom connector → name "MiniNet Browser", paste the connector link, choose <b>No sign in</b>.<br>
      <b>ChatGPT:</b> Settings → Connectors (developer mode) → paste the connector link. For a custom GPT: Configure → Actions → Import from URL → paste the Actions link.<br>
      ${ngrok ? '✅ This link is <b>permanent</b> — it stays the same every time the browser opens.' : '⚠️ This quick link changes each time — switch to the permanent link to paste it only once.'} Keep it private: it is the key to your browser.</small>`;
    $('#tunCopy').onclick = () => { window.app.copy(mcp); toast('Connector link copied — keep it private'); };
    $('#tunCopyApi').onclick = () => { window.app.copy(api); toast('ChatGPT Actions link copied'); };
    return wire();
  }
  if (t2.status === 'downloading') box.innerHTML = `<small>Downloading the secure link tool (one time)… ${t2.progress || 0}%</small><div class="bar"><b style="width:${t2.progress || 0}%"></b></div>`;
  else if (t2.status === 'starting') box.innerHTML = '<small>Opening a secure link…</small>' + (t2.error ? `<small class="bad">${esc(t2.error)}</small>` : '');
  else {
    box.innerHTML = tabs + `${t2.error ? `<small class="bad">${esc(t2.error)}</small>` : ''}<button class="btn sun wide" id="tunStart">${ngrok ? 'Turn on permanent link' : 'Create quick link'}</button>${ngrok ? ' <button class="btn sm" id="tunEdit" style="margin-top:6px">ngrok settings</button>' : ''}`;
    wire();
  }
}
window.app.on('relay-setup', ev => {
  relSetup = ev; paintTunnel();
  if (ev.step === 'approve' && ev.url) newTab(ev.url);
  if (ev.step === 'done') { toast('Always-on link ready — copy it into Claude once'); setTimeout(() => { relSetup = null; paintTunnel(); }, 4000); }
});
window.app.on('tunnel', t => { tunState = t; paintTunnel(t); if (t.status === 'on' && t.provider !== 'relay' && panelOpen !== 'agents') toast('Connector link is ready — open AI control to copy it'); });

async function renderAgentLog() {
  const el = $('#agLog'); if (!el) return;
  const log = await window.app.agentLog();
  el.innerHTML = log.length ? log.slice(0, 30).map(l => `<div class="pi"><div class="tx"><div>${esc(l.client)} · ${esc(l.summary)}</div><small>${new Date(l.t).toLocaleTimeString()} ${l.ok === false ? '<span class="bad">✗ ' + esc(l.error || '') + '</span>' : l.ok ? '<span class="ok">✓</span>' : '…'}</small></div></div>`).join('')
    : '<small>Nothing yet. When an AI uses the browser, every step shows up here.</small>';
}

/* ================= Extensions ================= */
PANELS.extensions = { title: 'Extensions', render: renderExtensions };
async function renderExtensions(body) {
  body.className = '';
  const list = await window.app.ext('list');
  body.innerHTML = `
    <button class="btn sun wide" id="exAi">✨ Ask Orbit to build an extension</button>
    <div class="orow" style="margin:4px 0 10px"><button class="btn sm" id="exNew">+ New</button><button class="btn sm" id="exImp">Import folder</button><button class="btn sm" id="exDir">Open folder</button></div>
    ${list.length ? list.map(e => `<div class="ext"><div class="row"><b style="flex:1">${esc(e.name)}</b><input type="checkbox" class="tog" data-tog="${esc(e.id)}" ${e.enabled ? 'checked' : ''}></div>
      <small>${esc(e.description || 'No description')}</small><small>v${esc(e.version)} · ${esc(e.author || 'you')} · runs on ${esc(e.matches.join(', '))}</small>
      <div class="acts"><button class="btn sm" data-edit="${esc(e.id)}">Edit</button><button class="btn sm" data-ai="${esc(e.id)}">Improve with Orbit</button><button class="btn sm" data-del="${esc(e.id)}">Delete</button></div></div>`).join('')
      : '<p style="color:var(--dim)">No extensions yet.</p>'}
    <small style="color:var(--dim);display:block;margin-top:10px">Extensions change how websites look and work. They live in your own folder, separate from the browser's core.</small>`;
  $('#exAi').onclick = () => { showPanel('orbit'); setTimeout(() => { $('#oText').value = 'Build me an extension that '; $('#oText').focus(); }, 60); };
  $('#exNew').onclick = () => editExtension(body, null);
  $('#exImp').onclick = async () => { try { const r = await window.app.ext('import'); if (r) { toast('Imported ' + r.name); renderExtensions(body); } } catch (e) { toast(e.message); } };
  $('#exDir').onclick = () => window.app.ext('folder');
  body.querySelectorAll('[data-tog]').forEach(t => t.onchange = async () => { await window.app.ext('toggle', { id: t.dataset.tog, enabled: t.checked }); toast(t.checked ? 'On — reload pages to apply' : 'Off'); });
  body.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => editExtension(body, b.dataset.edit));
  body.querySelectorAll('[data-ai]').forEach(b => b.onclick = () => { showPanel('orbit'); setTimeout(() => { $('#oText').value = `Improve my extension "${b.dataset.ai}" (read it with get_extension first): `; $('#oText').focus(); }, 60); });
  body.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => { if (confirm('Delete this extension?')) { await window.app.ext('remove', { id: b.dataset.del }); renderExtensions(body); } });
}
async function editExtension(body, id) {
  const e = id ? await window.app.ext('get', { id }) : { name: '', description: '', matches: ['<all_urls>'], js: '// Runs on every matching page after it loads\n', css: '' };
  body.innerHTML = `
    <label>Name<input class="inp" id="eName" value="${esc(e.name)}"></label>
    <label>Description<input class="inp" id="eDesc" value="${esc(e.description || '')}"></label>
    <label>Runs on (one pattern per line, e.g. *://*.youtube.com/* or mini://*)<textarea class="inp" id="eMatch" style="min-height:60px">${esc((e.matches || []).join('\n'))}</textarea></label>
    <label>JavaScript (content.js)<textarea class="inp" id="eJs" style="min-height:200px">${esc(e.js || '')}</textarea></label>
    <label>CSS (content.css)<textarea class="inp" id="eCss">${esc(e.css || '')}</textarea></label>
    <button class="btn sun wide" id="eSave">Save extension</button><button class="btn wide" id="eBack">Cancel</button>`;
  $('#eSave').onclick = async () => {
    const name = $('#eName').value.trim(); if (!name) return toast('Give it a name');
    await window.app.ext('save', { data: { id: e.id, name, description: $('#eDesc').value.trim(), matches: $('#eMatch').value.split('\n').map(s => s.trim()).filter(Boolean), js: $('#eJs').value, css: $('#eCss').value, author: e.author || 'you' } });
    toast('Saved — reload a page to see it'); renderExtensions(body);
  };
  $('#eBack').onclick = () => renderExtensions(body);
}

/* ================= Missions ================= */
PANELS.missions = { title: 'Missions', wide: true, render: renderMissions };
const STATUS_LABEL = { running: 'Running', verified: '✓ Verified', unverified: 'Unverified', failed: 'Failed', stopped: 'Stopped', interrupted: 'Interrupted' };
async function renderMissions(body) {
  body.className = '';
  const list = await window.app.missions('list');
  body.innerHTML = `<small style="color:var(--dim);display:block;margin-bottom:8px">When an AI runs a mission, every action is recorded with evidence, and the browser itself checks whether the goal was really achieved.</small>
    ${list.length ? list.map(m => `<div class="mcard" data-id="${esc(m.id)}"><span class="mstat ${esc(m.status)}">${STATUS_LABEL[m.status] || esc(m.status)}</span>
      <b>${esc(m.goal)}</b><small>${esc(m.client)} · ${new Date(m.started).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} · ${m.actions} actions · ${m.criteria.filter(c => c.status === 'passed').length}/${m.criteria.length} checks passed</small></div>`).join('')
      : '<p style="color:var(--dim)">No missions yet. Ask any connected AI to “start a mission” — or try Orbit: “Start a mission to …”.</p>'}
    <button class="btn wide" id="msFolder" style="margin-top:8px">Open missions folder</button>`;
  body.querySelectorAll('.mcard').forEach(el => el.onclick = () => renderMission(body, el.dataset.id));
  $('#msFolder').onclick = () => window.app.missions('folder');
}
async function renderMission(body, id) {
  const m = await window.app.missions('get', id); if (!m) return renderMissions(body);
  const img = f => f ? `<img src="${esc(m.dir + '/' + f)}" alt="" data-full="${esc(m.dir + '/' + f)}">` : '';
  const ago = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  body.innerHTML = `<span class="lnkback btn sm" id="msBack">← All missions</span>
    <div style="margin:10px 0"><span class="mstat ${esc(m.status)}">${STATUS_LABEL[m.status] || esc(m.status)}</span></div>
    <b style="font-size:15px">${esc(m.goal)}</b>
    <small style="display:block;color:var(--dim);margin:4px 0 10px">${esc(m.client)} · budget ${m.limits.max_steps} actions${m.limits.allowed_sites.length ? ' · sites: ' + esc(m.limits.allowed_sites.join(', ')) : ''}</small>
    ${m.summary ? `<div class="codebox" style="font-family:inherit">${esc(m.summary)}</div>` : ''}
    <div class="day">Success criteria (checked by the browser)</div>
    ${m.criteria.map(c => `<div class="crit"><span class="ico">${c.status === 'passed' ? '<span class="ok">✓</span>' : c.status === 'failed' ? '<span class="bad">✗</span>' : '○'}</span><div><div>${esc(c.text)}</div>
      ${c.evidence ? `<small>${c.evidence.snippet ? '“…' + esc(c.evidence.snippet.slice(0, 160)) + '…”' : esc(c.evidence.reason)} — ${esc(c.evidence.check)} on ${esc(c.evidence.url)}</small>${img(c.evidence.shot)}` : '<small>Not checked yet</small>'}</div></div>`).join('')}
    <div class="day">Timeline (${m.steps.length} steps)</div>
    <div class="tl">${m.steps.map(s => `<div class="st ${s.ok === false ? 'bad' : s.tool === 'mission_note' ? 'note' : ''}"><div><b style="font-weight:600">${esc(s.summary)}</b> <span style="color:var(--dim);font-size:11px">${ago(s.t)}</span></div>
      ${s.after ? `<small>${esc(s.after.title || '')} — ${esc(s.after.url || '')}</small>` : ''}${s.error ? `<small class="bad">${esc(s.error)}</small>` : ''}${s.warning ? `<small style="color:var(--sun2)">⚠ ${esc(s.warning)}</small>` : ''}${img(s.shot)}</div>`).join('')}</div>
    <div class="orow" style="margin-top:12px"><button class="btn sm" id="msCopy">Copy report</button><button class="btn sm" id="msDel">Delete</button></div>`;
  $('#msBack').onclick = () => renderMissions(body);
  body.querySelectorAll('img[data-full]').forEach(i => i.onclick = () => newTab(i.dataset.full));
  $('#msCopy').onclick = () => { const r = { goal: m.goal, status: m.status, summary: m.summary, criteria: m.criteria.map(c => ({ text: c.text, status: c.status, evidence: c.evidence && (c.evidence.snippet || c.evidence.reason), url: c.evidence && c.evidence.url })), steps: m.steps.map(s => `${s.n}. ${s.summary}${s.ok === false ? ' (failed)' : ''}`) }; window.app.copy(JSON.stringify(r, null, 2)); toast('Mission report copied'); };
  $('#msDel').onclick = async () => { if (confirm('Delete this mission record?')) { await window.app.missions('delete', id); renderMissions(body); } };
}
window.app.on('agent-event', ev => { if (ev.type === 'mission' && panelOpen === 'missions') { const open = $('#msBack'); if (!open) showPanel('missions'); } });

/* ================= Page pop-ups (alert / confirm / prompt) answered by the owner ================= */
window.app.on('page-dialog', d => {
  let host = ''; try { host = new URL(d.url).hostname || 'This page'; } catch { host = 'This page'; }
  if (/MiniNet\.html/.test(d.url)) host = 'MiniNet Chat';
  card('dlg' + d.id, `
    <div class="hd"><img src="icon.png"><b>${esc(host)} says</b></div>
    <div class="plan" style="white-space:pre-wrap">${esc(d.message || '')}</div>
    ${d.type === 'prompt' ? `<input value="${esc(d.def || '')}">` : ''}
    <div class="acts"><button class="btn sun" data-a="ok">OK</button>${d.type !== 'alert' ? '<button class="btn" data-a="cancel">Cancel</button>' : ''}</div>`,
    (el, done) => {
      const inp = el.querySelector('input');
      const ok = () => done(d.type === 'confirm' ? true : d.type === 'prompt' ? inp.value : null);
      el.querySelector('[data-a=ok]').onclick = ok;
      const c = el.querySelector('[data-a=cancel]'); if (c) c.onclick = () => done(d.type === 'confirm' ? false : null);
      if (inp) { inp.onkeydown = e => { if (e.key === 'Enter') ok(); }; setTimeout(() => { inp.focus(); inp.select(); }, 30); }
    }).then(v => window.app.pageDialogAnswer(d.id, v));
});
// one-time notices after an update (what changed and what to do)
window.app.on('notice', n => {
  card('notice-' + n.id, `
    <div class="hd"><img src="icon.png"><b>${esc(n.title)}</b></div>
    <div class="plan">${esc(n.text)}</div>
    <div class="acts">${n.action ? `<button class="btn sun" data-a="go">${esc(n.action.label)}</button>` : ''}<button class="btn" data-a="ok">Got it</button></div>`,
    (el, done) => {
      const go = el.querySelector('[data-a=go]'); if (go) go.onclick = () => { done(true); if (n.action.panel) showPanel(n.action.panel); };
      el.querySelector('[data-a=ok]').onclick = () => done(false);
    });
});
window.app.on('page-dialog-cancel', ({ id }) => { const el = openCards.get('dlg' + id); if (el) { el.remove(); openCards.delete('dlg' + id); } });


/* ================= Accounts: sign in once, stay signed in ================= */
PANELS.accounts = { title: 'Accounts', render: renderAccounts };
PANELS.business = { title: 'Business', render: renderBusiness, wide: true };
async function renderBusiness(body) {
  const d = await window.app.business('data'), s = d.settings, m = d.money;
  const money = n => (+n || 0).toLocaleString() + ' ' + esc(s.currency);
  const when = t => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const clientName = id => (d.clients.find(c => c.id === id) || {}).name || '?';
  body.innerHTML = `
    <div class="set"><b>This month</b><small>Income <b>${money(m.income)}</b> · Spent <b>${money(m.spent)}</b> · Budget left <b>${money(m.left)}</b> · Watcher: ${d.watcher === 'ok' ? '<span class="ok">● on</span>' : '<span class="bad">' + esc(d.watcher) + '</span>'}</small></div>
    <div class="set"><b>Deals</b>${d.deals.length ? d.deals.slice(0, 30).map(x => `<div class="pi"><div class="tx"><div>${esc(x.title || 'Deal')} · ${esc(clientName(x.clientId))} · ${x.amount ? money(x.amount) : ''}</div><small>${esc(x.status)}${x.payment && x.payment.needsOwnerCheck ? ' · <span class="bad">big payment — check your bank app, then confirm</span>' : ''} · ${when(x.updated || x.created)}</small></div>${x.payment && x.payment.needsOwnerCheck ? `<button class="btn sun sm" data-conf="${x.id}">Confirm paid</button>` : ''}</div>`).join('') : '<small>No deals yet. AIs create them while talking to clients.</small>'}</div>
    <div class="set"><b>Your business (AIs read this)</b>
      <label>Business name<input class="inp" id="bzName" value="${esc(s.businessName)}"></label>
      <label>What you sell and the prices<textarea class="inp" id="bzOffer" rows="4" placeholder="e.g. Logo design — 25,000; Short video edit — 15,000…">${esc(s.offer)}</textarea></label>
      <label>Rules for talking to clients<textarea class="inp" id="bzRules" rows="3">${esc(s.rules)}</textarea></label>
      <label>Lowest price an AI may agree to (% of list price)<input class="inp" id="bzMin" type="number" value="${s.minPricePercent}"></label>
      <label>Currency<input class="inp" id="bzCur" value="${esc(s.currency)}"></label></div>
    <div class="set"><b>Payment details to give clients</b><small>Only shared with a client after a deal is agreed. You type these — AIs can't change them.</small>
      <label>Bank<input class="inp" id="bzBank" value="${esc(s.payment.bank)}" placeholder="e.g. OPay / Moniepoint"></label>
      <label>Account name<input class="inp" id="bzAName" value="${esc(s.payment.accountName)}"></label>
      <label>Account number<input class="inp" id="bzANum" value="${esc(s.payment.accountNumber)}"></label>
      <label>Note for clients<input class="inp" id="bzANote" value="${esc(s.payment.note)}" placeholder="e.g. Send your name as the transfer narration"></label></div>
    <div class="set"><b>Payment checking (Gmail bank alerts)</b><small>A payment only counts when a credit alert email from one of these senders shows the exact amount. Turn on email alerts in your bank app for the account above.</small>
      <label>Trusted alert senders (one per line; @domain allows the whole domain)<textarea class="inp" id="bzSend" rows="3">${esc(s.alertSenders.join('\n'))}</textarea></label>
      <label>Which Gmail gets your bank alerts (all, an email, or account number)<input class="inp" id="bzGm" value="${esc(String(s.gmailAccount))}"></label>
      <label>Also ask me to confirm payments of this amount or more<input class="inp" id="bzBig" type="number" value="${s.ownerConfirmAbove}"></label>
      <button class="btn sm" id="bzTest">Test: read my latest alerts</button><div id="bzTestOut"></div></div>
    <div class="set"><b>Budget for spending (ads, tools)</b><small>AIs only record spending inside these limits; anything above needs your OK. 0 = always ask.</small>
      <label>Monthly budget<input class="inp" id="bzBud" type="number" value="${s.budget.monthly}"></label>
      <label>Most for one expense<input class="inp" id="bzPer" type="number" value="${s.budget.perExpense}"></label></div>
    <div class="set"><b>Watcher &amp; autopilot</b>
      <label>Watch Gmail <input type="checkbox" class="tog" id="bzWG" ${s.watch.gmail ? 'checked' : ''}></label>
      <label>Watch WhatsApp (keep a WhatsApp tab open) <input type="checkbox" class="tog" id="bzWW" ${s.watch.whatsapp ? 'checked' : ''}></label>
      <label>Check every (seconds)<input class="inp" id="bzEvery" type="number" value="${s.watch.everySeconds}"></label>
      <label><b>Autopilot</b> — wake an AI by itself when a client writes or a payment arrives <input type="checkbox" class="tog" id="bzAP" ${s.autopilot.on ? 'checked' : ''}></label>
      <small>Uses the brain chosen in Orbit settings. It follows your playbook, asks you (ask_user) when unsure, and never pays anything.</small>
      <label>Playbook<textarea class="inp" id="bzPlay" rows="4">${esc(s.autopilot.playbook)}</textarea></label>
      <label>Most autopilot runs per hour<input class="inp" id="bzMax" type="number" value="${s.autopilot.maxRunsPerHour}"></label></div>
    <button class="btn sun wide" id="bzSave">Save</button>
    <div class="set"><b>Clients (${d.clients.length})</b>${d.clients.slice(0, 30).map(c => `<div class="pi"><div class="tx"><div>${esc(c.name || c.contact)}</div><small>${esc([c.platform, c.contact, c.preferences].filter(Boolean).join(' · ')).slice(0, 140)}</small></div></div>`).join('') || '<small>None yet.</small>'}</div>
    <div class="set"><b>Money record</b>${d.ledger.slice(0, 20).map(e => `<div class="pi"><div class="tx"><div>${e.type === 'income' ? '⬇' : '⬆'} ${money(e.amount)} · ${esc(e.purpose || e.from || '')}</div><small>${when(e.t)} · ${esc(e.by || '')}${e.alert ? ' · alert from ' + esc(e.alert.sender) : ''}</small></div></div>`).join('') || '<small>Nothing yet.</small>'}</div>
    <div class="set"><b>Recent events</b>${d.events.slice(0, 15).map(e => `<div class="pi"><div class="tx"><div>${({ whatsapp: '💬', email: '✉️', payment_alert: '💰' })[e.type] || '•'} ${esc(e.chat || e.subject || '')}</div><small>${when(e.t)} · ${esc((e.preview || '').slice(0, 90))}</small></div></div>`).join('') || '<small>Nothing yet.</small>'}</div>
    <div class="set" style="border:0"><b>Audit log</b>${d.audit.slice(0, 30).map(a => `<div class="pi"><div class="tx"><div>${esc(a.who)} · ${esc(a.text)}</div><small>${when(a.t)} · ${esc(a.kind)}</small></div></div>`).join('')}</div>`;
  const v = id => $('#' + id).value;
  $('#bzSave').onclick = async () => {
    await window.app.business('save', { businessName: v('bzName'), offer: v('bzOffer'), rules: v('bzRules'), minPricePercent: Math.max(1, Math.min(100, +v('bzMin') || 80)), currency: v('bzCur') || 'NGN',
      payment: { bank: v('bzBank'), accountName: v('bzAName'), accountNumber: v('bzANum'), note: v('bzANote') },
      alertSenders: v('bzSend'), gmailAccount: (v('bzGm') || 'all').trim(), ownerConfirmAbove: +v('bzBig') || 0,
      budget: { monthly: +v('bzBud') || 0, perExpense: +v('bzPer') || 0 },
      watch: { gmail: $('#bzWG').checked, whatsapp: $('#bzWW').checked, everySeconds: Math.max(20, +v('bzEvery') || 60) },
      autopilot: { on: $('#bzAP').checked, playbook: v('bzPlay'), maxRunsPerHour: Math.max(1, +v('bzMax') || 12) } });
    toast('Business settings saved'); renderBusiness(body);
  };
  $('#bzTest').onclick = async () => { $('#bzTestOut').innerHTML = '<small>Reading Gmail…</small>'; const r = await window.app.business('test-alerts'); $('#bzTestOut').innerHTML = r.ok ? `<small>${r.found} alert email(s) from trusted senders.</small>` + r.sample.map(x => `<small>• ${esc(x.from)} ${x.trusted ? '✓' : '✗'} — ${esc(x.subject)} — amount: <b>${x.parsed.amount ?? '?'}</b>, ${x.parsed.isCredit ? 'credit' : 'not a credit'}, ${esc(x.parsed.date || x.date)}</small>`).join('') : `<small class="bad">${esc(r.error)}</small>`; };
  body.querySelectorAll('[data-conf]').forEach(b => b.onclick = async () => { if (!confirm('Did you check your bank app and see this money arrive?')) return; await window.app.business('confirm', { dealId: b.dataset.conf }); toast('Payment confirmed'); renderBusiness(body); });
}
async function renderAccounts(body) {
  body.className = '';
  body.innerHTML = '<small style="padding:14px;display:block">Checking your sign-ins…</small>';
  const a = await window.app.accounts();
  body.innerHTML = `
    <div class="set"><b>Sign in once — stay signed in</b><small>Sign in to a site one time in MiniNet Browser and you stay signed in, even after closing it. Sites with <b>Continue with Google</b> then take one click — for you and for your AIs (they choose your Google account, and never type passwords).</small></div>
    <div class="set"><b>Google accounts</b>
      <small>Sign in to as many Gmail accounts as you like — they all stay signed in, and AIs can use any of them (codes, payment alerts, YouTube, Drive…). You type the password; AIs never do.</small>
      ${a.google.length ? a.google.map(g => `<div class="pi"><img src="https://www.google.com/s2/favicons?sz=64&domain=google.com"><div class="tx"><div>${esc(g.email)}</div><small>${esc(g.name || '')} · account ${g.index}</small></div><button class="btn sm" data-open="https://mail.google.com/mail/u/${g.index}/">Gmail</button></div>`).join('') : '<small>No Google account yet.</small>'}
      <button class="btn sun wide" id="acAddG" style="margin-top:8px">${a.google.length ? '+ Add another Google account' : 'Sign in with Google'}</button></div>
    <div class="set"><b>📬 Other Gmails (read by your AIs)</b>
      <small>Google blocks password sign-in inside MiniNet, so connect other Gmails with a Google <b>app password</b>: in Chrome open <a href="#" id="acAppPw">myaccount.google.com/apppasswords</a> while signed in to that Gmail, create one named "MiniNet", and paste the 16 letters here. AIs can then read that inbox for sign-in codes, bank alerts and client emails (read-only). Remove it any time.</small>
      <div id="acMail"><small>Loading…</small></div>
      <input class="inp" id="acMEmail" placeholder="the Gmail address, e.g. you@gmail.com" autocomplete="off">
      <input class="inp" id="acMPass" type="password" placeholder="16-letter app password" autocomplete="new-password">
      <button class="btn sun wide" id="acMAdd">Connect this Gmail</button><small id="acMMsg"></small></div>
    <div class="set"><b>Sites</b>
      ${a.sites.filter(s => s.id !== 'google').map(s => `<div class="pi"><img src="https://www.google.com/s2/favicons?sz=64&domain=${esc(new URL(s.url).hostname)}"><div class="tx"><div>${esc(s.name)}</div><small>${s.signedIn ? '<span class="ok">● signed in</span>' : 'not signed in'}</small></div>
        ${s.signedIn ? `<button class="btn sm" data-open="${esc(s.url)}">Open</button>${s.id !== 'whatsapp' ? ` <button class="btn sm" data-out="${esc(s.id)}" title="Sign out of ${esc(s.name)} in this browser">Sign out</button>` : ''}` : `<button class="btn sun sm" data-open="${esc(s.login)}">Sign in</button>`}</div>`).join('')}
      <button class="btn wide" id="acRe" style="margin-top:8px">Refresh</button></div>`;
  $('#acAddG').onclick = () => newTab(a.google.length ? 'https://accounts.google.com/AddSession?continue=https%3A%2F%2Fmail.google.com%2Fmail%2F' : 'https://accounts.google.com/ServiceLogin');
  $('#acRe').onclick = () => renderAccounts(body);
  const paintMail = async () => { const list = await window.app.mail('list'); $('#acMail').innerHTML = list.length ? list.map(m => `<div class="pi"><img src="https://www.google.com/s2/favicons?sz=64&domain=mail.google.com"><div class="tx"><div>${esc(m.email)}</div><small><span class="ok">● connected</span> · since ${new Date(m.added).toLocaleDateString()}</small></div><button class="btn sm" data-mdel="${esc(m.email)}">Remove</button></div>`).join('') : '<small>None connected yet.</small>';
    body.querySelectorAll('[data-mdel]').forEach(b => b.onclick = async () => { if (!confirm('Stop AIs reading ' + b.dataset.mdel + '?')) return; await window.app.mail('remove', { email: b.dataset.mdel }); toast('Removed'); paintMail(); }); };
  paintMail();
  $('#acAppPw').onclick = e => { e.preventDefault(); newTab('https://myaccount.google.com/apppasswords'); };
  $('#acMAdd').onclick = async () => { const email = $('#acMEmail').value.trim(), pass = $('#acMPass').value; if (!email || !pass) return toast('Type the Gmail and its app password'); $('#acMMsg').textContent = 'Checking with Google…'; const r = await window.app.mail('add', { email, pass }); $('#acMPass').value = '';
    if (r.ok) { $('#acMMsg').innerHTML = `<span class="ok">✓ Connected ${esc(r.email)} — ${r.inbox ?? '?'} emails, ${r.unread ?? '?'} unread.</span>`; $('#acMEmail').value = ''; paintMail(); } else $('#acMMsg').innerHTML = `<span class="bad">${esc(r.error)}</span>`; };
  body.querySelectorAll('[data-open]').forEach(b => b.onclick = () => newTab(b.dataset.open));
  body.querySelectorAll('[data-out]').forEach(b => b.onclick = async () => { if (!confirm('Sign out of this site in MiniNet Browser?')) return; await window.app.accountSignout(b.dataset.out); toast('Signed out'); renderAccounts(body); });
}

/* ================= Codex chat ================= */
PANELS.codex = { title: 'Codex', render: renderCodex, wide: true };
let codexLog = load('codexChat', []);   // [{who:'me'|'codex'|'act'|'err', text}]
let codexBusy = false;
function codexSave() { codexLog = codexLog.slice(-300); store('codexChat', codexLog); }
function codexPaint() {
  const box = $('#cxLog'); if (!box) return;
  box.innerHTML = codexLog.length ? codexLog.map(m => m.who === 'me' ? `<div class="cx me">${esc(m.text)}</div>`
    : m.who === 'act' ? `<div class="cx act">${esc(m.text)}</div>`
    : m.who === 'err' ? `<div class="cx err">${esc(m.text)}</div>`
    : m.who === 'think' ? `<div class="cx think">${esc(m.text)}</div>`
    : `<div class="cx ai">${esc(m.text).replace(/\n/g, '<br>')}</div>`).join('') + (codexBusy ? '<div class="cx think">Codex is working…</div>' : '')
    : `<div class="cx think">Ask Codex to do something in this browser — for example "check my Gmail for new client emails", "find the 3 newest afrobeats videos on YouTube", or "make a short video in Google Flow and edit it in CapCut". It uses your ChatGPT plan.</div>`;
  box.scrollTop = box.scrollHeight;
  const b = $('#cxSend'); if (b) b.textContent = codexBusy ? 'Stop' : 'Send';
}
function actLine(it, phase) {
  if (it.type === 'mcp_tool_call') return `🧭 ${it.server || ''} · ${it.tool || ''}${phase === 'done' ? (it.status === 'failed' || it.error ? ' ✗' : ' ✓') : ' …'}`;
  if (it.type === 'command_execution') return `⌨ ${String(it.command || '').slice(0, 160)}${phase === 'done' ? (it.exit_code ? ' ✗ (exit ' + it.exit_code + ')' : ' ✓') : ' …'}`;
  if (it.type === 'file_change') return `📝 changed ${(it.changes || []).map(c => c.path).join(', ').slice(0, 160)}`;
  if (it.type === 'web_search') return `🔎 ${it.query || 'web search'}`;
  if (it.type === 'todo_list') return '☑ ' + (it.items || []).map(x => (x.completed ? '✓ ' : '· ') + x.text).join('  ');
  return null;
}
window.app.on('codex-event', ev => {
  if (ev.type === 'start') codexBusy = true;
  else if (ev.type === 'item.completed' && ev.item) {
    const it = ev.item;
    if (it.type === 'agent_message' && it.text) codexLog.push({ who: 'codex', text: it.text });
    else if (it.type === 'reasoning' && it.text) codexLog.push({ who: 'think', text: it.text.slice(0, 400) });
    else if (it.type === 'error') codexLog.push({ who: 'err', text: it.message || 'error' });
    else { const l = actLine(it, 'done'); if (l) { let i = -1; for (let k = codexLog.length - 1; k >= 0; k--) { if (codexLog[k].who === 'me') break; if (codexLog[k].id === it.id) { i = k; break; } } /* ids restart each turn: only look in the current turn */ if (i >= 0) codexLog[i] = { who: 'act', id: it.id, text: l }; else codexLog.push({ who: 'act', id: it.id, text: l }); } }
  } else if (ev.type === 'item.started' && ev.item) { const l = actLine(ev.item, 'start'); if (l) codexLog.push({ who: 'act', id: ev.item.id, text: l }); }
  else if (ev.type === 'turn.failed' || ev.type === 'error') codexLog.push({ who: 'err', text: (ev.error && ev.error.message) || ev.message || 'Codex error' });
  else if (ev.type === 'end') { codexBusy = false; if (ev.error) codexLog.push({ who: 'err', text: ev.error }); if (!panelOpen || panelOpen !== 'codex') toast('Codex finished'); }
  codexSave(); if (panelOpen === 'codex') codexPaint();
});
async function renderCodex(body) {
  const st = await window.app.codex('status'); codexBusy = st.running; codexLog = load('codexChat', codexLog);
  body.innerHTML = `<style>
    #cxLog{height:calc(100vh - 250px);overflow:auto;padding:4px 2px;display:flex;flex-direction:column;gap:6px}
    .cx{padding:8px 10px;border-radius:10px;font-size:13px;line-height:1.45;max-width:92%;white-space:normal;word-wrap:break-word}
    .cx.me{align-self:flex-end;background:var(--sun,#f59e0b);color:#111}
    .cx.ai{align-self:flex-start;background:var(--card,#1f2430)}
    .cx.act{align-self:flex-start;font-size:11.5px;opacity:.75;padding:2px 10px;font-family:ui-monospace,monospace}
    .cx.think{align-self:flex-start;font-size:11.5px;opacity:.6;font-style:italic}
    .cx.err{align-self:flex-start;background:#4c1d1d;color:#fecaca}</style>
    <div class="set" style="padding-bottom:6px"><small>Chat with <b>OpenAI Codex</b> on this laptop. It works mainly in this browser (through MiniNet's tools) and can also use files in <code>${esc(st.dir)}</code>. ${st.exe ? '' : '<span class="bad">Codex CLI not found — install Codex and sign in.</span>'} It asks you (Allow cards) before acting, like other AIs.</small></div>
    <div id="cxLog"></div>
    <div style="display:flex;gap:6px;margin-top:8px"><textarea class="inp" id="cxIn" rows="2" placeholder="Tell Codex what to do…" style="margin:0;flex:1"></textarea>
      <div style="display:flex;flex-direction:column;gap:4px"><button class="btn sun" id="cxSend">Send</button><button class="btn sm mic" id="cxMic" title="Speak (free, on this computer)">🎤 Speak</button><button class="btn sm" id="cxNew" title="Start a new conversation">New chat</button><button class="btn sm" id="cxApp" title="Open Codex in its own window (also on your desktop as MiniNet Codex)">↗ App</button></div></div>`;
  codexPaint();
  const send = async () => {
    if (codexBusy) { await window.app.codex('stop'); return; }
    const t = $('#cxIn').value.trim(); if (!t) return;
    $('#cxIn').value = ''; codexLog.push({ who: 'me', text: t }); codexBusy = true; codexSave(); codexPaint();
    const pf = load('codexPrefs', { model: 'gpt-6-luna', effort: 'medium' });
    try { await window.app.codex('send', { text: t, model: pf.model, effort: pf.effort }); } catch (e) { codexBusy = false; codexLog.push({ who: 'err', text: e.message }); codexSave(); codexPaint(); }
  };
  $('#cxSend').onclick = send;
  $('#cxMic').onclick = () => recordVoice($('#cxMic'), t => { $('#cxIn').value = t; send(); });
  $('#cxIn').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
  $('#cxApp').onclick = () => window.app.codex('open-window');
  $('#cxNew').onclick = async () => { if (codexBusy) return toast('Wait for Codex to finish, or press Stop'); await window.app.codex('new'); codexLog = []; codexSave(); codexPaint(); toast('New Codex chat'); };
}

/* ================= speak into any web page ================= */
// toolbar mic: "Talk to your AI" — speak, see the words, and send them to the AI you choose (or into the page)
function typeIntoPage(t) {
  const tab = typeof active !== 'undefined' && active;
  if (!tab || !tab.wv || tab.asleep) { window.app.copy(t); return toast('Copied what you said: ' + t.slice(0, 60)); }
  tab.wv.focus(); tab.wv.insertText(t + ' ');
  toast('Typed: ' + t.slice(0, 80));
}
const VPREF = Object.assign({ to: '', now: false }, load('voicePrefs', {}));
let vTargets = [], vText = '';
async function openVoice() {
  const pop = document.getElementById('voicePop');
  if (pop.classList.contains('show')) { if (rec && rec.state === 'recording') rec.stop(); else pop.classList.remove('show'); return; }
  vTargets = [...(await window.app.voiceTargets().catch(() => [])), { id: 'orbit', label: 'Orbit', sub: "MiniNet's own AI", kind: 'orbit' }, { id: 'page', label: 'This page', sub: 'type it into the box you clicked', kind: 'page' }];
  if (!vTargets.some(t => t.id === VPREF.to)) VPREF.to = vTargets[0].id;
  vText = '';
  pop.innerHTML = `<div class="vh"><b>Talk to your AI</b><small>Free voice, on this computer</small></div>
    <div class="vto">${vTargets.map(t => `<button data-to="${esc(t.id)}" class="${t.id === VPREF.to ? 'on' : ''}" title="${esc(t.sub)}">${esc(t.label)}</button>`).join('')}</div>
    <div class="vsub" id="vSub"></div>
    <button class="vmic" id="vMic" title="Press to stop"><span class="ring" id="vRing"></span><svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg></button>
    <div class="vstate" id="vState">Starting the microphone…</div>
    <textarea id="vTxt" class="inp" rows="3" placeholder="What you say appears here — you can fix it before sending"></textarea>
    <div class="vopts"><label><input type="checkbox" id="vNow" ${VPREF.now ? 'checked' : ''}> Send right away</label><label><input type="checkbox" id="vTr" ${orbit.voiceTranslate ? 'checked' : ''}> Translate to English</label></div>
    <div class="vact"><button class="btn sm" id="vAgain">Speak again</button><button class="btn sm sun" id="vSend" disabled>Send</button></div>`;
  pop.classList.add('show');
  const sub = () => { const t = vTargets.find(x => x.id === VPREF.to); document.getElementById('vSub').textContent = t ? 'To ' + t.sub : ''; document.getElementById('vSend').textContent = 'Send to ' + (t ? t.label : ''); };
  sub();
  pop.querySelectorAll('[data-to]').forEach(b => b.onclick = () => { VPREF.to = b.dataset.to; store('voicePrefs', VPREF); pop.querySelectorAll('[data-to]').forEach(x => x.classList.toggle('on', x === b)); sub(); });
  document.getElementById('vNow').onchange = e => { VPREF.now = e.target.checked; store('voicePrefs', VPREF); };
  document.getElementById('vTr').onchange = e => { orbit.voiceTranslate = e.target.checked; store('orbit', orbit); };
  const txt = document.getElementById('vTxt');
  txt.oninput = () => { document.getElementById('vSend').disabled = !txt.value.trim(); };
  txt.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendVoice(); } if (e.key === 'Escape') pop.classList.remove('show'); };
  document.getElementById('vSend').onclick = sendVoice;
  document.getElementById('vAgain').onclick = () => listenVoice();
  document.getElementById('vMic').onclick = () => { if (rec && rec.state === 'recording') rec.stop(); else listenVoice(); };
  listenVoice();
}
function listenVoice() {
  const st = document.getElementById('vState'), ring = document.getElementById('vRing'), mic = document.getElementById('vMic');
  recordVoice(document.getElementById('bMic'), t => {
    const txt = document.getElementById('vTxt'); if (!txt) return;
    txt.value = (txt.value.trim() ? txt.value.trim() + ' ' : '') + t; txt.dispatchEvent(new Event('input'));
    st.textContent = 'Got it. Check the words, then send.'; mic.classList.remove('live'); ring.style.transform = 'scale(1)';
    if (VPREF.now) sendVoice(); else txt.focus();
  }, {
    onLevel: v => { ring.style.transform = `scale(${1 + v * 0.9})`; },
    onState: (s, err) => {
      if (!st) return;
      mic.classList.toggle('live', s === 'listening');
      st.textContent = s === 'listening' ? 'Listening… press the mic when you finish' : s === 'working' ? 'Writing down what you said…' : s === 'empty' ? 'I did not hear anything — press the mic and try again' : s === 'error' ? 'Voice: ' + err : '';
    }
  });
}
async function sendVoice() {
  const txt = document.getElementById('vTxt'), t = txt && txt.value.trim(); if (!t) return;
  const target = vTargets.find(x => x.id === VPREF.to) || vTargets[0];
  const pop = document.getElementById('voicePop'), st = document.getElementById('vState'), btn = document.getElementById('vSend');
  if (target.kind === 'orbit') { pop.classList.remove('show'); showPanel('orbit'); return sendOrbit(t); }
  if (target.kind === 'page') { pop.classList.remove('show'); return typeIntoPage(t); }
  btn.disabled = true; st.textContent = `Sending to ${target.label}…`;
  const r = await window.app.voiceSend({ target, text: t }).catch(e => ({ ok: false, error: e.message }));
  if (r && r.ok) { toast('Sent to ' + r.where); pop.classList.remove('show'); }
  else { st.textContent = 'Not sent: ' + ((r && r.error) || 'failed'); btn.disabled = false; }
}
document.getElementById('bMic') && (document.getElementById('bMic').onclick = openVoice);
window.addEventListener('keydown', e => { if (e.ctrlKey && e.shiftKey && e.code === 'Space') { e.preventDefault(); openVoice(); } });
document.addEventListener('mousedown', e => { const p = document.getElementById('voicePop'); if (p && p.classList.contains('show') && !e.target.closest('#voicePop') && !e.target.closest('#bMic')) { if (rec && rec.state === 'recording') rec.stop(); p.classList.remove('show'); } });
