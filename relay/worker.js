// MiniNet permanent link — a tiny Cloudflare Worker that sits between AI apps (Claude, ChatGPT, Codex…)
// and the MiniNet Browser on the owner's laptop.
//
// The laptop dials OUT to this Worker and keeps one WebSocket open. AI apps call the Worker's fixed address.
// Because the Worker is always up, an AI app never sees a dead link: when the laptop is asleep or MiniNet is
// closed, the Worker itself answers (same tools, each one replying "MiniNet is offline right now"), and the
// moment the laptop is back every call goes through again. Nothing to reconnect, nothing to re-add.
//
// Secrets: RELAY_KEY (set with `wrangler secret put RELAY_KEY`) is what the laptop uses to prove it is the
// laptop. The AI links keep their own keys; the Worker only stores SHA-256 fingerprints of them so it can
// still refuse wrong links while the laptop is offline.
import { DurableObject } from 'cloudflare:workers';

const CHUNK = 256 * 1024;            // WebSocket messages are split into pieces this big
const CALL_TIMEOUT = 330 * 1000;     // longest tool call we wait for (wait_for_events can take 5 min)
const LEVELS = ['read', 'browser', 'business', 'full'];
const OFFLINE = 'MiniNet Browser is offline right now — the laptop is asleep or off, or MiniNet is closed. ' +
  'Nothing is wrong with the link: it will work again by itself as soon as the laptop is back online. ' +
  'Tell the owner, or try again later.';

const enc = new TextEncoder();
async function sha(s) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(String(s)));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function sameSecret(a, b) {
  a = String(a || ''); b = String(b || '');
  if (!a || !b || a.length !== b.length) return false;
  let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}
const json = (code, body, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { status: code, headers: { 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json', ...headers } });

export default {
  async fetch(req, env) {
    const hub = env.HUB.get(env.HUB.idFromName('main'));
    return hub.fetch(req);
  }
};

export class Hub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.pending = new Map();   // request id -> { ok, timer }
    this.parts = new Map();     // "kind:id" -> { n, got, pieces[] }
    this.seq = 0;
    // keep-alive pings are answered without waking this object up
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  laptop() { const all = this.ctx.getWebSockets('laptop'); return all.length ? all[all.length - 1] : null; }

  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/laptop') return this.acceptLaptop(req);
    if (url.pathname.startsWith('/.well-known/')) return json(404, { error: 'Not found' });   // a key link, not OAuth
    if (url.pathname === '/' && req.method === 'GET') {
      const on = !!this.laptop(); const seen = await this.ctx.storage.get('seen');
      return json(200, { name: 'MiniNet Browser permanent link', laptop: on ? 'online' : 'offline', last_seen: seen ? new Date(seen).toISOString() : null });
    }
    // the AI link key travels as /t/<key>/..., a Bearer header, or ?token=
    let path = url.pathname, token = '';
    const tm = path.match(/^\/t\/([A-Za-z0-9]+)(\/.*)?$/);
    if (tm) { token = tm[1]; path = tm[2] || '/mcp'; }
    const h = req.headers.get('authorization') || '';
    if (!token && h.startsWith('Bearer ')) token = h.slice(7);
    if (!token) token = url.searchParams.get('token') || req.headers.get('x-mininet-token') || '';

    const body = req.method === 'GET' || req.method === 'HEAD' ? '' : await req.text();
    const ws = this.laptop();
    if (ws) {
      try { return await this.forward(ws, req, url, body); }
      catch (e) { if (e.message !== 'offline') return json(502, { error: e.message }); }   // fall through: laptop just went away
    }
    return this.offline(req, path, token, body);
  }

  // ---------- the laptop side ----------
  async acceptLaptop(req) {
    if (req.headers.get('Upgrade') !== 'websocket') return json(426, { error: 'WebSocket expected' });
    const key = (req.headers.get('authorization') || '').replace(/^Bearer /, '') || new URL(req.url).searchParams.get('key');
    if (!this.env.RELAY_KEY) return json(500, { error: 'RELAY_KEY is not set on this Worker' });
    if (!sameSecret(key, this.env.RELAY_KEY)) return json(401, { error: 'Wrong laptop key' });
    for (const old of this.ctx.getWebSockets('laptop')) { try { old.close(4000, 'replaced by a newer connection'); } catch {} }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], ['laptop']);
    await this.ctx.storage.put('seen', Date.now());
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string') return;
    let m; try { m = JSON.parse(raw); } catch { return; }
    const whole = this.collect(m); if (whole == null) return;
    if (m.t === 'hello') return this.saveHello(whole);
    if (m.t === 'res') {
      const p = this.pending.get(m.id); if (!p) return;
      this.pending.delete(m.id); clearTimeout(p.timer); p.ok(whole);
    }
  }
  async webSocketClose(ws, code) { this.dropAll(ws); try { ws.close(code === 1005 ? 1000 : code, 'bye'); } catch {} await this.ctx.storage.put('seen', Date.now()); }
  async webSocketError(ws) { this.dropAll(ws); }
  // calls that were waiting on a connection that just ended get the "offline" answer
  dropAll(ws) { for (const [id, p] of this.pending) if (p.ws === ws) { clearTimeout(p.timer); p.fail(new Error('offline')); this.pending.delete(id); } }

  // pieces of one message arrive in order; returns the parsed whole when the last piece is in
  collect(m) {
    if (!m.n || m.n === 1) { try { return JSON.parse(m.d); } catch { return null; } }
    const k = m.t + ':' + m.id; let e = this.parts.get(k);
    if (!e) { e = { n: m.n, got: 0, pieces: new Array(m.n) }; this.parts.set(k, e); }
    if (e.pieces[m.i] === undefined) { e.pieces[m.i] = m.d; e.got++; }
    if (e.got < e.n) return null;
    this.parts.delete(k);
    try { return JSON.parse(e.pieces.join('')); } catch { return null; }
  }
  send(ws, t, id, obj) {
    const s = JSON.stringify(obj), n = Math.max(1, Math.ceil(s.length / CHUNK));
    for (let i = 0; i < n; i++) ws.send(JSON.stringify({ t, id, i, n, d: s.slice(i * CHUNK, (i + 1) * CHUNK) }));
  }

  // the laptop tells us which link keys are valid and what tools each access level sees,
  // so we can answer for it while it is away
  async saveHello(h) {
    const auth = {}; for (const a of h.auth || []) if (a && a.h && LEVELS.includes(a.level)) auth[a.h] = a.level;
    await this.ctx.storage.put('auth', auth);
    await this.ctx.storage.put('server', h.server || {});
    for (const lv of LEVELS) if (h.tools && Array.isArray(h.tools[lv])) await this.ctx.storage.put('tools:' + lv, h.tools[lv]);
    await this.ctx.storage.put('seen', Date.now());
  }

  forward(ws, req, url, body) {
    const id = ++this.seq + '-' + Date.now();
    const headers = {};
    for (const k of ['authorization', 'content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'x-mininet-token', 'user-agent'])
      { const v = req.headers.get(k); if (v) headers[k] = v; }
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => { this.pending.delete(id); fail(new Error('MiniNet took too long to answer')); }, CALL_TIMEOUT);
      this.pending.set(id, { ws, timer, fail, ok: r => {
        const out = {}; for (const [k, v] of Object.entries(r.headers || {})) if (/^(content-type|mcp-session-id|allow)$/i.test(k)) out[k] = v;
        ok(new Response(r.status === 202 || r.status === 204 ? null : (r.body || ''), { status: r.status || 200, headers: out }));
      } });
      try { this.send(ws, 'req', id, { method: req.method, path: url.pathname + url.search, headers, body }); }
      catch { clearTimeout(timer); this.pending.delete(id); fail(new Error('offline')); }
    });
  }

  // ---------- answering while the laptop is away ----------
  async offline(req, path, token, body) {
    const auth = (await this.ctx.storage.get('auth')) || null;
    let level = 'full';
    if (auth && Object.keys(auth).length) {
      if (!token) return json(401, { error: 'Missing key. Use the link from MiniNet → AI control.' });
      level = auth[await sha(token)];
      if (!level) return json(401, { error: 'Wrong key. Use the link from MiniNet → AI control.' });
    }
    if (path !== '/mcp' && path !== '/mcp/') return json(503, { error: OFFLINE });
    if (req.method === 'GET') return json(405, { error: 'Use POST' }, { Allow: 'POST' });
    if (req.method === 'DELETE') return json(200, {});
    let msg; try { msg = JSON.parse(body); } catch { return json(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    const server = (await this.ctx.storage.get('server')) || {};
    const tools = (await this.ctx.storage.get('tools:' + level)) || [];
    const many = Array.isArray(msg), list = many ? msg : [msg], out = [];
    let sid = req.headers.get('mcp-session-id');
    for (const m of list) {
      const { id, method, params = {} } = m || {};
      const ok = result => out.push({ jsonrpc: '2.0', id, result });
      if (method === 'initialize') {
        sid = sid || crypto.randomUUID();
        ok({ protocolVersion: params.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: false } },
          serverInfo: server.serverInfo || { name: 'mininet-browser', title: 'MiniNet Browser', version: 'relay' },
          instructions: (server.instructions || '') + '\n\nNote: MiniNet is offline at the moment (laptop asleep or app closed); tools will answer once it is back.' });
      } else if (method && method.startsWith('notifications/')) { /* nothing to answer */ }
      else if (method === 'ping') ok({});
      else if (method === 'tools/list') ok({ tools });
      else if (method === 'tools/call') ok({ content: [{ type: 'text', text: OFFLINE }], isError: true });
      else if (method === 'resources/list') ok({ resources: [] });
      else if (method === 'prompts/list') ok({ prompts: [] });
      else if (id !== undefined) out.push({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } });
    }
    const hdr = sid ? { 'Mcp-Session-Id': sid } : {};
    if (!out.length) return new Response(null, { status: 202, headers: hdr });
    return json(200, many ? out : out[0], hdr);
  }
}
