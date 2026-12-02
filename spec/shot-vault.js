// screenshot of the Passwords panel (dev only)
process.env.MININET_VAULT_TEST = '1';
const path = require('path'); process.chdir(path.join(__dirname, '..'));
const fs = require('fs'); const electron = require('electron'); const { app, BrowserWindow } = electron; app.disableHardwareAcceleration();
const PROF = '/tmp/claude-0/mn-vault-shot'; fs.rmSync(PROF, { recursive: true, force: true }); fs.mkdirSync(PROF, { recursive: true }); app.setPath('userData', PROF);
require('../main.js'); const identity = require('../identity');
const D = process.argv[process.argv.length - 1]; const sleep = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  await sleep(5000); const w = BrowserWindow.getAllWindows().find(x => /shell/.test(x.webContents.getURL())) || BrowserWindow.getAllWindows()[0];
  w.setSize(1360, 860); const js = c => w.webContents.executeJavaScript(c);
  w.webContents.on('console-message', (e, l, m) => { if (l >= 2) console.log('console:', m); });
  await js(`showPanel('vault')`); await sleep(1200); fs.writeFileSync(D + '/1-setup.png', (await w.capturePage()).toPNG());
  await js(`document.querySelector('#sPin').value='2468'; document.querySelector('#sGo').click(); 1`); await sleep(2500);
  await identity.ownerOp('add', { url: 'github.com', username: 'veeno7', password: 'x-Secret-123', label: 'GitHub (veeno7)' });
  await identity.ownerOp('add', { url: 'https://dashboard.render.com', username: 'ashmillion001@gmail.com', password: 'y-Secret-456', totp: 'JBSWY3DPEHPK3PXP', aiUse: 'ask' });
  await identity.broker('audit', { who: 'Claude', action: 'sign-in', site: 'github.com', label: 'GitHub (veeno7)', result: 'looks signed in. typed the saved password; pressed "Sign in"' });
  await js(`showPanel('vault')`); await sleep(1500); fs.writeFileSync(D + '/2-list.png', (await w.capturePage()).toPNG());
  await js(`document.querySelector('#panelBody').scrollTop = 99999; 1`); await sleep(400); fs.writeFileSync(D + '/3-bottom.png', (await w.capturePage()).toPNG());
  electron.ipcMain.emit; w.webContents.send('vault-offer', { id: 'x1', site: 'instagram.com', username: 'ash.million', update: false }); await sleep(800); fs.writeFileSync(D + '/4-offer.png', (await w.capturePage()).toPNG());
  console.log('shots done'); app.exit(0);
});
