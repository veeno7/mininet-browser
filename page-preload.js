// Runs in every page frame (isolated from the page). Replaces the blocking alert/confirm/prompt
// pop-ups with MiniNet Browser's own: the owner answers them in the browser, or an AI working in the tab does.
const { contextBridge, ipcRenderer } = require('electron');
function ask(type, message, def) {
  try { return ipcRenderer.sendSync('mn-dialog', { type, message: String(message == null ? '' : message).slice(0, 2000), def: def == null ? '' : String(def), url: location.href }); }
  catch { return type === 'confirm' ? false : type === 'prompt' ? null : undefined; }
}
const patch = (a) => {
  const fix = (n, f) => { try { Object.defineProperty(window, n, { value: f, writable: true, configurable: true }); } catch {} };
  fix('alert', function alert(m) { a('alert', m); });
  fix('confirm', function confirm(m) { return !!a('confirm', m); });
  // FedCM ("Sign in with Google" without a pop-up) isn't available in this browser; hiding it makes sites use the normal pop-up sign-in
  try { delete window.IdentityCredential; } catch {}
  try { delete window.IdentityProvider; } catch {}
  fix('prompt', function prompt(m, d) { const r = a('prompt', m, d); return r == null ? null : String(r); });
};
// Google's sign-in pages check that the page is exactly as real Chrome makes it: a changed alert() or a missing
// sign-in feature makes Google answer "This browser or app may not be secure". Leave those pages untouched.
const GOOGLE_SIGNIN = /^(accounts\.google\.com|accounts\.youtube\.com|gds\.google\.com)$/i;
let untouched = false; try { untouched = GOOGLE_SIGNIN.test(location.hostname); } catch {}
if (!untouched) try {
  if (contextBridge.executeInMainWorld) contextBridge.executeInMainWorld({ func: patch, args: [ask] });
  else { contextBridge.exposeInMainWorld('__mnDialog', ask); require('electron').webFrame.executeJavaScript('(' + patch.toString() + ')(window.__mnDialog)'); }
} catch {}

// Google's "Choose an account" page: note WHICH account row the owner clicks (its email address, nothing typed), so
// MiniNet's Google window can go straight to that account instead of asking "Choose an account" again. The listener
// lives here, isolated from the page: Google's page itself is not changed in any way.
if (untouched && window === window.top) try {
  const picked = e => {
    try {
      const row = e.target && e.target.closest ? e.target.closest('[data-identifier]') : null;
      const id = row ? row.getAttribute('data-identifier') : '';
      if (id && /^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(id)) ipcRenderer.send('mn-google-picked', id);
    } catch {}
  };
  window.addEventListener('pointerdown', picked, true);
  window.addEventListener('click', picked, true);
  window.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') picked(e); }, true);
} catch {}

// Identity vault: when the owner signs in or signs up by typing a password themselves, offer to save it (the owner
// decides in MiniNet's own window). Runs here, isolated from the page; passwords MiniNet typed itself are skipped.
if (!untouched) try {
  let lastSent = '', lastUser = '';
  const capture = (scope) => {
    try {
      const root = scope && scope.querySelectorAll ? scope : document;
      const pw = [...root.querySelectorAll('input[type=password]')].filter(e => e.value);
      if (pw.some(e => e.hasAttribute('data-mn-vault'))) return;
      const user = [...root.querySelectorAll('input')].find(e => /^(email|text|tel)$/i.test(e.type || 'text') && e.value &&
        /user|email|login|phone|account|identifier|handle/i.test((e.name || '') + ' ' + (e.id || '') + ' ' + (e.autocomplete || '') + ' ' + (e.getAttribute('aria-label') || '') + ' ' + (e.placeholder || '')));
      if (!pw.length) {
        // a username-first sign-in (Google, Microsoft…): remember the username for the password step that follows
        if (user && !user.hasAttribute('data-mn-vault')) { const u = user.value; if (u && u !== lastUser) { lastUser = u; ipcRenderer.send('mn-capture', { username: u, userOnly: true }); } }
        return;
      }
      const password = pw[pw.length - 1].value, username = user ? user.value : '';
      const key = username + '\u0000' + password; if (key === lastSent) return; lastSent = key;
      ipcRenderer.send('mn-capture', { username, password, isNew: pw.length > 1 || /new-password/i.test(pw[0].autocomplete || '') });
    } catch {}
  };
  window.addEventListener('submit', e => capture(e.target), true);
  window.addEventListener('click', e => { const b = e.target && e.target.closest && e.target.closest('button, input[type=submit], [role=button]'); if (b && /sign|log|continue|next|submit|create|register|join|save/i.test(b.innerText || b.value || b.getAttribute('aria-label') || '')) capture(b.form || b.closest('form') || document); }, true);
  window.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target && e.target.type === 'password') capture(e.target.form || document); }, true);
} catch {}
