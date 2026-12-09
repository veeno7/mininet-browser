// "Connect your AI": adds / removes MiniNet in each AI app's own settings, keeping everything else. Run: node spec/ai-apps.spec.js
const fs = require('fs'), os = require('os'), path = require('path');
const H = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-apps-'));
Object.assign(process.env, { HOME: H, USERPROFILE: H, APPDATA: path.join(H, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(H, 'AppData', 'Local') });
let pass = 0, fail = 0; const ok = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (!c && x ? '  → ' + x : '')); c ? pass++ : fail++; };
const mk = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
mk(path.join(H, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { github: { command: 'gh' } } }));
mk(path.join(H, '.codex', 'config.toml'), 'model = "o4"\n\n[mcp_servers.mininet]\ncommand = "C:/old/MiniNet Browser.exe"\nargs = ["C:/old/mcp-bridge.js"]\n[mcp_servers.mininet.env]\nELECTRON_RUN_AS_NODE = "1"\n\n[mcp_servers.github]\ncommand = "gh"\n');
mk(path.join(H, '.claude.json'), JSON.stringify({ numStartups: 3, projects: { x: 1 } }));
fs.mkdirSync(path.join(H, 'AppData', 'Local', 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude'), { recursive: true });
mk(path.join(H, 'AppData', 'Roaming', 'Code', 'User', 'mcp.json'), '// my servers\n{ "servers": {} }');
const apps = require('../ai-apps');
const E = { command: 'C:/Prog/MiniNet Browser.exe', args: ['C:/Data/mcp-bridge.js'], env: { ELECTRON_RUN_AS_NODE: '1' } };
(async () => {
  let st = await apps.status(E); const by = id => st.find(a => a.id === id);
  ok('finds the apps on this computer', by('cursor').installed && by('codex').installed && by('claude').installed && by('claude-code').installed && !by('windsurf').installed, JSON.stringify(st));
  ok('an older MiniNet entry in Codex counts as connected', by('codex').connected);
  ok('Cursor starts not connected', !by('cursor').connected);
  for (const id of ['cursor', 'codex', 'claude', 'claude-code']) { const r = await apps.connect(id, E); ok(`connect ${id}`, r.ok, JSON.stringify(r)); }
  const cur = JSON.parse(fs.readFileSync(path.join(H, '.cursor', 'mcp.json'), 'utf8'));
  ok('Cursor keeps its other servers', cur.mcpServers.github && cur.mcpServers['mininet-browser'].command === E.command);
  ok('a backup of the old settings is kept', fs.existsSync(path.join(H, '.cursor', 'mcp.json.backup-before-mininet')));
  const toml = fs.readFileSync(path.join(H, '.codex', 'config.toml'), 'utf8');
  ok('Codex: the old MiniNet table is replaced, not duplicated', (toml.match(/mcp-bridge\.js/g) || []).length === 1 && /\[mcp_servers\.mininet-browser\]/.test(toml) && !/\[mcp_servers\.mininet\]/.test(toml), toml);
  ok('Codex: other settings stay', /model = "o4"/.test(toml) && /\[mcp_servers\.github\]/.test(toml));
  const store = JSON.parse(fs.readFileSync(path.join(H, 'AppData', 'Local', 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude', 'claude_desktop_config.json'), 'utf8'));
  ok('Claude Desktop from the Microsoft Store is found in its own folder', store.mcpServers['mininet-browser'].args[0] === E.args[0]);
  const cc = JSON.parse(fs.readFileSync(path.join(H, '.claude.json'), 'utf8'));
  ok('Claude Code: added as a stdio server, its other data kept', cc.mcpServers['mininet-browser'].type === 'stdio' && cc.numStartups === 3 && cc.projects.x === 1);
  const vs = await apps.connect('vscode', E);
  ok('a settings file with comments is not overwritten (the owner is told to paste it)', !vs.ok && /comments/.test(vs.error) && fs.readFileSync(path.join(H, 'AppData', 'Roaming', 'Code', 'User', 'mcp.json'), 'utf8').startsWith('// my servers'), JSON.stringify(vs));
  await apps.connect('cursor', E, { remove: true }); await apps.connect('codex', E, { remove: true });
  st = await apps.status(E);
  ok('remove takes MiniNet out again', !st.find(a => a.id === 'cursor').connected && !st.find(a => a.id === 'codex').connected);
  ok('…and leaves the other servers', JSON.parse(fs.readFileSync(path.join(H, '.cursor', 'mcp.json'), 'utf8')).mcpServers.github && /\[mcp_servers\.github\]/.test(fs.readFileSync(path.join(H, '.codex', 'config.toml'), 'utf8')));
  console.log(`\n${pass} passed, ${fail} failed`); fs.rmSync(H, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
