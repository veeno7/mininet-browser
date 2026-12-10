// Unit test of desktop-wake.js parts that do not need the Windows apps: finding the Codex thread that made a call
// (from its session file), the thread's latest answer, links, and reading the woken thread's answer as it is written.
// Run: node test-desktop-wake.js
const fs = require('fs'), path = require('path'), os = require('os');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'codexhome-')); process.env.CODEX_HOME = HOME;
const desk = require('./desktop-wake');
let pass = 0, fail = 0; const ok = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (!c && x !== undefined ? '  → ' + String(x).slice(0, 300) : '')); c ? pass++ : fail++; };
const day = path.join(HOME, 'sessions', '2026', '12', '01'); fs.mkdirSync(day, { recursive: true });
const A = '01a23211-6ada-7580-b0e1-3acbe7f6456d', B = '01a1985f-6af0-7a23-8a1a-46eb00b9d37b';
const line = o => JSON.stringify(o) + '\n';
const fa = path.join(day, `rollout-2026-12-01T06-45-32-${A}.jsonl`), fb = path.join(day, `rollout-2026-11-01T10-29-14-${B}.jsonl`);
fs.writeFileSync(fa, line({ type: 'session_meta', payload: { id: A, originator: 'Codex Desktop' } }) + line({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'Thread A says **hello there** and lists [the plan](https://x.y) for today.' } }));
fs.writeFileSync(fb, line({ type: 'session_meta', payload: { id: B, originator: 'Codex Desktop' } })
  + line({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'Older answer in thread B.' } })
  + line({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', input: 'await tools.mcp__mininet__wake_me({ seconds: 60, then: "Open the \\"Downloads\\" folder — then upload the video to CapCut" })' } }));
fs.writeFileSync(path.join(HOME, 'session_index.jsonl'), line({ id: A, thread_name: 'Old name' }) + line({ id: B, thread_name: 'Check MiniNet browser capabilities' }) + line({ id: A, thread_name: 'Investigate desktop conversation resumption' }));

(async () => {
  // links
  ok('Claude chat link → exact conversation', JSON.stringify(desk.claudeHome('https://claude.ai/chat/299901d5-3a44-4c7b-8024-05fc1054eefb', 'Mini internet application file - Claude')) === JSON.stringify({ app: 'claude', id: '299901d5-3a44-4c7b-8024-05fc1054eefb', path: '/chat/299901d5-3a44-4c7b-8024-05fc1054eefb', link: 'claude://claude.ai/chat/299901d5-3a44-4c7b-8024-05fc1054eefb', title: 'Mini internet application file' }));
  ok('claude:// link accepted too', desk.claudeHome('claude://claude.ai/chat/299901d5-3a44-4c7b-8024-05fc1054eefb').path === '/chat/299901d5-3a44-4c7b-8024-05fc1054eefb');
  ok('website pages are not conversations', desk.claudeHome('https://claude.ai/new') === null && desk.claudeHome('https://claude.ai/recents') === null && desk.claudeHome('https://example.com/chat/123456789') === null);
  ok('which app an AI lives in', desk.appFor('Claude Desktop') === 'claude' && desk.appFor('claude') === 'claude' && desk.appFor('Codex') === 'codex' && desk.appFor('ChatGPT') === null && desk.appFor('Orbit · Helper 1') === null);
  // finding the Codex thread from its own call
  const r = await desk.find('codex', null, 'Open the "Downloads" folder — then upload the video to CapCut');
  ok('Codex: the thread holding this wake_me call is found', r.home.id === B && r.home.link === 'codex://threads/' + B, JSON.stringify(r));
  ok('Codex: thread title from the session index', r.home.title === 'Check MiniNet browser capabilities', r.home.title);
  ok('Codex: latest title wins after a rename', desk.codexHome(A).title === 'Investigate desktop conversation resumption');
  let err = null; try { await desk.find('codex', null, 'something no thread ever said'); } catch (e) { err = e.message; }
  ok('Codex: no guessing when no thread holds the call', /could not find this call/.test(err || ''), err);
  const g = await desk.find('codex', 'codex://threads/' + A.toUpperCase(), 'x');
  ok('Codex: an exact thread link can be given', g.home.id === A, JSON.stringify(g));
  err = null; try { await desk.find('codex', 'https://chatgpt.com/codex/tasks/abc', 'x'); } catch (e) { err = e.message; }
  ok('Codex: website links are refused', /codex:\/\/threads/.test(err || ''), err);
  err = null; try { await desk.find('claude', 'https://claude.ai/new', 'x'); } catch (e) { err = e.message; }
  ok('Claude: a new-chat page is refused as a target', /claude:\/\/claude\.ai\/chat/.test(err || ''), err);
  ok('latest answer of a thread', desk._test.lastAgentMessage(fa).startsWith('Thread A says'));
  // reading the woken thread's answer as Codex Desktop writes it
  const marker = '(MiniNet wake-up #7, ref a1b2c3)', from = fs.statSync(fb).size;
  setTimeout(() => fs.appendFileSync(fb, line({ type: 'event_msg', payload: { type: 'task_started' } }) + line({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'wake up ' + marker }] } })), 1500);
  setTimeout(() => fs.appendFileSync(fb, line({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'Uploaded the video. CODEX-CONTINUED' } })), 5000);
  let started = false;
  const ans = await desk.answer(r.home.app === 'codex' ? { ...r.home, file: fb } : r.home, marker, { file: fb, from, at: Date.now() }, { maxMs: 30000, onStart: () => { started = true; } });
  ok('Codex: the answer after the wake-up is read from the thread file', ans.ok && ans.reply === 'Uploaded the video. CODEX-CONTINUED' && started, JSON.stringify(ans));
  const old = await desk.answer({ app: 'codex', id: B }, '(MiniNet wake-up #8, ref zzzzzz)', { file: fb, from: fs.statSync(fb).size, at: Date.now() - 100e3 }, { maxMs: 9000 });
  ok('Codex: a wake-up that never reached the thread is reported, not invented', !old.ok, JSON.stringify(old));
  // Claude Desktop shows a Code session opened by claude://claude.ai/code/<id> at claude.ai/epitaxy/<id> (live, 9 Dec 2026)
  const hc = desk.claudeHome('claude://claude.ai/code/session_01D35sUF4rXj4LGQKdxZvvie'), he = desk.claudeHome('https://claude.ai/epitaxy/session_01D35sUF4rXj4LGQKdxZvvie');
  ok('Claude Code session: the /epitaxy/ address the app shows is the same conversation (opened by its /code/ link)', hc && he && hc.id === he.id && he.link === hc.link && 'https://claude.ai/epitaxy/session_01D35sUF4rXj4LGQKdxZvvie'.includes('/' + hc.id), JSON.stringify({ hc, he }));
  ok('…and a different conversation never matches', !'https://claude.ai/epitaxy/session_OTHER000000000000'.includes('/' + hc.id));
  // live, 10 Dec: Claude Desktop opened the session but showed "This session belongs to a chat … [Open the chat]" and no box
  {
    const S = 'session_01D35sUF4rXj4LGQKdxZvvie', C = 'cccccccc-1111-4222-8333-444444444444';
    let at = 'https://claude.ai/epitaxy/' + S; const calls = [];
    desk._test.setAsk(async (cmd, a) => {
      calls.push({ cmd, a });
      if (cmd === 'look') return { ok: true, state: at.includes('/chat/') ? { running: true, window: true, url: at, title: 'Our chat', composer: true } : { running: true, window: true, url: at, composer: false, belongsToChat: true } };
      if (cmd === 'open') { at = String(a.link).replace('claude://claude.ai', 'https://claude.ai').replace('/code/', '/epitaxy/'); return { ok: true }; }
      if (cmd === 'send') {
        if (!at.includes(a.url)) return { ok: false, code: 'wrong_conversation', error: 'the app shows ' + at };
        if (!at.includes('/chat/')) { if (!a.followChat) return { ok: false, code: 'no_box', error: 'could not find the message box' }; at = 'https://claude.ai/chat/' + C; return { ok: false, code: 'moved_to_chat', url: at, title: 'Our chat' }; }
        return { ok: true, url: at, title: 'Our chat' };
      }
      return {};
    });
    const home = desk.claudeHome('claude://claude.ai/code/' + S);
    const t0 = Date.now(); const res = await desk.wake(home, 'hello from MiniNet', '(MiniNet wake-up #1, ref abc123)').catch(e => ({ err: e.message }));
    ok('session page of a chat: MiniNet follows "Open the chat" and writes the wake-up in the chat', res && res.sent && calls.filter(c => c.cmd === 'send').pop().a.url === '/' + C, JSON.stringify(res));
    ok('…and that chat is now the conversation it remembers (the session id kept as where it came from)', home.id === C && home.link === 'claude://claude.ai/chat/' + C && home.fromSession === S, JSON.stringify(home));
    ok('…without waiting for a message box that never comes', Date.now() - t0 < 15000, (Date.now() - t0) + ' ms');
    desk._test.setAsk(null);
  }
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
