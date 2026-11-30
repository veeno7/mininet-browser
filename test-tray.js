// close button keeps MiniNet running; Quit really quits
process.chdir(__dirname);
const fs = require('fs'); const { app, BrowserWindow } = require('electron'); app.disableHardwareAcceleration();
const PROF = '/tmp/claude-0/mn-tray-profile'; fs.rmSync(PROF, { recursive: true, force: true }); fs.mkdirSync(PROF, { recursive: true }); app.setPath('userData', PROF);
require('./main.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0; const ok = (n, c) => { console.log((c ? 'PASS ' : 'FAIL ') + n); c ? pass++ : fail++; };
let quitSeen = false; app.on('will-quit', () => { quitSeen = true; });
app.whenReady().then(async () => {
  await sleep(4000);
  const w = BrowserWindow.getAllWindows()[0];
  ok('window open at start', w && w.isVisible());
  await w.webContents.executeJavaScript(`window.app && window.app.win ? window.app.win('close') : 0`).catch(() => {});
  w.close(); await sleep(800);
  ok('X keeps MiniNet running (window hidden, not destroyed)', !w.isDestroyed() && !w.isVisible() && !quitSeen);
  const log = fs.readFileSync(PROF + '/startup.log', 'utf8');
  ok('launch and close written to startup.log', /launch pid/.test(log) && /still running by the clock/.test(log));
  console.log(`\n${pass} passed, ${fail} failed`);
  const t = setTimeout(() => { console.log('FAIL quit did not finish'); process.exit(1); }, 8000);
  app.on('will-quit', () => { clearTimeout(t); console.log('PASS app.quit() really quits'); });
  app.quit();
});
