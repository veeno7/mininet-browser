// MiniNet Browser — away-mode watchdog. A tiny process (MiniNet's own program running as plain Node) that starts
// MiniNet again if it stops WITHOUT the owner closing it (a crash, or Windows ending it), so missions keep going
// while the owner is away. It does nothing else, and it ends when MiniNet is closed normally or away mode is off.
// usage: <MiniNet program> watchdog.js <MiniNet pid> <MiniNet program> <state file>
const fs = require('fs');
const { spawn } = require('child_process');
const [pid, exe, stateFile] = process.argv.slice(2);
const alive = p => { try { process.kill(+p, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const state = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } };
const startedAt = Date.now();
setInterval(() => {
  if (alive(pid)) return;
  const s = state();
  // closed by the owner (or away mode turned off): nothing to do
  if (!s.on || (s.cleanQuitAt && s.cleanQuitAt > startedAt - 5000)) process.exit(0);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  try { fs.appendFileSync(stateFile + '.log', new Date().toISOString() + ' MiniNet stopped unexpectedly — starting it again\n'); } catch {}
  try { spawn(exe, ['--from-watchdog'], { detached: true, stdio: 'ignore', env, windowsHide: false }).unref(); } catch {}
  process.exit(0);
}, 15000);
