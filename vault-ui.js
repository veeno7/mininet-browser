/* MiniNet Browser — Passwords & identities (the owner's side of the identity vault, MAIS).
   Runs in the browser window after shell.js and ai.js. Everything here talks to the vault through window.app.vault,
   which only this window may use. AIs never see this panel or anything in it. */

PANELS.vault = { title: 'Passwords & identities', render: renderVault, wide: true };
(function addSideButton() {
  const acc = document.querySelector('#side [data-panel="accounts"]'); if (!acc) return;
  const b = document.createElement('button'); b.className = 'sb'; b.dataset.panel = 'vault'; b.title = 'Passwords & identities — sign-ins your AIs can use without seeing them';
  b.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16 7l3 3M14 9l2 2"/></svg>';
  b.onclick = () => togglePanel('vault'); acc.after(b);
})();
const V = (op, a) => window.app.vault(op, a);
const vaultErr = e => toast(String(e && e.message || e).replace(/^Error invoking remote method 'vault': (Error: )?/, ''));
// a small form card (Electron has no window.prompt): resolves with the typed values, or null on Cancel
let vaultFormSeq = 0;
function vaultForm(title, fields, note = '') {
  const id = 'vault-form-' + (++vaultFormSeq);
  return card(id, `<div class="hd"><img src="icon.png"><b>${esc(title)}</b></div>${note ? `<small>${note}</small>` : ''}
    ${fields.map(f => `<input class="inp" data-f="${f.id}" type="${f.type || 'text'}" placeholder="${esc(f.label)}" value="${esc(f.value || '')}" autocomplete="off">`).join('')}
    <div class="acts"><button class="btn sun" data-a="ok">OK</button><button class="btn" data-a="cancel">Cancel</button></div>`,
  (el, done) => {
    const vals = () => Object.fromEntries(fields.map(f => [f.id, el.querySelector(`[data-f="${f.id}"]`).value]));
    el.querySelector('[data-a=ok]').onclick = () => done(vals());
    el.querySelector('[data-a=cancel]').onclick = () => done(null);
    el.querySelectorAll('input').forEach(i => i.onkeydown = e => { if (e.key === 'Enter') done(vals()); });
    setTimeout(() => { const i = el.querySelector('input'); if (i) i.focus(); }, 30);
  });
}
async function askPin(why) {
  const st = await V('status'); if (!st.hasPin) return '';
  const r = await vaultForm(why, [{ id: 'pin', label: 'Your vault PIN', type: 'password' }]); if (!r) throw new Error('Cancelled'); return r.pin;
}
const AIUSE = { auto: 'AIs sign in by themselves', ask: 'AIs ask me first', off: 'Only me' };

async function renderVault(body) {
  body.className = '';
  body.innerHTML = '<small style="padding:14px;display:block">Opening the vault…</small>';
  let st; try { st = await V('status'); } catch (e) { body.innerHTML = `<div class="set"><small class="bad">${esc(e.message)}</small></div>`; return; }
  if (!st.setUp) return renderVaultSetup(body, st);
  if (st.locked) {
    body.innerHTML = `<div class="set"><b>🔒 The vault is locked</b><small>You turned on strong protection, so MiniNet asks for your passphrase once after it starts. Until then your AIs cannot sign in with saved passwords.</small>
      <input class="inp" id="vUnl" type="password" placeholder="Vault passphrase" autocomplete="off"><button class="btn sun wide" id="vUnlGo">Unlock</button></div>`;
    const go = async () => { try { await V('unlock', { passphrase: $('#vUnl').value }); toast('Vault unlocked'); renderVault(body); } catch (e) { $('#vUnl').value = ''; vaultErr(e); } };
    $('#vUnlGo').onclick = go; $('#vUnl').onkeydown = e => { if (e.key === 'Enter') go(); }; setTimeout(() => $('#vUnl').focus(), 50);
    return;
  }
  if (!st.open) { body.innerHTML = `<div class="set"><b>The vault could not be opened</b><small class="bad">${esc(st.error || '')}</small><small>This happens when the vault was copied from another computer or Windows user. Load your backup file below to get your sign-ins back.</small><button class="btn wide" id="vImp2">Load a backup…</button></div>`; $('#vImp2').onclick = () => vaultImport(body); return; }
  const list = await V('list'), pol = st.policy || {};
  const bySite = {}; for (const i of list) (bySite[i.site] = bySite[i.site] || []).push(i);
  body.innerHTML = `
    <div class="set"><b>🔐 ${list.length} saved sign-in${list.length === 1 ? '' : 's'}</b>
      <small>Your AIs can sign in, create accounts and type codes with these — MiniNet types the secret into the right site itself; no AI ever sees a password or authenticator key. Locked to this Windows user (${esc(st.protection)})${st.hasPin ? ' · PIN set' : ''}.</small></div>
    <div class="set" id="vList">${Object.keys(bySite).sort().map(site => bySite[site].map(i => `
      <div class="pi vi" data-id="${esc(i.id)}"><img src="https://www.google.com/s2/favicons?sz=64&domain=${esc(site)}"><div class="tx"><div>${esc(i.label)}</div>
        <small>${esc(site)} · ${esc(i.username || 'no username')}${i.hasTotp ? ' · 2-step code' : ''}${i.status === 'pending' ? ' · <span class="bad">not confirmed yet</span>' : ''} · made by ${esc(i.createdBy || 'you')}${i.lastUsed ? ' · used ' + new Date(i.lastUsed).toLocaleString() : ''}</small></div>
        <div class="vctl"><select class="inp sm" data-ai="${esc(i.id)}" title="May AIs use it?">${Object.entries(AIUSE).map(([k, v]) => `<option value="${k}"${i.aiUse === k ? ' selected' : ''}>${v}</option>`).join('')}</select>
        <button class="btn sm" data-show="${esc(i.id)}">Show</button><button class="btn sm" data-edit="${esc(i.id)}">Edit</button><button class="btn sm" data-del="${esc(i.id)}">Delete</button></div></div>`).join('')).join('') || '<small>Nothing saved yet. Add one below, or sign in to a site — MiniNet offers to save what you type.</small>'}</div>
    <div class="set"><b>Add a sign-in</b>
      <input class="inp" id="vUrl" placeholder="Website, e.g. github.com"><input class="inp" id="vUser" placeholder="Email or username" autocomplete="off">
      <input class="inp" id="vPass" type="password" placeholder="Password" autocomplete="new-password">
      <input class="inp" id="vTotp" placeholder="Optional: authenticator key or otpauth:// link (for 2-step codes)" autocomplete="off">
      <select class="inp" id="vAi">${Object.entries(AIUSE).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      <button class="btn sun wide" id="vAdd">Save</button></div>
    <div class="set"><b>Rules for your AIs</b>
      <label class="row">Signing in <select class="inp" id="pSign"><option value="auto">by themselves</option><option value="ask">ask me each time</option><option value="off">never</option></select></label>
      <label class="row">Creating new accounts <select class="inp" id="pCreate"><option value="ask">ask me first</option><option value="auto">by themselves</option><option value="off">never</option></select></label>
      <label class="row">Codes emailed to me <select class="inp" id="pCodes"><option value="fill">typed in for them, never shown</option><option value="show">shown to them</option></select></label>
      <label class="row">Authenticator codes <select class="inp" id="pTotp"><option value="auto">typed in by themselves</option><option value="off">only when I do it</option></select></label>
      <label class="row">Always ask me first for sites with these words <input class="inp" id="pRisk" value="${esc((pol.askAlwaysSites || []).join(', '))}"></label>
      <label class="row">Only these AIs (names, comma-separated; empty = all) <input class="inp" id="pAgents" value="${esc(Array.isArray(pol.agents) ? pol.agents.join(', ') : '')}"></label>
      <button class="btn wide" id="pSave">Save rules</button></div>
    <div class="set"><b>Security & recovery</b>
      <small>The PIN protects showing, deleting and exporting passwords, and loosening the rules — routine sign-ins never ask for it. A backup file, locked with a passphrase you choose, is the only way back after a Windows reinstall or on a new computer.</small>
      <button class="btn wide" id="vPin">${st.hasPin ? 'Change PIN' : 'Set a PIN'}</button>
      <small style="margin-top:8px;display:block"><b>Strong protection</b> ${st.strong ? '<span class="ok">● on</span>' : '○ off'} — asks for a passphrase once each time MiniNet starts. Without it, any program running as your Windows user (including an AI app with a terminal on this computer) could open the vault file; with it, it cannot.</small>
      <button class="btn wide" id="vStrong">${st.strong ? 'Change or turn off strong protection' : 'Turn on strong protection'}</button>
      <button class="btn wide" id="vExp">Save an encrypted backup…</button><button class="btn wide" id="vImp">Load a backup…</button>
      <div id="vExt"></div></div>
    <div class="set"><b>Activity</b><div id="vAudit"><small>Loading…</small></div></div>`;
  $('#pSign').value = pol.aiSignIn || 'auto'; $('#pCreate').value = pol.aiCreateAccounts || 'ask'; $('#pCodes').value = pol.emailCodes || 'fill'; $('#pTotp').value = pol.authenticatorCodes || 'auto';
  body.querySelectorAll('[data-ai]').forEach(s => s.onchange = async () => { try { await V('update', { id: s.dataset.ai, aiUse: s.value }); toast('Saved'); } catch (e) { vaultErr(e); } });
  body.querySelectorAll('[data-show]').forEach(b => b.onclick = async () => { try { const r = await V('reveal', { id: b.dataset.show, pin: await askPin('Show this password') }); const row = b.closest('.vi').querySelector('small'); const s = document.createElement('div'); s.className = 'revealed'; s.textContent = r.password; s.title = 'Hidden again in 20 seconds'; row.after(s); setTimeout(() => s.remove(), 20000); } catch (e) { vaultErr(e); } });
  body.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => { try { await V('remove', { id: b.dataset.del, pin: await askPin('Delete this saved sign-in') }); toast('Deleted'); renderVault(body); } catch (e) { vaultErr(e); } });
  body.querySelectorAll('[data-edit]').forEach(b => b.onclick = async () => {
    const i = list.find(x => x.id === b.dataset.edit);
    const f = await vaultForm('Edit ' + i.label, [{ id: 'label', label: 'Name', value: i.label }, { id: 'user', label: 'Email or username', value: i.username || '' }, { id: 'pass', label: 'New password (empty = keep the saved one)', type: 'password' }, { id: 'totp', label: 'Authenticator key / otpauth:// link (empty = keep, "remove" = delete)' }]);
    if (!f) return;
    try { await V('update', { id: i.id, label: f.label, username: f.user, ...(f.pass ? { password: f.pass } : {}), ...(f.totp ? { totp: /^remove$/i.test(f.totp) ? '' : f.totp } : {}) }); toast('Saved'); renderVault(body); } catch (e) { vaultErr(e); }
  });
  $('#vAdd').onclick = async () => {
    try { await V('add', { url: $('#vUrl').value.trim(), username: $('#vUser').value.trim(), password: $('#vPass').value, totp: $('#vTotp').value.trim(), aiUse: $('#vAi').value }); $('#vPass').value = ''; $('#vTotp').value = ''; toast('Saved in your vault'); renderVault(body); }
    catch (e) { vaultErr(e); }
  };
  $('#pSave').onclick = async () => {
    const agents = $('#pAgents').value.split(',').map(s => s.trim()).filter(Boolean);
    const policy = { aiSignIn: $('#pSign').value, aiCreateAccounts: $('#pCreate').value, emailCodes: $('#pCodes').value, authenticatorCodes: $('#pTotp').value, askAlwaysSites: $('#pRisk').value.split(',').map(s => s.trim().toLowerCase()).filter(Boolean), agents: agents.length ? agents : '*' };
    try { const loosen = (policy.aiCreateAccounts === 'auto' && pol.aiCreateAccounts !== 'auto') || (policy.emailCodes === 'show' && pol.emailCodes !== 'show'); await V('policy', { policy, pin: loosen ? await askPin('Give your AIs more freedom') : '' }); toast('Rules saved'); renderVault(body); } catch (e) { vaultErr(e); }
  };
  $('#vPin').onclick = async () => { try { const f = await vaultForm(st.hasPin ? 'Change PIN' : 'Set a PIN', [...(st.hasPin ? [{ id: 'old', label: 'Current PIN', type: 'password' }] : []), { id: 'pin', label: 'New PIN (4+ characters; empty removes it)', type: 'password' }]); if (!f) return; await V('setPin', { oldPin: f.old || '', pin: f.pin }); toast(f.pin ? 'PIN set' : 'PIN removed'); renderVault(body); } catch (e) { vaultErr(e); } };
  $('#vExp').onclick = async () => { try { const pin = await askPin('Save a backup'); const f = await vaultForm('Backup passphrase', [{ id: 'a', label: 'Passphrase (10+ characters)', type: 'password' }, { id: 'b', label: 'Same passphrase again', type: 'password' }], 'Write it down: without it the backup cannot be opened, and nobody can recover it.'); if (!f) return; if (f.a !== f.b) return toast('The passphrases did not match'); const r = await V('export', { pin, passphrase: f.a }); toast('Backup saved: ' + r.saved); } catch (e) { vaultErr(e); } };
  $('#vImp').onclick = () => vaultImport(body);
  $('#vStrong').onclick = async () => {
    try {
      const pin = await askPin(st.strong ? 'Change strong protection' : 'Turn on strong protection');
      const f = await vaultForm(st.strong ? 'Strong protection' : 'Turn on strong protection', [...(st.strong ? [{ id: 'cur', label: 'Current passphrase', type: 'password' }] : []), { id: 'a', label: st.strong ? 'New passphrase (empty = turn it off)' : 'Passphrase (10+ characters)', type: 'password' }, { id: 'b', label: 'Same passphrase again', type: 'password' }], 'Make a backup first. If you forget this passphrase, nobody can open the vault — only a backup file brings your sign-ins back.');
      if (!f) return; if (f.a !== f.b) return toast('The passphrases did not match');
      await V('strong', { pin, current: f.cur || '', passphrase: f.a }); toast(f.a ? 'Strong protection on' : 'Strong protection off'); renderVault(body);
    } catch (e) { vaultErr(e); }
  };
  const ex = await V('trustedExtensions'); const trusted = new Set(pol.trustedExtensions || []);
  $('#vExt').innerHTML = ex.extensions.length ? '<small style="margin-top:8px;display:block">Extensions with page code are not allowed near a password unless you trust them here:</small>' + ex.extensions.map(e => `<label class="row"><input type="checkbox" data-tx="${esc(e.id)}"${trusted.has(e.id) ? ' checked' : ''}> ${esc(e.name)} <small>(${esc(e.author || 'unknown')})</small></label>`).join('') : '';
  body.querySelectorAll('[data-tx]').forEach(c => c.onchange = async () => { const set = new Set(pol.trustedExtensions || []); c.checked ? set.add(c.dataset.tx) : set.delete(c.dataset.tx); try { await V('policy', { policy: { trustedExtensions: [...set] }, pin: c.checked ? await askPin('Trust this extension near your passwords') : '' }); pol.trustedExtensions = [...set]; toast('Saved'); } catch (e) { c.checked = !c.checked; vaultErr(e); } });
  const au = await V('audit', { n: 60 });
  $('#vAudit').innerHTML = `<small>${au.intact ? '<span class="ok">✓ log intact</span>' : '<span class="bad">⚠ this log was changed outside MiniNet (entry ' + au.brokenAt + ')</span>'} · ${au.total} entries</small>` +
    au.entries.map(x => `<small style="display:block">${new Date(x.t).toLocaleString()} · <b>${esc(x.who)}</b> · ${esc(x.action)}${x.site ? ' · ' + esc(x.site) : ''}${x.label ? ' · ' + esc(x.label) : ''}${x.result ? ' — ' + esc(x.result) : ''}</small>`).join('');
}
async function vaultImport(body) { try { const pin = await askPin('Load a backup'); const f = await vaultForm('Load a backup', [{ id: 'p', label: 'The backup passphrase', type: 'password' }]); if (!f || !f.p) return; const r = await V('import', { pin, passphrase: f.p }); toast(`Loaded ${r.added} sign-in${r.added === 1 ? '' : 's'}`); renderVault(body); } catch (e) { vaultErr(e); } }
function renderVaultSetup(body, st) {
  body.innerHTML = `
    <div class="set"><b>🔐 Let your AIs sign in — without ever seeing a password</b>
      <small>Turn on the identity vault and your AIs (Claude, Codex, Orbit…) can log in to your sites, create new accounts and type 2-step codes by themselves. MiniNet keeps every password encrypted on this computer, locked to your Windows user, and types it only into the real site it belongs to. No AI can read, copy, export or delete a password — those stay yours.</small>
      ${st.protectionUsable ? '' : `<small class="bad">This computer has no safe key store (${esc(st.protection)}), so the vault cannot be turned on here.</small>`}</div>
    <div class="set"><b>Your rules (change them any time)</b>
      <label class="row"><input type="checkbox" id="sSign" checked> AIs sign in with saved passwords by themselves</label>
      <label class="row">New accounts <select class="inp" id="sCreate"><option value="ask">AIs ask me first</option><option value="auto">AIs create them by themselves</option><option value="off">never</option></select></label>
      <label class="row"><input type="checkbox" id="sCodes" checked> Email codes are typed in for AIs, never shown to them</label>
      <input class="inp" id="sPin" type="password" placeholder="Optional PIN (protects showing, deleting and exporting passwords)" autocomplete="new-password">
      <button class="btn sun wide" id="sGo"${st.protectionUsable ? '' : ' disabled'}>Turn on the vault</button></div>`;
  $('#sGo').onclick = async () => {
    try { await V('setup', { policy: { aiSignIn: $('#sSign').checked ? 'auto' : 'ask', aiCreateAccounts: $('#sCreate').value, emailCodes: $('#sCodes').checked ? 'fill' : 'show' }, pin: $('#sPin').value || '' }); toast('Vault on — add your sign-ins, or just sign in to sites and save them'); renderVault(body); }
    catch (e) { vaultErr(e); }
  };
}

/* "Save this password?" — after the owner types one into a site */
window.app.on('vault-offer', o => card('vault-offer-' + o.id, `
  <div class="hd"><img src="icon.png"><b>${o.update ? 'Update the saved password' : 'Save this password'} for ${esc(o.site)}?</b></div>
  <small>${esc(o.username || 'no username')} · saved encrypted in your vault. Your AIs can then sign in here without seeing it.</small>
  <div class="acts"><button class="btn sun" data-a="save">${o.update ? 'Update' : 'Save'}</button><button class="btn" data-a="later">Not now</button><button class="btn" data-a="never">Never for this site</button></div>`,
  (el, done) => { for (const a of ['save', 'later', 'never']) el.querySelector(`[data-a=${a}]`).onclick = () => done(a); })
  .then(answer => V('offer', { id: o.id, answer })).then(r => { if (r && r.id) toast('Saved in your vault'); }).catch(vaultErr));

/* "Saved" — MiniNet saved a sign-in by itself after the owner signed in or signed up (the site accepted it) */
window.app.on('vault-saved', o => card('vault-saved-' + o.id, `
  <div class="hd"><img src="icon.png"><b>${o.update ? 'Updated' : 'Saved'} your sign-in for ${esc(o.site)}</b></div>
  <small>${esc(o.username || 'no username')} · kept encrypted in your vault. Next time MiniNet (and your AIs) can sign you in here without anyone seeing the password.</small>
  <div class="acts"><button class="btn sun" data-a="ok">OK</button>${o.update ? '' : '<button class="btn" data-a="undo">Don\'t keep it</button>'}</div>`,
  (el, done) => { for (const a of ['ok', 'undo']) { const b = el.querySelector(`[data-a=${a}]`); if (b) b.onclick = () => done(a); } })
  .then(a => a === 'undo' ? V('undoAutoSave', { id: o.id }).then(() => toast('Removed from your vault')) : null).catch(vaultErr));

/* key button in the address bar: fill a saved sign-in into this page */
(function keyButton() {
  const star = $('#bStar'); if (!star) return;
  const b = document.createElement('button'); b.className = 'ic sm'; b.id = 'bKey'; b.style.display = 'none'; b.title = 'Fill a saved sign-in';
  b.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16 7l3 3M14 9l2 2"/></svg>';
  star.before(b);
  let lastUrl = '', matches = [];
  setInterval(async () => {
    const t = active; if (!t || !t.wv) return; const u = t.url || '';
    if (u === lastUrl) return; lastUrl = u; matches = [];
    if (!/^https:|^http:\/\/(127\.0\.0\.1|localhost)/.test(u)) { b.style.display = 'none'; return; }
    try { matches = await V('matches', { wcId: t.wv.getWebContentsId() }); } catch { matches = []; }
    b.style.display = matches.length ? '' : 'none'; b.title = matches.length ? `Fill a saved sign-in (${matches.length} for this site)` : '';
  }, 1200);
  b.onclick = async () => {
    const t = active; if (!t || !matches.length) return;
    let m = matches[0];
    if (matches.length > 1) { const pick = await card('vault-pick', `<div class="hd"><img src="icon.png"><b>Fill which sign-in?</b></div><div class="acts" style="flex-direction:column">${matches.map((x, i) => `<button class="btn" data-i="${i}">${esc(x.label)}</button>`).join('')}<button class="btn" data-i="-1">Cancel</button></div>`, (el, done) => el.querySelectorAll('[data-i]').forEach(b => b.onclick = () => done(+b.dataset.i))); m = matches[pick]; if (!m) return; }
    try { const r = await V('fill', { wcId: t.wv.getWebContentsId(), id: m.id, submit: false }); toast(r.steps.length ? r.steps.join(' · ') : 'No sign-in boxes found on this page'); } catch (e) { vaultErr(e); }
  };
})();
