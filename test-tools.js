// Tests for the stronger tools (scroll, wait_for, click, find, assert, recover, read_screen) against real pages
// in a throw-away MiniNet profile. Run: xvfb-run -a node_modules/.bin/electron --no-sandbox --disable-gpu test-tools.js
const path = require('path'); process.chdir(__dirname);
const fs = require('fs'); const http = require('http');
const { app } = require('electron'); app.disableHardwareAcceleration();
const PROF = path.join(require('os').tmpdir(), 'mn-tools-profile'); fs.rmSync(PROF, { recursive: true, force: true }); fs.mkdirSync(PROF, { recursive: true });
app.setPath('userData', PROF);
require('./main.js'); const agent = require('./agent');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0; const ok = (n, c, extra) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (!c && extra ? '  → ' + String(extra).slice(0, 400) : '')); c ? pass++ : fail++; };

const PAGES = {
  '/scroll.html': `<!doctype html><title>scroll</title><style>html,body{height:100%;margin:0;overflow:hidden;font:16px sans-serif}
    #list{height:300px;overflow:auto;border:1px solid #999;width:300px} #list div{height:30px}
    #car{display:flex;overflow-x:auto;width:400px;gap:8px;margin-top:10px} #car div{flex:0 0 150px;height:60px;background:#eee}
    #wheel{width:300px;height:80px;background:#ddf;margin-top:10px}</style>
    <div id=list></div><div id=car></div><div id=wheel>wheel:0</div>
    <script>const L=document.getElementById('list');let n=0;function more(){for(let i=0;i<40&&n<200;i++){const d=document.createElement('div');d.textContent='Item '+(++n);L.appendChild(d);}}more();
    L.addEventListener('scroll',()=>{if(L.scrollTop+L.clientHeight>L.scrollHeight-60)more();});
    const C=document.getElementById('car');for(let i=1;i<=30;i++){const d=document.createElement('div');d.textContent='Card '+i;C.appendChild(d);}
    let w=0;document.getElementById('wheel').addEventListener('wheel',e=>{e.preventDefault();w+=e.deltaY;document.getElementById('wheel').textContent='wheel:'+Math.round(w);},{passive:false});</script>`,
  '/wait.html': `<!doctype html><title>wait</title><div class=spinner style="width:30px;height:30px;background:#888">…</div><div id=out></div><div id=counter>0</div>
    <div id=mover style="position:absolute;left:0;top:200px;width:40px;height:40px;background:red"></div>
    <script>setTimeout(()=>{document.querySelector('.spinner').remove();document.getElementById('out').textContent='Loaded!';},1500);
    setTimeout(()=>{document.getElementById('counter').textContent='1';},1000);
    let x=0;const t=setInterval(()=>{x+=10;document.getElementById('mover').style.left=x+'px';if(x>=300)clearInterval(t);},40);</script>`,
  '/find.html': `<!doctype html><title>find</title><style>body{margin:0;height:100vh;position:relative;font:16px sans-serif} button{padding:10px 20px;border:0;margin:4px}
    .gray{background:#ccc} .blue{background:#1a5fd6;color:#fff} .red{background:#d22;color:#fff}</style>
    <div style="position:absolute;top:10px;left:10px"><button class=gray onclick="document.title='gray-top'">Continue</button><input placeholder="Search products"></div>
    <button class=red aria-label="Delete item" style="position:absolute;top:10px;right:10px" onclick="document.title='deleted'">🗑</button>
    <a href="#help" style="position:absolute;top:300px;left:300px">Help center</a><label style="position:absolute;top:350px;left:300px"><input type=checkbox id=rem>Remember me</label>
    <div style="position:absolute;bottom:20px;left:40%"><button class=blue onclick="document.title='blue-bottom'">Continue</button></div>`,
  '/press.html': `<!doctype html><title>press</title><div id=hold style="width:200px;height:80px;background:#eee;user-select:none">hold me</div>
    <p id=para style="font:16px sans-serif">The quick brown fox jumps over the lazy dog.</p>
    <span id=lab style="font:16px monospace">Price:</span><button id=after style="font:16px monospace;margin-left:4px" onclick="document.title='offset-hit'">$9</button>
    <script>let t0=0;const h=document.getElementById('hold');h.addEventListener('mousedown',()=>t0=Date.now());h.addEventListener('mouseup',()=>{document.title='held:'+(Date.now()-t0);});</script>`,
  '/modal.html': `<!doctype html><title>modal</title><body style="font:16px sans-serif"><p>Main page text</p><button id=bg style="position:absolute;top:45%;left:45%" onclick="document.title='bg-clicked'">Behind</button>
    <div id=cookie style="position:fixed;bottom:0;left:0;right:0;background:#222;color:#fff;padding:10px">We use cookies to improve things. <button onclick="window.choice='accept';this.parentNode.remove()">Accept all</button> <button onclick="window.choice='reject';this.parentNode.remove()">Reject all</button></div>
    <div id=modal role=dialog aria-modal=true style="position:fixed;top:20%;left:20%;width:60%;height:50%;background:#fff;border:2px solid #000;z-index:10">Sign up for our newsletter! <button onclick="document.getElementById('modal').remove()">Not now</button> <button onclick="window.bought=1">Buy now</button></div></body>`,
  '/form.html': `<!doctype html><title>form page</title><input id=name value="Seyi"><input type=checkbox id=agree checked><div id=status>Order 42 confirmed</div>`,
  '/big.html': `<!doctype html><title>big</title><div id=root></div><script>const R=document.getElementById('root');let h='';for(let i=0;i<4000;i++)h+='<div class=row><span>Row '+i+'</span><div><p>Some text '+i+'</p><a href="#r'+i+'">link '+i+'</a></div></div>';R.innerHTML=h+'<button style="background:#2a2;color:#fff">Pay now</button>';</script>`,
  '/hang.html': `<!doctype html><title>hang</title><div id=n>0</div><iframe src="http://localhost:8899/busy.html" width=200 height=100></iframe><script>let i=0;setInterval(()=>{document.getElementById('n').textContent=String(++i)},700);</script>`,
  '/busy.html': `<!doctype html><title>busy</title><p>ad</p><script>setTimeout(()=>{const e=Date.now()+600000;while(Date.now()<e){}},300);</script>`,
  '/consent.html': `<!doctype html><title>news</title><p>Top story</p><iframe id=cmp src="http://localhost:8899/cmp.html" style="position:fixed;bottom:0;left:0;width:100%;height:220px;border:0"></iframe>`,
  '/cmp.html': `<!doctype html><body style="margin:0;background:#052962;color:#fff;font:14px sans-serif"><p>It's your choice. We use cookies and similar technologies. Are you happy to accept cookies?</p><button onclick="parent.postMessage('accepted','*');document.body.innerHTML='ok'">Yes, I accept</button> <button onclick="parent.postMessage('rejected','*');document.body.innerHTML='ok'">No, thank you</button> <button>Manage cookies</button></body>`,
  '/chirp.html': `<!doctype html><title>chirp</title><nav><a href="#" onclick="window.hit='link';return false">chirp</a> <a href="#">talk</a></nav><textarea id=t></textarea><button onclick="window.hit='button'" style="background-image:linear-gradient(90deg,rgb(255,120,90),rgb(255,200,80));color:#000;border:0;padding:8px 16px">Chirp</button>`,
  '/dnd.html': `<!doctype html><title>dnd</title><style>.col{display:inline-block;width:120px;height:120px;border:2px solid #333;margin:10px;text-align:center;font:16px sans-serif}</style>
    <div id=a class=col draggable=true><header>A</header></div><div id=b class=col draggable=true><header>B</header></div><div id=nodrop class=col>No drops</div>
    <div id=box style="position:absolute;left:20px;top:220px;width:50px;height:50px;background:#c33"></div>
    <script>let src=null;for(const c of document.querySelectorAll('[draggable]')){c.addEventListener('dragstart',e=>{src=c;e.dataTransfer.setData('text/plain',c.id);});
      c.addEventListener('dragover',e=>e.preventDefault());c.addEventListener('drop',e=>{e.preventDefault();if(src&&src!==c&&e.dataTransfer.getData('text/plain')===src.id){const t=src.innerHTML;src.innerHTML=c.innerHTML;c.innerHTML=t;}});}
      const bx=document.getElementById('box');let d=null;bx.addEventListener('mousedown',e=>{d={x:e.clientX-bx.offsetLeft,y:e.clientY-bx.offsetTop};});
      addEventListener('mousemove',e=>{if(d){bx.style.left=(e.clientX-d.x)+'px';bx.style.top=(e.clientY-d.y)+'px';}});addEventListener('mouseup',()=>d=null);</script>`,
  '/forever.html': `<!doctype html><title>Clock 10:55</title><p>a page that never stops loading</p><img src="/never">`,
  '/spa.html': `<!doctype html><title>spa</title><div id=app><h2>Sign up</h2><input id=em value="a@b.c"><button id=go onclick="document.getElementById('go').textContent='…';fetch('/slow-api').then(r=>r.text()).then(t=>{document.getElementById('app').innerHTML='<h2>Enter the confirmation code</h2><input id=code placeholder=Code>';})">Submit</button></div>`,
  '/canvas.html': `<!doctype html><title>canvas</title><canvas id=c width=600 height=200></canvas><script>const g=document.getElementById('c').getContext('2d');g.font='30px sans-serif';g.fillText('Export video',40,80);</script>`
};
const srv = http.createServer((req, res) => { if (req.url.startsWith('/slow-api')) return setTimeout(() => { res.writeHead(200); res.end('ok'); }, 2500); if (req.url.startsWith('/never')) return; const b = PAGES[req.url.split('?')[0]]; res.writeHead(b ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(b || 'nf'); }).listen(8899, '127.0.0.1');
const U = p => 'http://127.0.0.1:8899' + p;

let TAB = null, sid = null;
async function call(name, args = {}) {
  const c = agent.getConfig();
  const r = await fetch(`http://127.0.0.1:${c.port}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + c.token, ...(sid ? { 'mcp-session-id': sid } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: Math.random(), method: 'tools/call', params: { name, arguments: TAB && !('tab' in args) ? { ...args, tab: TAB } : args } }) });
  sid = r.headers.get('mcp-session-id') || sid;
  const j = await r.json(); const res = j.result || {}; const t = (res.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
  let data = null; try { data = JSON.parse(t); } catch {}
  return { err: !!res.isError, t, data };
}
const pageJs = async code => { const t = (await call('run_js', { code })).t; try { const v = JSON.parse(t); return typeof v === 'string' ? v : String(v); } catch { return t; } };

app.whenReady().then(async () => {
  await sleep(6000);
  agent.setConfig({ mode: 'auto', ...(process.env.MN_TEST_PORT ? { port: +process.env.MN_TEST_PORT } : {}) });
  const c = agent.getConfig();
  await fetch(`http://127.0.0.1:${c.port}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + c.token }, body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'tools-test' } } }) }).then(r => { sid = r.headers.get('mcp-session-id'); });
  try {
    const o = await call('open_tab', { url: U('/scroll.html') }); TAB = o.data.opened;
    const tl = await fetch(`http://127.0.0.1:${c.port}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + c.token }, body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }) }).then(r => r.json());
    const names = tl.result.tools.map(t => t.name);
    ok('new tools listed (find, assert, recover, read_screen)', ['find', 'assert', 'recover', 'read_screen'].every(n => names.includes(n)), names.join(','));

    console.log('— scroll');
    let r = await call('scroll', { direction: 'down' });
    ok('page that does not scroll → scrolls the inner list instead', r.data && r.data.moved && /panel div#list/.test(r.data.what), r.t);
    r = await call('scroll', { until: 'Item 150' });
    ok('scroll-until finds "Item 150" in a list that loads more as you scroll', r.data && r.data.found === true, r.t);
    ok('...and it is really on screen', /true/.test(await pageJs(`return (() => { const e=[...document.querySelectorAll('#list div')].find(d=>d.textContent==='Item 150'); const r=e.getBoundingClientRect(), L=document.getElementById('list').getBoundingClientRect(); return r.top>=L.top-1 && r.bottom<=L.bottom+1; })()`)));
    r = await call('scroll', { until: 'Item 999', max_steps: 40 });
    ok('scroll-until stops at the end when the text never comes', r.data && r.data.found === false && /end/.test(r.data.reason), r.t);
    r = await call('scroll', { direction: 'right', within: '#car' });
    ok('sideways inside a carousel', r.data && r.data.moved && /car/.test(r.data.what), r.t);
    r = await call('scroll', { direction: 'right', within: 'Card 1', until: 'Card 25' });
    ok('scroll-until sideways ("Card 25")', r.data && r.data.found, r.t);
    r = await call('scroll', { direction: 'down', within: '#wheel', wheel: true, amount: 240 });
    const wv = await pageJs(`return document.getElementById('wheel').textContent`);
    ok('real mouse wheel inside a custom-scrolling box (down = positive)', /wheel:\d+/.test(wv) && +wv.split(':')[1] > 0, wv);

    console.log('— drag');
    await call('navigate', { url: U('/dnd.html') });
    r = await call('drag', { selector: '#a', to_selector: '#b' });
    ok('drag-and-drop of the page\'s own kind (draggable="true") swaps the two boxes', /"B"/.test(await pageJs(`return JSON.stringify(document.querySelector('#a header').textContent)`)) && r.data && r.data.dropped === true, r.t);
    r = await call('drag', { selector: '#b', to_selector: '#nodrop' });
    ok('...and says so when the place does not take the drop', r.data && r.data.dropped === false, r.t);
    const b0 = await pageJs(`return document.getElementById('box').offsetLeft`);
    r = await call('drag', { selector: '#box', dx: 120, dy: 0 });
    ok('a mouse-made drag (a box that follows the mouse) still moves with the real mouse', +(await pageJs(`return document.getElementById('box').offsetLeft`)) - +b0 >= 100 && !/drag-and-drop events/.test(r.t), r.t);

    console.log('— a form sent with fetch (like Instagram Submit): the next look shows the new screen');
    await call('navigate', { url: U('/spa.html') });
    r = await call('click', { selector: '#go' });
    const after = (await call('snapshot', {})).t;
    ok('right after the click, the snapshot shows the NEW screen (the AI waited for the site\'s answer)', /confirmation code/.test(after) && !/Sign up/.test(after), after.slice(0, 300));
    await call('navigate', { url: U('/spa.html') });
    await pageJs(`document.getElementById('go').click(); return 1`);
    r = await call('wait_for', { settled: true, timeout: 15000 });
    ok('"page settled" waits for a request still waiting for its answer', /confirmation code/.test(await pageJs(`return document.body.innerText`)), r.t);

    console.log('— pictures never hang (live: open_tab held 230 s by a mission evidence picture of a background tab)');
    { const cap = require('./agent')._capture; const t0 = Date.now();
      const r = await cap({ capturePage: () => new Promise(() => {}) }, null, 1500).then(() => 'resolved', e => e.code);
      ok('a picture that never comes gives up after its time limit', r === 'capture_timeout' && Date.now() - t0 < 3000, r + ' ' + (Date.now() - t0) + 'ms'); }

    { const ms = await call('mission_start', { goal: 'open a page that never stops loading', success_criteria: ['it opened'] });
      const t0 = Date.now(); const o = await call('open_tab', { url: U('/forever.html'), background: true }); const took = Date.now() - t0;
      ok('during a mission, open_tab of a background page that never stops loading comes back (no hang)', !o.err && /"opened"/.test(o.t) && took < 30000, took + 'ms ' + o.t.slice(0, 120));
      const tabId = (o.t.match(/"opened":\s*(\d+)/) || [])[1]; if (tabId) await call('close_tab', { tab: +tabId });
      await call('mission_finish', { summary: 'done', gave_up: true }); }

    console.log('— wait_for');
    await call('navigate', { url: U('/wait.html') });
    let t0 = Date.now(); r = await call('wait_for', { selector: '.spinner', gone: true, timeout: 5000 });
    ok('wait until the spinner is gone', !r.err && r.t === 'gone' && Date.now() - t0 > 600, r.t);
    await call('navigate', { url: U('/wait.html') });
    t0 = Date.now(); r = await call('wait_for', { settled: true, timeout: 6000 });
    ok('wait until settled (loading done, spinner gone)', !r.err && r.data && r.data.settled && Date.now() - t0 > 1000, r.t + ' ' + (Date.now() - t0) + 'ms');
    await call('navigate', { url: U('/wait.html') });
    r = await call('wait_for', { selector: '#counter', changed: true, timeout: 4000 });
    ok('wait until a number changes', !r.err && r.data && r.data.changed && r.data.now === '1', r.t);
    await call('navigate', { url: U('/wait.html') });
    t0 = Date.now(); r = await call('wait_for', { selector: '#mover', stable: true, timeout: 6000 });
    const left = await pageJs(`return document.getElementById('mover').style.left`);
    ok('wait until a moving box stops', !r.err && left === '300px', r.t + ' left=' + left + ' after ' + (Date.now() - t0) + 'ms');
    r = await call('wait_for', { text: 'Loaded!' });
    ok('plain wait for text still works', r.t === 'found', r.t);
    r = await call('wait_for', { text: 'Never here', timeout: 800 });
    ok('timeout reported as error', r.err && /Timed out/.test(r.t), r.t);

    await call('navigate', { url: U('/hang.html') }); await sleep(1500);
    t0 = Date.now(); r = await call('wait_for', { selector: '#n', changed: true, timeout: 4000 });
    ok(`a frozen embedded frame does not hang wait_for (${Date.now() - t0} ms)`, !r.err && r.data && r.data.changed && Date.now() - t0 < 15000, r.t);
    t0 = Date.now(); r = await call('assert', { text: 'never-there', timeout: 1000 });
    ok(`...nor assert (${Date.now() - t0} ms)`, r.err && Date.now() - t0 < 15000, r.t);
    t0 = Date.now(); r = await call('find', { describe: 'number' });
    ok(`...nor find (${Date.now() - t0} ms)`, !r.err && Date.now() - t0 < 20000, r.t);

    console.log('— find & click by description');
    await call('navigate', { url: U('/find.html') });
    r = await call('find', { describe: 'blue Continue button at the bottom' });
    const top = r.data && r.data.matches[0];
    ok('find: picks the blue bottom Continue (not the gray top one)', top && top.color === 'blue' && /continue/i.test(top.text), r.t);
    await call('click', { ref: top.ref });
    ok('click on the found ref hits it', (await pageJs('return document.title')) === 'blue-bottom');
    r = await call('click', { describe: 'gray Continue at the top' });
    ok('click describe: gray top Continue', (await pageJs('return document.title')) === 'gray-top', r.t);
    r = await call('find', { describe: 'search field' });
    ok('find a field by kind', r.data && r.data.matches[0] && r.data.matches[0].kind === 'field' && /search products/i.test(r.data.matches[0].text), r.t);
    r = await call('click', { describe: 'red delete icon top right' });
    ok('click an icon by colour + label + position', (await pageJs('return document.title')) === 'deleted', r.t);
    r = await call('find', { describe: '"Help center" link' });
    ok('quoted exact text + kind', r.data && r.data.matches[0].kind === 'link' && r.data.matches[0].text === 'help center', r.t);
    r = await call('find', { describe: 'search field at the bottom right' });
    ok('a position word alone does not make a match', r.data && r.data.matches.every(m => m.kind === 'field'), r.t);
    r = await call('find', { describe: 'zebra unicorn spaceship' });
    ok('nothing fits → empty list, no crash', !r.err && r.data && r.data.matches.length === 0, r.t);

    await call('navigate', { url: U('/big.html') });
    t0 = Date.now(); r = await call('find', { describe: 'green Pay now button' });
    const bigMs = Date.now() - t0;
    ok(`find on a page with ~20,000 elements is quick (${bigMs} ms)`, bigMs < 3000 && r.data && r.data.matches[0] && r.data.matches[0].text === 'pay now', r.t);
    t0 = Date.now(); r = await call('find', { describe: 'link 3999' });
    const t1 = Date.now(); const rr = await call('recover', {}); ok(`recover on the big page is quick (${Date.now() - t1} ms)`, !rr.err && Date.now() - t1 < 4000, rr.t);
    ok(`find by words on the big page (${t1 - t0} ms)`, t1 - t0 < 3000 && r.data && r.data.matches[0].text === 'link 3999', r.t);

    console.log('— click: long-press, triple, offset');
    await call('navigate', { url: U('/press.html') });
    await call('click', { selector: '#hold', hold_ms: 700 });
    const held = await pageJs('return document.title');
    ok('long-press holds the button ~700 ms', /^held:(\d+)$/.test(held) && +held.split(':')[1] >= 650, held);
    await call('click', { selector: '#para', triple: true });
    const sel = await pageJs('return String(getSelection())');
    ok('triple-click selects the whole line', /quick brown fox jumps over the lazy dog/.test(sel), sel);
    await call('click', { text: 'Price:', dx: 50 });
    ok('click just to the right of a label (dx)', (await pageJs('return document.title')) === 'offset-hit');

    console.log('— assert');
    await call('navigate', { url: U('/form.html') });
    r = await call('assert', { text: 'confirmed', url_contains: 'form.html', title_contains: 'form page' });
    ok('assert pass', !r.err && /^PASS/.test(r.t), r.t);
    r = await call('assert', { selector: '#name', value: 'Seyi' });
    ok('assert field value', !r.err, r.t);
    r = await call('assert', { selector: '#agree', checked: true });
    ok('assert checkbox ticked', !r.err, r.t);
    r = await call('assert', { absent: 'confirmed' });
    ok('assert fails with the reason', r.err && /CHECK FAILED/.test(r.t) && /not on the page/.test(r.t), r.t);
    await pageJs(`setTimeout(()=>{document.getElementById('status').textContent='Shipped'},700); return 1`);
    r = await call('assert', { text: 'Shipped', timeout: 3000 });
    ok('assert with timeout waits for it', !r.err, r.t);

    console.log('— recover');
    await call('navigate', { url: U('/modal.html') });
    r = await call('click', { selector: '#bg' });
    ok('a pop-up is in the way at first (warned, or healed by itself)', /covering|first try failed/.test(r.t) || (await pageJs('return document.title')) !== 'bg-clicked', r.t);
    r = await call('recover', {});
    const st = await pageJs(`return JSON.stringify({ modal: !!document.getElementById('modal'), cookie: !!document.getElementById('cookie'), choice: window.choice || null, bought: !!window.bought })`);
    ok('recover closes the pop-up and answers the cookie banner with "Reject all"', st === '{"modal":false,"cookie":false,"choice":"reject","bought":false}', st + ' | ' + r.t);
    await call('click', { selector: '#bg' });
    ok('now the page behind can be clicked', (await pageJs('return document.title')) === 'bg-clicked');

    await call('navigate', { url: U('/consent.html') }); await sleep(800);
    await pageJs(`window.answer = null; addEventListener('message', e => { window.answer = e.data; }); return 1`);
    r = await call('recover', {});
    await sleep(300);
    ok('recover answers a consent pop-up inside its own frame with "No, thank you"', (await pageJs('return window.answer')) === 'rejected', r.t);

    console.log('— read_screen (OCR, with a stand-in for Windows OCR)');
    await call('navigate', { url: U('/canvas.html') });
    let seenW = 0;
    require('./ocr').setRunner(async png => { const { nativeImage } = require('electron'); seenW = nativeImage.createFromBuffer(png).getSize().width;
      const k = seenW / 600; return { lines: [{ t: 'Export video', w: [{ t: 'Export', x: Math.round(40 * k), y: Math.round(55 * k), w: Math.round(95 * k), h: Math.round(30 * k) }, { t: 'video', x: Math.round(145 * k), y: Math.round(55 * k), w: Math.round(70 * k), h: Math.round(30 * k) }] }] }; });
    r = await call('read_screen', { find: 'export' });
    ok('read_screen (whole tab) finds canvas text', r.data && r.data.matches && r.data.matches[0].line === 'Export video', r.t);
    r = await call('read_screen', { selector: '#c', find: 'export' });
    const m = r.data && r.data.matches && r.data.matches[0];
    ok('read_screen of the canvas gives a click point', m && m.line === 'Export video' && Array.isArray(m.click_at), r.t);
    if (m) { const inside = await pageJs(`return (() => { const b = document.getElementById('c').getBoundingClientRect(); return ${m.click_at[0]} > b.left + 40 && ${m.click_at[0]} < b.left + 140 && ${m.click_at[1]} > b.top + 50 && ${m.click_at[1]} < b.top + 90; })()`); ok('click point lands on the word "Export" in the canvas', inside === 'true', JSON.stringify(m.click_at)); }
    r = await call('read_screen', { selector: '#c' });
    ok('read_screen of one element', /Export video/.test(r.t) && seenW >= 1000, r.t + ' w=' + seenW);
    console.log('— picking the right thing by its name');
    await call('navigate', { url: U('/chirp.html') });
    r = await call('click', { text: 'Chirp' });
    ok('click "Chirp" presses the Chirp button, not the "chirp" menu link', (await pageJs('return window.hit')) === 'button', r.t);
    r = await call('find', { describe: 'orange Chirp button' });
    ok('a gradient button is described by its colour (orange), not the page behind it', r.data && r.data.matches[0] && r.data.matches[0].kind === 'button' && /orange|red|yellow/.test(r.data.matches[0].color), r.t);
  } catch (e) { console.log('ERROR', e.stack); fail++; }
  console.log(`\n${pass} passed, ${fail} failed`);
  srv.close(); app.exit(fail ? 1 : 0);
});
