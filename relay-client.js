// MiniNet permanent link — laptop side.
// Keeps one WebSocket open to the owner's Cloudflare Worker (relay/worker.js) and passes every request that
// arrives there to MiniNet's own local agent server (127.0.0.1:<port>), exactly as if the AI app had called it
// directly. Reconnects by itself after sleep, Wi-Fi drops or a Worker restart; a ping every 20 s notices a
// silently dead connection within a minute.
const http = require('http');
const WebSocket = require('ws');

const CHUNK = 256 * 1024;
const BACKOFF = [1, 2, 4, 8, 15, 30];   // seconds between reconnect tries (stays at 30)

class Relay {
  constructor({ url, key, port, hello, log = () => {}, onState = () => {} }) {
    this.url = String(url).replace(/\/+$/, ''); this.key = key; this.port = port;
    this.hello = hello; this.log = log; this.onState = onState;
    this.ws = null; this.state = 'off'; this.tries = 0; this.parts = new Map(); this.stopped = true;
  }
  start() { this.stopped = false; this.connect(); }
  stop() {
    this.stopped = true; clearTimeout(this.retryT); clearInterval(this.pingT); clearInterval(this.helloT);
    if (this.ws) { try { this.ws.terminate(); } catch {} this.ws = null; }
    this.set('off');
  }
  // the list of valid links or tools changed: tell the Worker now (sends only if something differs)
  refresh() { if (this.state === 'on') this.sendHello(false); }
  // call after waking from sleep or when the network comes back: don't wait for the ping to notice
  kick() { if (this.stopped) return; if (this.state !== 'on') { clearTimeout(this.retryT); this.tries = 0; this.connect(); } else this.ping(true); }
  set(s, err) { if (this.state === s && !err) return; this.state = s; this.onState(s, err || null); }

  connect() {
    if (this.stopped) return;
    if (this.ws) { try { this.ws.terminate(); } catch {} this.ws = null; }
    this.set('connecting');
    const ws = new WebSocket(this.url.replace(/^http/, 'ws') + '/laptop', { headers: { Authorization: 'Bearer ' + this.key }, handshakeTimeout: 15000, perMessageDeflate: false });
    this.ws = ws;
    ws.on('open', () => {
      if (this.ws !== ws) return;
      this.tries = 0; this.lastPong = Date.now(); this.set('on'); this.log('relay online ' + this.url);
      this.sendHello(true);
      clearInterval(this.pingT); this.pingT = setInterval(() => this.ping(), 20000);
      clearInterval(this.helloT); this.helloT = setInterval(() => this.sendHello(false), 5 * 60000);
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const s = data.toString();
      if (s === 'pong') { this.lastPong = Date.now(); return; }
      let m; try { m = JSON.parse(s); } catch { return; }
      const whole = this.collect(m); if (whole == null || m.t !== 'req') return;
      this.handle(m.id, whole);
    });
    ws.on('unexpected-response', (req, res) => {
      let b = ''; res.on('data', d => b += d); res.on('end', () => {
        let msg = 'HTTP ' + res.statusCode; try { msg = JSON.parse(b).error || msg; } catch {}
        this.lastError = res.statusCode === 401 ? 'The Worker refused this laptop (wrong laptop key) — run the setup again.' : 'Could not reach the link: ' + msg;
      });
    });
    ws.on('error', e => { this.lastError = this.lastError || e.message; });
    ws.on('close', (code, reason) => {
      if (this.ws !== ws) return;
      this.ws = null; clearInterval(this.pingT); clearInterval(this.helloT);
      if (this.stopped) return;
      const why = this.lastError || ('closed ' + code + (reason && reason.length ? ' ' + reason : '')); this.lastError = null;
      this.log('relay down: ' + why);
      this.set('connecting', why);
      const wait = BACKOFF[Math.min(this.tries++, BACKOFF.length - 1)];
      clearTimeout(this.retryT); this.retryT = setTimeout(() => this.connect(), wait * 1000);
    });
  }
  ping(now) {
    const ws = this.ws; if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (Date.now() - this.lastPong > 60000) { this.log('relay: no answer for 60 s — reconnecting'); try { ws.terminate(); } catch {} return; }
    try { ws.send('ping'); } catch {}
    if (now) this.lastPong = Math.min(this.lastPong, Date.now() - 45000);   // demand a pong within ~15 s
  }
  sendHello(force) {
    let h; try { h = this.hello(); } catch (e) { this.log('relay hello failed: ' + e.message); return; }
    const s = JSON.stringify(h);
    if (!force && s === this.lastHello) return;
    this.lastHello = s; this.send('hello', 'h' + Date.now(), h);
  }
  send(t, id, obj) {
    const ws = this.ws; if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    const s = JSON.stringify(obj), n = Math.max(1, Math.ceil(s.length / CHUNK));
    for (let i = 0; i < n; i++) ws.send(JSON.stringify({ t, id, i, n, d: s.slice(i * CHUNK, (i + 1) * CHUNK) }));
    return true;
  }
  collect(m) {
    if (!m.n || m.n === 1) { try { return JSON.parse(m.d); } catch { return null; } }
    const k = m.t + ':' + m.id; let e = this.parts.get(k);
    if (!e) { e = { n: m.n, got: 0, pieces: new Array(m.n) }; this.parts.set(k, e); }
    if (e.pieces[m.i] === undefined) { e.pieces[m.i] = m.d; e.got++; }
    if (e.got < e.n) return null;
    this.parts.delete(k);
    try { return JSON.parse(e.pieces.join('')); } catch { return null; }
  }
  // pass one request to MiniNet's local server and send the answer back
  handle(id, r) {
    const port = typeof this.port === 'function' ? this.port() : this.port;
    const headers = Object.assign({}, r.headers || {}, { host: '127.0.0.1:' + port });
    delete headers.origin;
    headers['x-forwarded-for'] = 'mininet-relay';   // came from the internet: this-computer-only actions stay refused
    const body = r.body || '';
    if (body) headers['content-length'] = Buffer.byteLength(body);
    const req = http.request({ host: '127.0.0.1', port, method: r.method || 'POST', path: r.path || '/mcp', headers }, res => {
      const bufs = []; res.on('data', d => bufs.push(d));
      res.on('end', () => this.send('res', id, { status: res.statusCode, headers: { 'content-type': res.headers['content-type'], 'mcp-session-id': res.headers['mcp-session-id'], allow: res.headers.allow }, body: Buffer.concat(bufs).toString('utf8') }));
    });
    req.on('error', e => this.send('res', id, { status: 502, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: 'MiniNet did not answer: ' + e.message }) }));
    req.setTimeout(320000, () => req.destroy(new Error('timed out')));
    if (body) req.write(body);
    req.end();
  }
}
module.exports = { Relay };
