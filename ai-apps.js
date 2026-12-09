// "Connect your AI": find the AI apps on this computer and add MiniNet Browser to each one's tools in one click.
// Each app keeps its own settings file; MiniNet adds (or removes) only its own entry, after saving a backup copy once.
const fs = require('fs'), path = require('path'), os = require('os');
const { execFile } = require('child_process');   // only to look for a command on PATH
const NAME = 'mininet-browser';
const home = os.homedir();
const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
const localData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');

// Claude Desktop from the Microsoft Store keeps its settings in its own package folder
function claudeFiles() {
  const out = [path.join(appData, 'Claude', 'claude_desktop_config.json')];
  try { for (const d of fs.readdirSync(path.join(localData, 'Packages'))) if (/^(AnthropicPBC\.)?Claude_/i.test(d)) out.push(path.join(localData, 'Packages', d, 'LocalCache', 'Roaming', 'Claude', 'claude_desktop_config.json')); } catch {}
  if (process.platform === 'darwin') out.push(path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'));
  return out;
}
const exists = p => { try { return fs.existsSync(p); } catch { return false; } };
const onPath = cmd => new Promise(ok => execFile(process.platform === 'win32' ? 'where' : 'which', [cmd], { windowsHide: true, timeout: 5000 }, e => ok(!e)));

const APPS = [
  { id: 'claude', name: 'Claude Desktop', line: 'Claude chats can use this browser', kind: 'json', key: 'mcpServers',
    files: claudeFiles, installed: () => claudeFiles().some(f => exists(path.dirname(f))), after: 'Quit Claude completely (tray icon → Quit) and open it again.' },
  { id: 'claude-code', name: 'Claude Code', line: 'Claude in your terminal', kind: 'json', key: 'mcpServers', typed: true,
    files: () => [path.join(home, '.claude.json')], installed: async () => exists(path.join(home, '.claude.json')) || exists(path.join(home, '.claude')) || await onPath('claude'), after: 'Start a new Claude Code session (type /mcp to see it).' },
  { id: 'codex', name: 'Codex', line: 'OpenAI Codex app and terminal', kind: 'toml',
    files: () => [path.join(home, '.codex', 'config.toml')], installed: async () => exists(path.join(home, '.codex')) || await onPath('codex'), after: 'Start a new Codex chat to use it.' },
  { id: 'cursor', name: 'Cursor', line: 'AI code editor', kind: 'json', key: 'mcpServers',
    files: () => [path.join(home, '.cursor', 'mcp.json')], installed: () => exists(path.join(home, '.cursor')), after: 'Restart Cursor.' },
  { id: 'windsurf', name: 'Windsurf', line: 'AI code editor', kind: 'json', key: 'mcpServers',
    files: () => [path.join(home, '.codeium', 'windsurf', 'mcp_config.json')], installed: () => exists(path.join(home, '.codeium', 'windsurf')), after: 'Restart Windsurf.' },
  { id: 'vscode', name: 'VS Code (Copilot)', line: 'Copilot agent mode', kind: 'json', key: 'servers', typed: true,
    files: () => [path.join(appData, 'Code', 'User', 'mcp.json')], installed: () => exists(path.join(appData, 'Code', 'User')), after: 'Reload VS Code.' },
  { id: 'gemini', name: 'Gemini CLI', line: 'Google Gemini in your terminal', kind: 'json', key: 'mcpServers',
    files: () => [path.join(home, '.gemini', 'settings.json')], installed: async () => exists(path.join(home, '.gemini')) || await onPath('gemini'), after: 'Start Gemini again.' },
];

function backupOnce(f) { try { if (exists(f) && !exists(f + '.backup-before-mininet')) fs.copyFileSync(f, f + '.backup-before-mininet'); } catch {} }
function readJson(f) {
  if (!exists(f)) return {};
  const raw = fs.readFileSync(f, 'utf8');
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch { throw new Error(`MiniNet could not read ${path.basename(f)} safely (it may contain comments), so it was not changed. Use "Terminal & scripts → Copy" and paste the MiniNet part into it yourself.`); }
}
function writeAtomic(f, text) { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.mininet-tmp'; fs.writeFileSync(t, text); fs.renameSync(t, f); }
// a MiniNet entry: ours by name, or an older one that starts MiniNet's bridge
const isOurs = (k, v) => k === NAME || /mcp-bridge\.js/i.test(JSON.stringify(v || {}));

// TOML (Codex): MiniNet's own table, written with literal strings so Windows paths need no escaping
const tomlLit = s => "'" + String(s).replace(/'/g, '') + "'";
function codexTable(entry) {
  return `[mcp_servers.${NAME}]\ncommand = ${tomlLit(entry.command)}\nargs = [${entry.args.map(tomlLit).join(', ')}]\nenv = { ${Object.entries(entry.env || {}).map(([k, v]) => `${k} = ${tomlLit(v)}`).join(', ')} }\n`;
}
// MiniNet's tables: ours by name, or an older one that starts MiniNet's bridge (with their sub-tables)
function tomlBlocks(text) {
  const blocks = []; let cur = { head: null, lines: [] };
  for (const l of text.split(/\r?\n/)) { const h = l.match(/^\s*\[([^\]]+)\]\s*$/); if (h) { blocks.push(cur); cur = { head: h[1].trim(), lines: [l] }; } else cur.lines.push(l); }
  blocks.push(cur); return blocks;
}
function tomlOurNames(text) {
  const names = new Set([`mcp_servers.${NAME}`]);
  for (const b of tomlBlocks(text)) if (b.head && /^mcp_servers\.[^.]+$/.test(b.head) && /mcp-bridge\.js/i.test(b.lines.join('\n'))) names.add(b.head);
  return names;
}
function tomlWithout(text) {   // remove MiniNet's tables (and their sub-tables)
  const ours = tomlOurNames(text);
  const keep = tomlBlocks(text).filter(b => !b.head || ![...ours].some(n => b.head === n || b.head.startsWith(n + '.')));
  return keep.map(b => b.lines.join('\n')).join('\n').replace(/\n{3,}/g, '\n\n');
}
const tomlConnected = text => [...tomlOurNames(text)].some(n => tomlBlocks(text).some(b => b.head === n));

async function status(entry) {
  const list = [];
  for (const a of APPS) {
    let installed = false, connected = false;
    try { installed = !!(await a.installed()); } catch {}
    try {
      if (a.kind === 'json') connected = a.files().some(f => { try { const j = readJson(f); return Object.entries(j[a.key] || {}).some(([k, v]) => isOurs(k, v)); } catch { return false; } });
      if (a.kind === 'toml') connected = a.files().some(f => exists(f) && tomlConnected(fs.readFileSync(f, 'utf8')));
    } catch {}
    list.push({ id: a.id, name: a.name, line: a.line, installed, connected });
  }
  return list;
}

async function connect(id, entry, opts = {}) {
  try { return await connectNow(id, entry, opts); } catch (e) { return { ok: false, error: e.message }; }
}
async function connectNow(id, entry, { remove = false } = {}) {
  const a = APPS.find(x => x.id === id); if (!a) throw new Error('Unknown app');
  const done = [];
  if (a.kind === 'json') {
    let files = a.files().filter(f => exists(path.dirname(f)) || exists(f));
    if (!files.length && !remove) files = [a.files()[0]];
    for (const f of files) {
      const j = readJson(f); backupOnce(f);
      j[a.key] = j[a.key] || {};
      for (const [k, v] of Object.entries(j[a.key])) if (isOurs(k, v)) delete j[a.key][k];
      if (!remove) j[a.key][NAME] = a.typed ? { type: 'stdio', ...entry } : entry;
      writeAtomic(f, JSON.stringify(j, null, 2)); done.push(f);
    }
  } else if (a.kind === 'toml') {
    const f = a.files()[0]; const old = exists(f) ? fs.readFileSync(f, 'utf8') : '';
    backupOnce(f);
    let t = tomlWithout(old).replace(/\s+$/, '');
    if (!remove) t = (t ? t + '\n\n' : '') + codexTable(entry);
    writeAtomic(f, t.endsWith('\n') ? t : t + '\n'); done.push(f);
  }
  return { ok: true, files: done, after: remove ? 'Removed. Restart the app to drop it.' : (a.after || 'Done.') };
}
module.exports = { APPS, status, connect, NAME, _test: { codexTable, tomlWithout, tomlConnected, claudeFiles } };
