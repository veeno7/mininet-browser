// Which background requests (fetch / XHR) each tab still has waiting for an answer. A page that just sent a form with
// fetch ("Submit", "Continue") is not finished until the answer is back, even though nothing is "loading".
// Requests held open for long (live feeds, chat, long-polling) stop counting after LONG_MS.
const LONG_MS = 8000;
const inflight = new Map();   // webContents id -> Map(request id -> start time)
const lastStart = new Map();  // webContents id -> when its latest request started
function start(d) {
  if (d.webContentsId == null || !/^xhr$/i.test(d.resourceType || '')) return;
  if (!inflight.has(d.webContentsId)) inflight.set(d.webContentsId, new Map());
  inflight.get(d.webContentsId).set(d.id, Date.now()); lastStart.set(d.webContentsId, Date.now());
}
function end(d) { const m = d.webContentsId != null && inflight.get(d.webContentsId); if (m) { m.delete(d.id); if (!m.size) inflight.delete(d.webContentsId); } }
function busy(wcId, since = 0) {
  const m = inflight.get(wcId); if (!m) return 0;
  const now = Date.now(); let n = 0;
  for (const t of m.values()) if (now - t < LONG_MS && t >= since) n++;
  return n;
}
// wait until the requests started since `since` have their answers (at most maxMs), then a short calm moment
async function waitQuiet(wcId, since, maxMs = 6000) {
  const end = Date.now() + maxMs; const sleep = ms => new Promise(r => setTimeout(r, ms));
  // a page's request can start a moment after the click (a busy computer, a script that waits a tick): give it 400 ms
  const earliest = (since || Date.now()) + 400;
  await sleep(150);
  while (Date.now() < end) {
    if (Date.now() >= earliest && !busy(wcId, since) && Date.now() - (lastStart.get(wcId) || 0) > 250) { await sleep(120); if (!busy(wcId, since)) return true; }
    await sleep(100);
  }
  return false;
}
function install(ses) {
  ses.webRequest.onCompleted({ urls: ['http://*/*', 'https://*/*'] }, end);
  ses.webRequest.onErrorOccurred({ urls: ['http://*/*', 'https://*/*'] }, end);
}
module.exports = { start, end, busy, waitQuiet, install, lastStart: id => lastStart.get(id) || 0, _inflight: inflight };
