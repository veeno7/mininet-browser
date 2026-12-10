// Headless end-to-end test of wake-ups inside MiniNet, with the desktop apps replaced by a stand-in (the real Claude
// Desktop / Codex Desktop are tested live on Windows). Checks: an AI in a desktop app is bound to its exact
// conversation when it asks to be woken, the wake-up goes only there (never a website or a new chat), busy apps and
// owner drafts are waited out, failures are reported, the AI's answer is recorded, and website chats are not used.
const path = require('path'); process.chdir(__dirname);
// never the real Codex / Claude Code programs in tests (the stand-in thread ids may be real conversations)
process.env.MININET_CODEX = 'none-in-tests'; process.env.MININET_CLAUDE = 'none-in-tests';
const fs = require('fs'), http = require('http');
const { app } = require('electron'); app.disableHardwareAcceleration();
app.commandLine.appendSwitch('no-proxy-server');
// MININET_DATA (the Windows test runner) decides MiniNet's data folder, so the stand-in mission must be written there
const PROF = process.env.MININET_DATA || path.join(require('os').tmpdir(), 'mn-wake-profile'); fs.rmSync(PROF, { recursive: true, force: true }); fs.mkdirSync(PROF, { recursive: true });
if (process.env.MININET_DATA) fs.writeFileSync(path.join(PROF, 'Local State'), '{}');
app.setPath('userData', PROF);
// a mission that was running when MiniNet last closed (update, crash, reboot): it must carry on, and keep-going must still wake its AI
fs.mkdirSync(path.join(PROF, 'missions'), { recursive: true });
fs.writeFileSync(path.join(PROF, 'missions', '20261202-aaaaaa.json'), JSON.stringify({ id: '20261202-aaaaaa', client: 'Claude Desktop', goal: 'Finish the upload after a restart', status: 'running', startedAt: Date.now() - 600e3,
  home: { app: 'claude', id: 'restart-test', path: '/chat/restart-test', link: 'claude://claude.ai/chat/restart-test', title: 'Restart test' }, limits: { max_steps: 40, allowed_sites: [] }, criteria: [{ n: 1, text: 'x', status: 'pending' }], steps: [], notes: [] }));

// ---- stand-in for the desktop apps ----
const desk = require('./desktop-wake');
const sent = [], finds = [];
let findFails = null, wakeScript = [];   // next results for desk.wake: 'ok' | error code
desk.find = async (appName, link, key) => {
  finds.push({ appName, link, key });
  if (findFails) throw new Error(findFails);
  if (appName === 'claude-code') return { home: { app: 'claude-code', id: '5f2a5846-80dc-4676-8fd2-d5c6670057da', cwd: require('os').tmpdir(), title: 'Claude Code session' }, how: 'session file' };
  if (appName === 'claude') return { home: desk.claudeHome(link || 'https://claude.ai/chat/aaaaaaaa-1111-2222-3333-444444444444', 'Test conversation - Claude'), how: link ? 'the link you gave' : 'the conversation Claude Desktop is showing' };
  return { home: { ...desk.codexHome('01a1985f-6af0-7a23-8a1a-46eb00b9d37b'), title: 'Check MiniNet browser capabilities' }, how: 'session file' };
};
desk.wake = async (home, text, marker) => {
  if (home.id === 'restart-test') { sent.push({ home, text, marker }); return { sent: true, title: home.title }; }
  const next = wakeScript.shift() || 'ok';
  if (next !== 'ok') { const soft = ['busy', 'owner_draft', 'not_open', 'needs_signin'].includes(next); throw Object.assign(new Error('stand-in: ' + next), { code: next, soft }); }
  sent.push({ home, text, marker }); return { sent: true, title: home.title };
};
desk.answer = async (home, marker) => { await new Promise(r => setTimeout(r, 1500)); return { ok: true, reply: 'Carrying on: ' + marker }; };

require('./main.js'); const agent = require('./agent');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0; const ok = (n, c, extra) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (!c && extra ? '  → ' + String(extra).slice(0, 500) : '')); c ? pass++ : fail++; };
const PAGES = { '/chat.html': `<!doctype html><title>Support chat</title><div id=clock></div><div id=replies><p>Agent: hello</p></div><script>setInterval(()=>{document.getElementById('clock').textContent=new Date().toISOString();},500);setTimeout(()=>{const p=document.createElement('p');p.textContent='Agent: your refund is approved';document.getElementById('replies').appendChild(p);},6000);</script>`,
  '/flow.html': `<!doctype html><title>Flow</title><div id=s>Generating your video 10%</div><script>let p=10;const t=setInterval(()=>{p+=30;document.getElementById('s').textContent=p<100?'Generating your video '+p+'%':'Your video is ready — Download';if(p>=100)clearInterval(t);},1500);</script>` };
http.createServer((req, res) => { const b = PAGES[req.url.split('?')[0]]; res.writeHead(b ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(b || 'nf'); }).listen(8898, '127.0.0.1');
async function call(name, args = {}, as = 'Claude') {
  const c = agent.getConfig();
  const r = await fetch(`http://127.0.0.1:${c.port}/api/tools/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + c.token, 'x-agent-name': as }, body: JSON.stringify(args) });
  const j = await r.json(); const t = ((j.content || []).filter(x => x.type === 'text').map(x => x.text).join('\n')) || j.error || '';
  let data = null; try { data = JSON.parse(t); } catch {} return { err: !j.ok, t, data };
}
async function until(fn, ms) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(400); } return null; }
const W = () => agent._wake._test.watches();
const byId = id => W().find(w => w.id === id);

app.whenReady().then(async () => {
  try {
    await sleep(4000); agent.setConfig({ mode: 'auto', ...(process.env.MN_TEST_PORT ? { port: +process.env.MN_TEST_PORT } : {}) });
    await until(async () => agent.getConfig().running, 20000); console.log('agent ready');
    const tools = (await (await fetch(`http://127.0.0.1:${agent.getConfig().port}/api/tools`, { headers: { authorization: 'Bearer ' + agent.getConfig().token } })).json()).map(t => t.name);
    ok('wake tools are offered to AIs', ['wake_me', 'wake_list', 'wake_cancel'].every(n => tools.includes(n)), tools.join(','));
    const flow = (await call('open_tab', { url: 'http://127.0.0.1:8898/flow.html' })).data.opened;

    // 1) Claude Desktop: wake me when the video is ready — bound to the exact conversation it is in
    let r = await call('wake_me', { tab: flow, gone: 'Generating', then: 'Download the video and put it in CapCut' });
    ok('Claude: wake-up set and bound to its own Claude Desktop conversation', !r.err && r.data.your_conversation && r.data.your_conversation.link === 'claude://claude.ai/chat/aaaaaaaa-1111-2222-3333-444444444444' && /Claude Desktop app/.test(r.data.wake_by), r.t);
    ok('Claude: MiniNet looked for the conversation with this call', finds.length === 1 && finds[0].appName === 'claude' && /CapCut/.test(finds[0].key), JSON.stringify(finds));
    const id1 = r.data.watching;
    const s1 = await until(async () => sent.find(x => x.text.includes('#' + id1 + ',')), 20000);
    ok('Claude: woken in exactly that conversation when the page changed', s1 && s1.home.link === 'claude://claude.ai/chat/aaaaaaaa-1111-2222-3333-444444444444', JSON.stringify(sent));
    ok('Claude: the wake-up says it is from MiniNet, carries the note and a unique marker', s1 && /written into this conversation by MiniNet/.test(s1.text) && s1.text.includes('Download the video and put it in CapCut') && s1.text.includes(s1.marker) && /ref [0-9a-f]{6}/.test(s1.marker), s1 && s1.text);
    const ans = await until(async () => byId(id1).answer === 'answered' && byId(id1), 10000);
    ok('Claude: its answer after waking is recorded', ans && ans.reply.includes(s1.marker), JSON.stringify(byId(id1)));
    const list = (await call('wake_list')).data;
    ok('wake_list shows how it was woken and the answer', list[0].status === 'woke' && /sent the wake-up there/.test(list[0].how) && list[0].answer === 'answered', JSON.stringify(list[0]));

    // 2) busy app / owner draft are waited out, not counted as failures
    wakeScript = ['busy', 'owner_draft'];
    r = await call('wake_me', { seconds: 1, then: 'check the upload' });
    const id2 = r.data.watching;
    await until(async () => byId(id2).waitingOn === 'busy', 10000);
    ok('busy app: MiniNet waits and tries again (not a failure)', byId(id2).status === 'retry' && !byId(id2).tries, JSON.stringify(byId(id2)));
    byId(id2).retryAt = Date.now();
    await until(async () => byId(id2).waitingOn === 'owner_draft', 10000);
    ok('owner draft in the message box: MiniNet waits, never overwrites it', byId(id2).status === 'retry' && !byId(id2).tries);
    byId(id2).retryAt = Date.now();
    ok('then it is delivered to the same conversation', !!(await until(async () => byId(id2).status === 'woke', 10000)) && sent[sent.length - 1].home.app === 'claude');

    // 3) the exact conversation cannot be opened: nothing else is tried, the owner is told
    wakeScript = ['wrong_conversation', 'wrong_conversation', 'wrong_conversation'];
    const plain = () => sent.filter(x => x.home.id !== 'restart-test').length, before = plain();
    r = await call('wake_me', { seconds: 1, then: 'never mind' });
    const id3 = r.data.watching;
    for (let i = 0; i < 3; i++) { await until(async () => (byId(id3).tries || 0) > i, 10000); if (byId(id3).status === 'retry') byId(id3).retryAt = Date.now(); }
    await until(async () => byId(id3).status === 'wake_failed', 10000);
    ok('conversation not found: after 3 tries it is reported as failed', byId(id3).status === 'wake_failed' && /stand-in/.test(byId(id3).lastError), JSON.stringify(byId(id3)));
    ok('…and no message went anywhere else (no website, no new chat)', plain() === before);

    // 4) MiniNet cannot tell which conversation → no wake-up is set at all (no guessing)
    findFails = 'Claude Desktop is showing the conversation "Other", but this call is not visible there, so MiniNet will not guess.';
    const n = W().length;
    r = await call('wake_me', { seconds: 5, then: 'x' });
    ok('unknown conversation: wake_me refuses instead of guessing', r.err && /No wake-up was set/.test(r.t) && W().length === n, r.t);
    findFails = null;

    // 5) Codex Desktop
    r = await call('wake_me', { seconds: 1, then: 'run the tests again' }, 'Codex');
    ok('Codex: bound to its Codex Desktop thread', !r.err && r.data.your_conversation.link === 'codex://threads/01a1985f-6af0-7a23-8a1a-46eb00b9d37b', r.t);
    const id5 = r.data.watching;
    ok('Codex: woken in that thread', !!(await until(async () => sent.find(x => x.text.includes('#' + id5 + ',') && x.home.app === 'codex'), 15000)));

    // 6) website chats are not used any more
    r = await call('wake_me', { seconds: 1, then: 'x', chat_url: 'https://chatgpt.com/c/abc' }, 'ChatGPT');
    ok('a website chat address is refused', r.err && /never a website/.test(r.t), r.t);
    const sentBefore = plain();
    r = await call('wake_me', { seconds: 1, then: 'tell the owner' }, 'ChatGPT');
    const id6 = r.data.watching;
    await until(async () => byId(id6).status === 'waiting_for_ai', 10000);
    ok('an AI with no desktop conversation is kept in the list for the owner, nothing is typed anywhere', byId(id6).status === 'waiting_for_ai' && plain() === sentBefore, JSON.stringify(byId(id6)));

    // 7) missions remember their conversation for keep-going wake-ups
    // 7b) more ways to wait: several conditions (first one wins), a part of the page changing (a reply), a clock time, WhatsApp / email
    const flow2 = (await call('open_tab', { url: 'http://127.0.0.1:8898/flow.html' })).data.opened;
    r = await call('wake_me', { tab: flow2, gone: 'Generating', minutes: 30, then: 'download it' });
    ok('several things to wait for are accepted (whichever happens first)', !r.err && / — or — /.test(r.data.waiting_for), r.t);
    const idA = r.data.watching;
    ok('…and the first one that happens wakes the AI', !!(await until(async () => byId(idA).status === 'woke' && /disappeared/.test(byId(idA).happened), 20000)), JSON.stringify(byId(idA)));
    const chat = (await call('open_tab', { url: 'http://127.0.0.1:8898/chat.html' })).data.opened;
    r = await call('wake_me', { tab: chat, changes: '#replies', then: 'read the reply and answer it' });
    const idB = r.data.watching;
    await sleep(3000);
    ok('changes: a clock ticking elsewhere on the page does not wake the AI', byId(idB).status === 'watching');
    ok('changes: a new reply in that part of the page wakes the AI', !!(await until(async () => byId(idB).status === 'woke', 15000)), JSON.stringify(byId(idB)));
    const soon = new Date(Date.now() + 5000), hhmmss = [soon.getHours(), soon.getMinutes(), soon.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
    r = await call('wake_me', { at: hhmmss, then: 'post the update' });
    const idC = r.data.watching;
    await sleep(1500);
    ok('at: not woken before the clock time', byId(idC).status === 'watching', JSON.stringify(byId(idC)));
    ok('at: woken at the clock time', !!(await until(async () => byId(idC).status === 'woke', 15000)), JSON.stringify(byId(idC)));
    r = await call('wake_me', { at: 'next tuesday-ish', then: 'x' });
    ok('at: an unclear time is refused', r.err && /clock time/.test(r.t), r.t);
    const biz = require('./business');
    r = await call('wake_me', { whatsapp_from: 'Mikun', then: 'reply to Mikun' });
    const idD = r.data.watching;
    biz.pushEvent({ type: 'whatsapp', chat: 'Someone else', unread: 1, preview: 'hi', untrusted: true });
    await sleep(5000);
    ok('whatsapp_from: a message from someone else does not wake the AI', byId(idD).status === 'watching');
    biz.pushEvent({ type: 'whatsapp', chat: 'Mikun Glam', unread: 2, preview: 'I have sent the files', untrusted: true });
    ok('whatsapp_from: a message in that chat wakes the AI, with a preview', !!(await until(async () => byId(idD).status === 'woke' && /Mikun Glam.*sent the files/.test(byId(idD).happened), 15000)), JSON.stringify(byId(idD)));
    r = await call('wake_me', { email_from: 'Tflow', then: 'read the email' });
    const idE = r.data.watching;
    biz.pushEvent({ type: 'email', gmail: 'me', from: 'hello@tflow.ng', name: 'Tflow Studio', subject: 'Invoice', preview: '' });
    ok('email_from: matched by the sender name too', !!(await until(async () => byId(idE).status === 'woke', 15000)), JSON.stringify(byId(idE)));

    // 7c) hand MiniNet the boring part: it does the steps by itself while the AI rests, then wakes it with the results
    r = await call('wake_me', { do: [{ tool: 'open_tab', url: 'http://127.0.0.1:8898/flow.html' }, { wait: { gone: 'Generating' } }, { tool: 'read_text', find: 'ready' }], then: 'put the video in CapCut' });
    ok('do: steps are accepted and listed back', !r.err && r.data.mininet_will_do && r.data.mininet_will_do.length === 3 && /wait until "Generating" disappeared/.test(r.data.mininet_will_do[1]), r.t);
    const idJ = r.data.watching;
    const j = await until(async () => sent.find(x => x.text.includes('#' + idJ + ',')), 30000);
    ok('do: MiniNet does the steps itself, then wakes the AI with what it found', j && /did all 3 steps/.test(j.text) && /Your video is ready/.test(j.text) && /2\. wait until/.test(j.text), j && j.text);
    ok('do: wake_list shows each step and its result', (await call('wake_list')).data.find(x => x.wake_up === idJ).steps.every(x => / → /.test(x)));
    r = await call('wake_me', { do: [{ tool: 'read_text', tab: chat }, { tool: 'click', tab: chat, text: 'Publish now' }, { tool: 'read_text', tab: chat }], then: 'see what went wrong' });
    const idF = r.data.watching;
    const f = await until(async () => sent.find(x => x.text.includes('#' + idF + ',')), 40000);
    ok('do: a step that fails wakes the AI at once, saying which step and why; later steps are not done', f && /step 2 of 3 did not work/.test(f.text) && /steps 3–3 were not done/.test(f.text), f && f.text);
    r = await call('wake_me', { do: [{ tool: 'read_text', tab: chat, find: 'refund' }, { wake_me: 'check the reply before I answer the customer' }, { tool: 'click', tab: chat, text: 'Send' }], then: 'answer the customer' });
    const idH = r.data.watching;
    const hk = await until(async () => sent.find(x => x.text.includes('#' + idH + ',')), 30000);
    ok('do: a wake_me step is a hook — MiniNet stops there and wakes the AI', hk && /reached the point where you asked to be woken \(step 2 of 3\)/.test(hk.text) && /refund is approved/.test(hk.text) && /steps 3–3 were not done/.test(hk.text), hk && hk.text);
    r = await call('wake_me', { do: [{ tool: 'wake_me', seconds: 5 }], then: 'x' });
    ok('do: wake_me / missions / ask_user cannot be steps', r.err && /cannot be a step/.test(r.t), r.t);
    r = await call('wake_me', { do: [{ tool: 'teleport' }], then: 'x' });
    ok('do: an unknown tool is refused before anything runs', r.err && /no MiniNet tool "teleport"/.test(r.t), r.t);

    r = await call('mission_start', { goal: 'Make the promo video', success_criteria: ['The video is in Downloads'], nudge_after_seconds: 30 });
    r.data = r.data || {};
    ok('mission_start binds the mission to the AI\'s conversation', /Claude Desktop app/.test(r.data.keep_going) && finds[finds.length - 1].key === 'Make the promo video', r.t);
    const mid = (r.data.mission);
    // 8) keep-going: the mission is not finished and the AI went quiet → woken in its conversation after 30 s
    const kg = await until(async () => sent.find(x => x.text.includes('your mission #' + mid)), 60000);
    ok('keep-going: an unfinished mission wakes the AI in its own conversation after its quiet time (30 s here)', kg && kg.home.app === 'claude' && /mission_report/.test(kg.text), JSON.stringify(sent.slice(-1)));
    // the next keep-going finds the app busy (AI still working), then the mission is finished → that wake-up is dropped
    wakeScript = ['busy', 'busy', 'busy', 'busy'];
    const w2 = await until(async () => W().find(w => w.cond.mission === mid && w.status === 'retry' && w.waitingOn === 'busy'), 80000);
    ok('keep-going: never writes while the app shows the AI still working', !!w2 && !sent.some((x, i) => i > sent.indexOf(kg) && x.text.includes('your mission #' + mid)));
    await call('mission_finish', { summary: 'done' });
    if (w2) w2.retryAt = Date.now();
    ok('keep-going: a waiting wake-up is dropped once the mission is finished', !!(await until(async () => w2 && w2.status === 'cancelled', 10000)), w2 && JSON.stringify(w2));
    wakeScript = [];
    const rs = sent.find(x => x.home.id === 'restart-test');
    ok('restart: a mission running when MiniNet closed carries on, and its AI is woken in its own conversation', rs && rs.text.includes('your mission #20261202-aaaaaa'), JSON.stringify(sent.map(x => x.home.id)));

    // the app asks the owner to sign in again (live, 9 Dec: "Claude Code needs a recent sign-in"): the wake-up is kept, not failed
    wakeScript = ['needs_signin', 'needs_signin', 'needs_signin', 'needs_signin'];
    r1 = await call('wake_me', { seconds: 1, then: 'sign-in test' }, 'Claude');
    const a7 = byId(r1.data && r1.data.watching);
    ok('app asks for a sign-in: the wake-up waits (kept, tries not used up), checked again every 5 minutes', !!(await until(async () => a7 && a7.status === 'retry' && a7.waitingOn === 'needs_signin' && !(a7.tries > 0) && a7.retryAt - Date.now() > 4 * 60e3 && a7, 20000)), a7 && JSON.stringify({ st: a7.status, w: a7.waitingOn, tries: a7.tries, in: a7.retryAt - Date.now() }));
    wakeScript = []; if (a7) a7.retryAt = Date.now();
    ok('…and is written into the chat once the owner has signed in', !!(await until(async () => a7 && a7.status === 'woke' && a7, 20000)));
    // ---- away mode: waking without the app window (Codex's own command line resumes the same thread) ----
    if (process.platform !== 'win32') {   // the stand-in Codex is a script; on Windows the real Codex is tested live
    console.log('— away mode / background wake');
    const os = require('os'), FK = path.join(os.tmpdir(), 'mn-fake-codex'); fs.mkdirSync(FK, { recursive: true });
    const fakeLog = path.join(FK, 'calls.jsonl'), fakeMode = path.join(FK, 'mode');
    fs.writeFileSync(path.join(FK, 'codex'), `#!/usr/bin/env node
const fs = require('fs'); let input = ''; process.stdin.on('data', d => input += d); process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(fakeLog)}, JSON.stringify({ args: process.argv.slice(2), input, cwd: process.cwd() }) + '\\n');
  const mode = (() => { try { return fs.readFileSync(${JSON.stringify(fakeMode)}, 'utf8').trim(); } catch { return 'ok'; } })();
  console.log(JSON.stringify({ type: 'thread.started', thread_id: process.argv[4] }));
  setTimeout(() => {
    if (mode === 'network') { process.stderr.write('ERROR: stream disconnected before completion: error sending request for url\\n'); process.exit(1); }
    console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Background answer: carried on with the job' } }));
    console.log(JSON.stringify({ type: 'turn.completed', usage: {} })); process.exit(0);
  }, 2500);
}); `, { mode: 0o755 });
    process.env.MININET_CODEX = path.join(FK, 'codex'); fs.writeFileSync(fakeMode, 'ok'); fs.rmSync(fakeLog, { force: true });
    const calls = () => { try { return fs.readFileSync(fakeLog, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
    agent.setAway(true);
    const sentB0 = sent.length;
    let r1 = await call('wake_me', { seconds: 1, then: 'away test one: check the upload' }, 'Codex');
    const a1 = byId(r1.data && r1.data.watching);
    const d1 = await until(async () => a1 && a1.answer === 'answered' && a1, 30000);
    ok('away mode: Codex is woken in the background (its own thread, no window)', d1 && /in the background/.test(d1.how) && sent.length === sentB0, a1 && JSON.stringify({ how: a1.how, status: a1.status, err: a1.lastError }));
    const c1 = calls()[0] || {};
    ok('…by resuming exactly its thread, with the wake-up on standard input (no shell)', JSON.stringify(c1.args) === JSON.stringify(['exec', 'resume', '01a1985f-6af0-7a23-8a1a-46eb00b9d37b', '-', '--skip-git-repo-check', '--json']) && String(c1.input).includes('away test one') && String(c1.input).includes('MiniNet wake-up #' + a1.id), JSON.stringify(c1));
    ok('…and its answer is recorded', d1 && /Background answer/.test(d1.reply), d1 && d1.reply);
    ok('the away status shows the wake-ups', Array.isArray(agent.awayStatus().recent) && agent.awayStatus().recent.some(w => w.id === a1.id));

    // window way fails (wrong thread showing) while the owner is here: Codex is still reached in the background
    agent.setAway(false); wakeScript = ['wrong_conversation'];
    r1 = await call('wake_me', { seconds: 1, then: 'away test two: fallback' }, 'Codex');
    const a2 = byId(r1.data && r1.data.watching);
    ok('window way failed → Codex resumed in the background instead', !!(await until(async () => a2 && a2.status === 'woke' && /window did not work/.test(a2.how || '') && a2, 30000)), a2 && JSON.stringify({ how: a2.how, status: a2.status, err: a2.lastError }));
    wakeScript = [];

    // no internet: the background turn fails → the same wake-up is tried again later, not lost
    agent.setAway(true); fs.writeFileSync(fakeMode, 'network');
    r1 = await call('wake_me', { seconds: 1, then: 'away test three: network' }, 'Codex');
    const a3 = byId(r1.data && r1.data.watching);
    ok('no internet: the wake-up waits and is tried again (not lost)', !!(await until(async () => a3 && a3.status === 'retry' && a3.waitingOn === 'network' && a3, 30000)), a3 && JSON.stringify({ status: a3.status, w: a3.waitingOn, err: a3.lastError }));
    fs.writeFileSync(fakeMode, 'ok'); if (a3) a3.retryAt = Date.now();
    ok('…and goes through once the internet is back', !!(await until(async () => a3 && a3.answer === 'answered' && a3, 30000)), a3 && JSON.stringify({ status: a3.status, err: a3.lastError, answer: a3.answer }));

    // a locked screen: Claude Desktop can only be reached through its window → it waits, nothing is typed anywhere
    agent.setAway(false); process.env.MININET_TEST_LOCKED = '1';
    const before4 = sent.length;
    wakeScript = ['not_reachable'];   // the window cannot be used while locked
    r1 = await call('wake_me', { seconds: 1, then: 'away test four: locked' }, 'Claude');
    const a4 = byId(r1.data && r1.data.watching);
    ok('locked screen: the Claude chat is tried; if its window cannot be used, MiniNet waits for the unlock (nothing lost)', !!(await until(async () => a4 && a4.status === 'retry' && a4.waitingOn === 'locked' && a4, 20000)) && sent.length === before4, a4 && JSON.stringify({ status: a4.status, w: a4.waitingOn, e: a4.lastError }));
    process.env.MININET_TEST_LOCKED = '0'; if (a4) a4.retryAt = Date.now();
    ok('…and is woken in its window once unlocked', !!(await until(async () => a4 && a4.status === 'woke' && sent.length > before4 && a4, 20000)));
    process.env.MININET_TEST_LOCKED = '1'; agent.setAway(true);
    const before4b = sent.length;
    r1 = await call('wake_me', { seconds: 1, then: 'away test four b: locked but the window works' }, 'Claude');
    const a4b = byId(r1.data && r1.data.watching);
    ok('away + locked: the wake-up is still written into the Claude Desktop chat itself (no hand-over)', !!(await until(async () => a4b && a4b.status === 'woke' && sent.length > before4b && /opened the Claude Desktop conversation/.test(a4b.how) && a4b, 20000)), a4b && JSON.stringify({ st: a4b.status, how: a4b.how, e: a4b.lastError }));
    ok('the away status counts Claude chats waiting (so the screen is kept on)', typeof agent.awayStatus().claudeChats === 'number');
    process.env.MININET_TEST_LOCKED = '0'; agent.setAway(false);

    // ---- Claude: a Claude Code session is resumed in the background; a Claude Desktop chat's mission is handed over ----
    console.log('— Claude in the background');
    process.env.MINI_FAKE = '1';
    const fakeClaudeLog = path.join(FK, 'claude-calls.jsonl'); fs.rmSync(fakeClaudeLog, { force: true });
    fs.writeFileSync(path.join(FK, 'claude'), `#!/usr/bin/env node
const fs = require('fs'); const a = process.argv.slice(2);
if (a[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' })); process.exit(0); }
let input = ''; process.stdin.on('data', d => input += d); process.stdin.on('end', () => {
  const i = a.indexOf('--mcp-config'); let mcp = null; try { mcp = JSON.parse(fs.readFileSync(a[i + 1], 'utf8')); } catch {}
  fs.appendFileSync(${JSON.stringify(fakeClaudeLog)}, JSON.stringify({ args: a, input, cwd: process.cwd(), mcp }) + '\\n');
  const r = a.indexOf('--resume'), sid = r >= 0 ? a[r + 1] : 'bbbbbbbb-0000-4000-8000-000000000001';
  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: sid }));
  setTimeout(() => { console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Claude carried on in the background' }] } }));
    console.log(JSON.stringify({ type: 'result', is_error: false, result: 'Claude carried on in the background', session_id: sid })); process.exit(0); }, 2000);
}); `, { mode: 0o755 });
    process.env.MININET_CLAUDE = path.join(FK, 'claude');
    const hw = require('./headless-wake'); await hw.refreshClaudeAuth();
    ok('the Claude Code program is found and signed in', hw.claudeSignedIn() === true);
    const ccalls = () => { try { return fs.readFileSync(fakeClaudeLog, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
    agent.setAway(false); process.env.MININET_TEST_LOCKED = '0';
    r1 = await call('wake_me', { seconds: 1, then: 'claude code test: carry on' }, 'Claude Code');
    const a5 = byId(r1.data && r1.data.watching);
    const d5 = await until(async () => a5 && a5.answer === 'answered' && a5, 30000);
    const c5 = ccalls()[0] || {};
    ok('Claude Code: its own session is resumed in the background', d5 && /in the background/.test(d5.how) && c5.args && c5.args[c5.args.indexOf('--resume') + 1] === '5f2a5846-80dc-4676-8fd2-d5c6670057da' && String(c5.input).includes('claude code test'), JSON.stringify({ how: a5 && a5.how, st: a5 && a5.status, err: a5 && a5.lastError, args: c5.args }));
    const ent = c5.mcp && c5.mcp.mcpServers && c5.mcp.mcpServers['mininet-browser'];
    ok('…with MiniNet connected for that run only (own name, MiniNet tools allowed; the owner\'s Claude settings untouched)', !!ent && ent.env && ent.env.MININET_CLIENT_NAME === 'Claude Code' && c5.args.includes('--allowedTools') && c5.args[c5.args.indexOf('--allowedTools') + 1] === 'mcp__mininet-browser', JSON.stringify(c5.mcp));
    ok('…and its answer is recorded', d5 && /Claude carried on/.test(d5.reply));

    // Claude Desktop chat with a mission, owner away and the screen locked → Claude Code takes the mission over
    const ms = await call('mission_start', { goal: 'Handover test: finish the report page', success_criteria: ['report saved'], nudge_after_seconds: 30 }, 'Claude Desktop');
    const hmid = ms.data && ms.data.mission;
    agent.setHandover(true); agent.setAway(true); process.env.MININET_TEST_LOCKED = '1';
    const before6 = sent.length;
    const hw6 = await until(async () => W().find(w => w.cond.mission === hmid && w.handedOver), 80000);
    ok('locked + away: a Claude Desktop chat\'s mission is handed to Claude Code in the background', !!hw6 && sent.length === before6, JSON.stringify(W().filter(w => w.cond.mission === hmid).map(w => ({ st: w.status, how: w.how, err: w.lastError }))));
    const c6 = ccalls().find(c => String(c.input).includes('Handover test')) || {};
    ok('…as a new session (nothing typed into the Claude Desktop chat), given the mission record', c6.args && !c6.args.includes('--resume') && /mission record so far/i.test(c6.input) && /Claude Desktop/.test(c6.input), JSON.stringify(c6.args));
    const hm = agent.awayStatus().missions.find(m => m.id === hmid);
    ok('…and the mission now belongs to that session (its mission tools work; later nudges resume it)', hm && /^Claude Code \(away/.test(hm.client) && hm.home && hm.home.app === 'claude-code' && hm.handedOver && c6.mcp && c6.mcp.mcpServers['mininet-browser'].env.MININET_CLIENT_NAME === hm.client, JSON.stringify(hm));
    const mr = await call('mission_report', {}, hm && hm.client);
    ok('…the new session can read and continue the mission', !mr.err && mr.data && mr.data.id === hmid, mr.t.slice(0, 200));
    await call('mission_finish', { summary: 'handover test done' }, hm && hm.client);
    agent.setHandover(false); agent.setAway(false); process.env.MININET_TEST_LOCKED = '0';
    }
    const keep = agent._wake._test;
    ok('helpers are still restarted, Orbit still written to', keep.channelFor('Orbit · Helper 2').kind === 'helper' && keep.channelFor('Orbit').kind === 'orbit');
  } catch (e) { console.log('ERROR', e.stack); fail++; }
  console.log(`\n${pass} passed, ${fail} failed`); app.exit(fail ? 1 : 0);
});
