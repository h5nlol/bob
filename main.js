const { app, BrowserWindow, ipcMain, dialog, safeStorage, shell, desktopCapturer, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, spawnSync, execFile } = require('child_process');
const gguf = require('./gguf');

const ROOT = __dirname;
const BIN = path.join(ROOT, 'bin', 'llama-server.exe');
const MODELS = path.join(ROOT, 'models');
const DATA = path.join(ROOT, 'data');
let CONVS = path.join(DATA, 'conversations'); // selftest swaps this
let MEM_FILE = path.join(DATA, 'memory.md'); // selftest swaps this
const SELFTEST = process.argv.includes('--selftest');
const SELFTEST_DENY = new Set(['mouse_click', 'type_text', 'press_keys', 'scroll', 'antigravity_agent']);
let sink = null; // selftest: collects events instead of sending to a window
const SETTINGS_FILE = path.join(DATA, 'settings.json');
const AGY_DIR = path.join(DATA, 'agy');
const LLAMA_URL = 'http://127.0.0.1:8080';

const KEY_NAMES = ['openrouter', 'openai', 'anthropic', 'custom'];
const BASE = {
  local: LLAMA_URL + '/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
};

let win = null;
let S = null; // settings, keys decrypted in memory only

// ---------------------------------------------------------------- settings
function defaults() {
  return {
    provider: 'local',
    models: { local: '', openrouter: 'qwen/qwen3.5-32b', openai: 'gpt-5', anthropic: 'claude-sonnet-5-5', custom: '', antigravity: 'gemini-4-argon-high' },
    customBaseUrl: '',
    keys: { openrouter: '', openai: '', anthropic: '', custom: '' },
    localEnabled: true, gpuPercent: 100, ctxK: 32, threads: os.cpus().length, localThinking: false,
    autoApprove: false, skillDirs: [], coreSkills: [],
  };
}

function enc(s) {
  if (!s) return '';
  // ponytail: if OS encryption is unavailable, refuse to store the key rather than write plaintext
  if (!safeStorage.isEncryptionAvailable()) return '';
  return safeStorage.encryptString(s).toString('base64');
}
function dec(s) {
  if (!s) return '';
  try { return safeStorage.decryptString(Buffer.from(s, 'base64')); } catch { return ''; }
}

function loadSettings() {
  const d = defaults();
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch {}
  S = { ...d, ...raw, models: { ...d.models, ...raw.models }, keys: { ...d.keys } };
  for (const k of KEY_NAMES) S.keys[k] = dec((raw.keys || {})[k]);
}

function persistSettings() {
  fs.mkdirSync(DATA, { recursive: true });
  const out = { ...S, keys: {} };
  for (const k of KEY_NAMES) out.keys[k] = enc(S.keys[k]);
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(out, null, 2));
}

function redacted() {
  const keys = {};
  for (const k of KEY_NAMES) keys[k] = !!S.keys[k];
  return { ...S, models: { ...S.models }, keys };
}

function saveSettings(p) {
  p = p || {};
  for (const k of Object.keys(p)) {
    if (k === 'keys' || k === 'models') continue;
    if (k in S) S[k] = p[k];
  }
  if (p.models) Object.assign(S.models, p.models);
  if (p.keys) {
    for (const k of KEY_NAMES) {
      const v = p.keys[k];
      if (v === null) S.keys[k] = '';
      else if (typeof v === 'string' && v !== '') S.keys[k] = v;
    }
  }
  persistSettings();
  return redacted();
}

// ---------------------------------------------------------------- helpers
const send = (ch, data) => { if (sink) return sink(ch, data); if (win && !win.isDestroyed()) win.webContents.send(ch, data); };

function killTree(pid) {
  if (!pid) return;
  try { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }); } catch {}
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pushLog(arr, chunk) {
  for (const l of String(chunk).split(/\r?\n/)) if (l) arr.push(l);
  if (arr.length > 200) arr.splice(0, arr.length - 200);
}

// ---------------------------------------------------------------- local model
const model = { vision: false, state: 'off', model: undefined, log: [], layers: undefined, ngl: undefined, proc: null, gen: 0 };

function modelStatus() {
  return { state: model.state, model: model.model, log: model.log.join('\n'), layers: model.layers, ngl: model.ngl, sizeBytes: model.sizeBytes, vision: model.vision };
}
function setModel(state) { model.state = state; send('modelStatus:event', modelStatus()); }

function ggufs() {
  try { return fs.readdirSync(MODELS).filter((x) => x.toLowerCase().endsWith('.gguf')).sort(); } catch { return []; }
}
function findModel() {
  const f = ggufs().filter((x) => !/mmproj/i.test(x));
  return f.length ? path.join(MODELS, f[0]) : null;
}
function findMmproj() {
  const f = ggufs().find((x) => /mmproj/i.test(x));
  return f ? path.join(MODELS, f) : null;
}

function stopModel() {
  model.gen++; // invalidate old handlers/pollers
  if (model.proc) { killTree(model.proc.pid); model.proc = null; }
}

async function startModel() {
  stopModel();
  const gen = model.gen;
  model.log = []; model.layers = undefined; model.ngl = undefined;
  if (!S.localEnabled) { model.model = undefined; return setModel('off'); }
  if (!fs.existsSync(BIN)) return setModel('no-binary');
  const file = findModel();
  if (!file) { model.model = undefined; return setModel('no-model'); }
  model.model = path.basename(file);
  model.sizeBytes = fs.statSync(file).size;

  const bc = gguf.blockCount(file);
  const layers = (bc || 98) + 1; // fallback 99 total
  const pct = Number(S.gpuPercent);
  const ngl = pct >= 100 ? 999 : Math.round((pct / 100) * layers);
  model.layers = layers; model.ngl = ngl;

  const args = ['-m', file, '--host', '127.0.0.1', '--port', '8080', '--jinja',
    '-ngl', String(ngl), '-c', String(Math.round(S.ctxK * 1024)), '-t', String(S.threads),
    // one slot + flash attn + q8 KV: 11 -> 49 tok/s on a 6 GB 3060 (measured), 32K ctx fits
    '-np', '1', '-fa', 'on', '-ctk', 'q8_0', '-ctv', 'q8_0'];
  const mm = findMmproj();
  if (mm) args.push('--mmproj', mm);
  model.vision = !!mm;
  setModel('loading');
  const p = spawn(BIN, args, { cwd: path.dirname(BIN), windowsHide: true });
  model.proc = p;
  p.stdout.on('data', (d) => pushLog(model.log, d));
  p.stderr.on('data', (d) => pushLog(model.log, d));
  p.on('error', (e) => { if (gen === model.gen) { pushLog(model.log, 'spawn error: ' + e.message); setModel('error'); } });
  p.on('exit', (code) => {
    if (gen !== model.gen) return;
    model.proc = null;
    pushLog(model.log, 'llama-server exited with code ' + code);
    setModel('error');
  });
  // poll health
  while (gen === model.gen && model.state === 'loading') {
    await sleep(1000);
    if (gen !== model.gen || model.state !== 'loading') break;
    try {
      const r = await fetch(LLAMA_URL + '/health', { signal: AbortSignal.timeout(1500) });
      if (r.status === 200) { setModel('ready'); break; }
    } catch {}
  }
}

let watchTimer = null;
function watchModels() {
  fs.mkdirSync(MODELS, { recursive: true });
  try {
    fs.watch(MODELS, () => {
      clearTimeout(watchTimer);
      watchTimer = setTimeout(async () => {
        if (!S.localEnabled) return;
        const f = findModel();
        if (!f) return;
        // start when a model appears, restart when an mmproj (vision) file is added/removed
        const need = () => model.state === 'no-model' || (model.state !== 'off' && !!findMmproj() !== model.vision);
        if (!need()) return;
        const sizes = () => [f, findMmproj()].filter(Boolean).map((x) => { try { return fs.statSync(x).size; } catch { return -1; } }).join();
        const a = sizes();
        await sleep(2000);
        if (a === sizes() && need()) startModel();
      }, 500);
    });
  } catch {}
}

// ---------------------------------------------------------------- conversations
fs.mkdirSync(CONVS, { recursive: true });
const convFile = (id) => path.join(CONVS, String(id).replace(/[^\w-]/g, '') + '.json');
function readConv(id) { return JSON.parse(fs.readFileSync(convFile(id), 'utf8')); }
function saveConv(c) { c.updated = Date.now(); fs.writeFileSync(convFile(c.id), JSON.stringify(c)); }

function listConvs(mode) {
  const out = [];
  for (const f of fs.readdirSync(CONVS)) {
    if (!f.endsWith('.json')) continue;
    try {
      const c = JSON.parse(fs.readFileSync(path.join(CONVS, f), 'utf8'));
      if (c.mode === mode) out.push({ id: c.id, title: c.title, updated: c.updated });
    } catch {}
  }
  return out.sort((a, b) => b.updated - a.updated);
}

// ---------------------------------------------------------------- skills
function parseSkill(file) {
  let t; try { t = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const m = t.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return null;
  // ponytail: single-line "key: value" frontmatter only, no real YAML
  const get = (k) => { const x = m[1].match(new RegExp('^' + k + ':\\s*(.*)$', 'm')); return x ? x[1].trim().replace(/^(["'])(.*)\1$/, '$2') : ''; };
  const name = get('name');
  return name ? { name, description: get('description'), dir: path.dirname(file), body: m[2].trim(), always: /^(true|yes|1)$/i.test(get('always')) } : null;
}
function scanSkills() {
  const roots = [path.join(ROOT, 'skills'), path.join(os.homedir(), '.claude', 'skills'), ...(Array.isArray(S.skillDirs) ? S.skillDirs : [])];
  const out = [], seen = new Set();
  for (const r of roots) {
    let ds; try { ds = fs.readdirSync(r, { withFileTypes: true }); } catch { continue; }
    for (const d of ds) {
      if (!d.isDirectory()) continue;
      const sk = parseSkill(path.join(r, d.name, 'SKILL.md'));
      if (sk && !seen.has(sk.name)) { seen.add(sk.name); out.push(sk); }
    }
  }
  return out;
}
const listSkills = () => scanSkills().map(({ name, description, dir, always }) => ({ name, description, dir, always }));

// ---------------------------------------------------------------- Antigravity CLI (agy)
const AGY_EXE = (() => {
  const p = path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe');
  return fs.existsSync(p) ? p : 'agy';
})();
let agyModelList = []; // [{id, name}]
function loadAgyModels() {
  execFile(AGY_EXE, ['models'], { windowsHide: true, timeout: 30000 }, (err, out) => {
    if (err || !out) return;
    agyModelList = String(out).split(/\r?\n/).map((l) => l.split('\t')).filter((p) => p.length >= 2 && p[0].trim())
      .map((p) => ({ id: p[0].trim(), name: p[1].trim() }));
  });
}

// Runs agy headless via task/out files (its stdout is unreliable and it can hang after finishing).
async function runAgy({ task, model: mid, cwd, signal }) {
  fs.mkdirSync(AGY_DIR, { recursive: true });
  const ts = Date.now() + '-' + Math.random().toString(36).slice(2, 6);
  const taskFile = path.join(AGY_DIR, 'task-' + ts + '.md');
  const outFile = path.join(AGY_DIR, 'out-' + ts + '.md');
  const logFile = path.join(AGY_DIR, 'log-' + ts + '.txt');
  fs.writeFileSync(taskFile, task);
  const prompt = `Read ${taskFile} and do it. When finished, write your final answer to ${outFile}.`;
  const p = spawn(AGY_EXE, ['-p', prompt, '--model', mid, '--dangerously-skip-permissions', '--log-file', logFile],
    { cwd, windowsHide: true, stdio: 'ignore' });
  let exited = false, spawnErr = '';
  p.on('exit', () => { exited = true; });
  p.on('error', (e) => { exited = true; spawnErr = e.message; });
  const read = () => { try { return fs.readFileSync(outFile, 'utf8'); } catch { return ''; } };
  const logTail = () => { try { return fs.readFileSync(logFile, 'utf8').split(/\r?\n/).slice(-30).join('\n'); } catch { return ''; } };
  const t0 = Date.now();
  let lastSize = -1, lastChange = Date.now(), reason = '';
  for (;;) {
    await sleep(1000);
    if (signal && signal.aborted) { reason = 'aborted'; break; }
    let size = -1; try { size = fs.statSync(outFile).size; } catch {}
    if (size !== lastSize) { lastSize = size; lastChange = Date.now(); }
    if (size >= 0 && (exited || Date.now() - lastChange >= 15000)) break; // output present and stable (or process done)
    if (exited) { reason = 'agy exited without writing the output file'; break; }
    if (Date.now() - t0 > 20 * 60 * 1000) { reason = 'timed out after 20 min'; break; }
  }
  if (!exited) killTree(p.pid);
  const out = read();
  if (!reason || reason === 'aborted') return out;
  return (out ? out + '\n\n' : '') + `[${reason}${spawnErr ? ': ' + spawnErr : ''}]\n--- agy log tail ---\n${logTail()}`;
}

// ---------------------------------------------------------------- memory
const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
// keep the newest lines when over the cap
function capNewest(t, n) {
  if (t.length <= n) return t;
  const cut = t.slice(-n), i = cut.indexOf('\n');
  return i >= 0 ? cut.slice(i + 1) : cut;
}
function memoryTool(ctx, a) {
  const project = a.scope === 'project';
  if (project && ctx.mode !== 'code') return 'Error: project scope only works in Code mode.';
  const f = project ? path.join(ctx.workdir, 'BOB.md') : MEM_FILE;
  const lines = readText(f).split(/\r?\n/).filter((l) => l.trim());
  const text = String(a.text || '').trim(), old = String(a.old || '').trim();
  if (!text) return 'Error: text is empty.';
  if (a.action === 'add') { if (!lines.some((l) => l.replace(/^-\s*/, '') === text)) lines.push('- ' + text); }
  else if (a.action === 'replace') {
    const i = lines.findIndex((l) => l.includes(old || text));
    if (i < 0) return 'Error: no line contains "' + (old || text) + '".';
    lines[i] = '- ' + text;
  } else if (a.action === 'remove') {
    const i = lines.findIndex((l) => l.includes(text));
    if (i < 0) return 'Error: no line contains "' + text + '".';
    lines.splice(i, 1);
  } else return 'Error: action must be add, replace or remove.';
  const out = lines.join('\n') + (lines.length ? '\n' : '');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, out);
  return trunc(out || '(empty)', 2000);
}

// ---------------------------------------------------------------- tools
const fn = (name, description, properties, required) => ({
  type: 'function', function: { name, description, parameters: { type: 'object', properties, required } },
});
const str = { type: 'string' };
const TOOLS = [
  fn('run_command', 'Run PowerShell code on the user\'s Windows PC (120s timeout). The command IS PowerShell: never wrap it in `powershell -command`, never use cmd syntax or wmic. You can NOT delete, remove or wipe files or folders (it is hard-blocked); if asked to, tell the user to do it themselves. Recipes: disk space `Get-PSDrive -PSProvider FileSystem | Select Name,@{n=\'UsedGB\';e={[math]::Round($_.Used/1GB)}},@{n=\'FreeGB\';e={[math]::Round($_.Free/1GB)}}`; biggest files `Get-ChildItem <dir> -File | Sort Length -Desc | Select -First 15 Name,@{n=\'MB\';e={[math]::Round($_.Length/1MB,1)}}`; GPU `Get-CimInstance Win32_VideoController | Select Name`; RAM/CPU `Get-CimInstance Win32_OperatingSystem | Select FreePhysicalMemory,TotalVisibleMemorySize`; processes by memory `Get-Process | Sort WS -Desc | Select -First 10 Name,@{n=\'MB\';e={[math]::Round($_.WS/1MB)}}`.', { command: str, cwd: str }, ['command']),
  fn('calculate', 'Evaluate arithmetic exactly, e.g. "0.17*2340" or "(3+4)^2". Use it for ANY math instead of doing it in your head.', { expression: str }, ['expression']),
  fn('read_file', 'Read a text file.', { path: str }, ['path']),
  fn('list_dir', 'List a directory.', { path: str }, ['path']),
  fn('write_file', 'Write (overwrite) a text file, creating parent folders.', { path: str, content: str }, ['path', 'content']),
  fn('web_search', 'Search the web (DuckDuckGo). Returns top results.', { query: str }, ['query']),
  fn('fetch_url', 'Fetch a web page and return its text.', { url: str }, ['url']),
  fn('spawn_agent', 'Run a sub-agent on a self-contained task and get its final answer. Call several in one turn to run them in parallel.', { task: str, label: str }, ['task']),
  fn('open_app', 'Open an application, file, folder or URL. Pass an app name (e.g. "discord"), a full path, or a URL. Prefer this over run_command to launch things.', { name_or_path: str }, ['name_or_path']),
  fn('screenshot', 'Take a screenshot of the primary screen (you will receive the image).', {}, []),
  fn('mouse_click', 'Click at real screen pixel coordinates (needs user approval).', { x: { type: 'number' }, y: { type: 'number' }, button: { type: 'string', enum: ['left', 'right'] }, double: { type: 'boolean' } }, ['x', 'y']),
  fn('type_text', 'Type text into the focused window (needs user approval).', { text: str }, ['text']),
  fn('press_keys', 'Press keys using SendKeys syntax, e.g. "^c", "{ENTER}", "%{TAB}" (needs user approval).', { keys: str }, ['keys']),
  fn('scroll', 'Scroll the mouse wheel at screen coordinates; positive amount = down (needs user approval).', { x: { type: 'number' }, y: { type: 'number' }, amount: { type: 'number' } }, ['x', 'y', 'amount']),
  fn('plan', 'Write your plan for a task with more than one action. Call it FIRST. Each step = ONE tool action written as "<tool> <what>", e.g. ["open_app Discord", "wait 4", "focus_window Discord", "press_keys ^k", "type_text ahmed", "press_keys {ENTER}", "type_text yo", "press_keys {ENTER}", "screenshot to confirm"]. Copy a recipe from your built-in know-how when one fits. Max 10 steps.', { steps: { type: 'array', items: { type: 'string' } } }, ['steps']),
  fn('step', 'Mark a plan step (1-based index) as done or blocked after you worked on it. Returns the updated checklist.', { index: { type: 'number' }, status: { type: 'string', enum: ['done', 'blocked'] }, note: str }, ['index', 'status']),
  fn('focus_window', 'Bring the first visible window whose title contains this text (case-insensitive) to the front. Returns the matched title, or "not found" plus the visible window titles.', { title: str }, ['title']),
  fn('list_windows', 'List visible top-level window titles with their process names.', {}, []),
  fn('wait', 'Sleep for a few seconds (max 15), e.g. while an app is loading.', { seconds: { type: 'number' } }, ['seconds']),
  fn('memory', 'Save/update/remove a lasting fact about the user in long-term memory. add appends a line; replace swaps the line containing `old` with `text`; remove deletes the line containing `text`. scope "project" (Code mode only) writes BOB.md in the working folder.', { action: { type: 'string', enum: ['add', 'replace', 'remove'] }, text: str, old: str, scope: { type: 'string', enum: ['user', 'project'] } }, ['action', 'text']),
  fn('load_skill', 'Load the full instructions of an available skill by name.', { name: str }, ['name']),
];
const NO_DUP_GUARD = new Set(['screenshot', 'wait', 'list_windows', 'press_keys']);
let shotFactor = 1; // image -> real screen pixels for the latest screenshot
const BAD_RESULT_RE = /^NOT SENT|^not focused|^IGNORED|^exit code: [1-9]|\(no output|^Already tried|not recognized|Search failed|^not found|denied|^Error/mi;
const TOOL_NAME_RE =/\b(open_app|focus_window|press_keys|type_text|mouse_click|scroll|wait|screenshot|write_file|read_file|run_command|web_search|fetch_url|calculate|list_dir|list_windows|spawn_agent|memory)\b/;
const PARALLEL = new Set(['spawn_agent', 'antigravity_agent']);
function toolList(ctx) {
  // ponytail: 'step' stays implemented but is not offered: small models tick-spam it instead of acting
  const t = TOOLS.filter((x) => x.function.name !== 'step' && (x.function.name !== 'spawn_agent' || !ctx.agent));
  if (agyModelList.length) {
    t.push(fn('antigravity_agent', 'Hire an Antigravity CLI agent with full PC permissions for heavy work (e.g. Gemini for big reading jobs). Runs up to 20 min; call several in one turn to run them in parallel. Available models: ' +
      agyModelList.map((m) => m.id).join(', '), { task: str, model: { type: 'string', enum: agyModelList.map((m) => m.id) } }, ['task', 'model']));
  }
  return t;
}

const trunc = (s, n) => (s.length > n ? s.slice(0, n) + `\n...[truncated ${s.length - n} chars]` : s);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36';

// Web goes through a hidden real Chromium window: plain fetch() gets bot-walled by DuckDuckGo/Bing.
const PAGE_TEXT_JS = `(document.title + '\\n\\n' + (document.body ? document.body.innerText : '')).replace(/\\n{3,}/g, '\\n\\n')`;
async function renderPage(url, js, settleMs = 800) {
  const w = new BrowserWindow({ show: false, webPreferences: { partition: 'persist:bobweb', sandbox: true } });
  w.webContents.setAudioMuted(true);
  try {
    await Promise.race([w.loadURL(url).catch(() => {}), sleep(20000)]); // ERR_ABORTED on redirects is fine
    await sleep(settleMs);
    return await w.webContents.executeJavaScript(js);
  } finally { w.destroy(); }
}
const BING_JS = `[...document.querySelectorAll('#b_results > li.b_algo')].slice(0, 8).map(li => {
  const a = li.querySelector('h2 a'); const p = li.querySelector('.b_caption p, p');
  return { t: a ? a.innerText : '', u: a ? a.href : '', s: p ? p.innerText : '' };
})`;
const DDG_JS = `[...document.querySelectorAll('article[data-testid=result]')].slice(0, 8).map(r => {
  const a = r.querySelector('a[data-testid=result-title-a]'); const s = r.querySelector('[data-result=snippet]');
  return { t: a ? a.innerText : '', u: a ? a.href : '', s: s ? s.innerText : '' };
})`;
function unwrapBing(u) {
  try { const x = new URL(u); const v = x.searchParams.get('u'); if (x.pathname.startsWith('/ck/') && v) return Buffer.from(v.slice(2), 'base64url').toString(); } catch {}
  return u;
}
async function webSearch(q) {
  // ponytail: DDG first (Bing serves junk to cookieless sessions); swap in a search API key if both start failing
  const tries = [['https://duckduckgo.com/?ia=web&q=', DDG_JS], ['https://www.bing.com/search?setlang=en-US&q=', BING_JS]];
  for (const [base, js] of tries) {
    try {
      const r = (await renderPage(base + encodeURIComponent(q), js, 1500)).filter((x) => x.t && x.u);
      if (r.length) return r.map((x) => ({ ...x, u: unwrapBing(x.u), s: x.s.replace(/\s+/g, ' ').trim() }));
    } catch {}
  }
  return [];
}

function cleanHtml(s) {
  return s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

// Small models wrap PowerShell in PowerShell and reach for dead tools; fix the common ones before running.
function normalizeCommand(c) {
  c = String(c || '').trim();
  const m = c.match(/^(?:powershell(?:\.exe)?|pwsh)\s+(?:-NoProfile\s+)?-(?:c|command)\s+(["'])([\s\S]*)\1$/i);
  if (m) c = m[2].replace(/\\"/g, '"');
  // cmd's `start "" <x>` / `start <x>` -> Start-Process (in PowerShell `start ""` fails)
  const st = c.match(/^start\s+(?:""\s+)?(.+)$/i);
  if (st) c = 'Start-Process ' + st[1];
  return c;
}
function runPowershell(command, cwd, signal) {
  command = normalizeCommand(command);
  const tool = (command.match(/^(\w+)\b/) || [])[1];
  if (tool && TOOLS.some((t) => t.function.name === tool)) {
    return Promise.resolve(`exit code: 1\n[stderr]\n"${tool}" is one of YOUR tools, not a PowerShell command. Call the ${tool} tool directly (not through run_command).`);
  }
  if (/(^|[\s|;])wmic\b/i.test(command)) return Promise.resolve('exit code: 1\n[stderr]\nwmic is removed on this PC. Use Get-CimInstance / Get-PSDrive instead.');
  return new Promise((resolve) => {
    let out = '', err = '', note = '';
    const full = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ' + command;
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', full], { cwd, windowsHide: true });
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    const kill = () => killTree(p.pid);
    const timer = setTimeout(() => { note += '\n[timed out after 120s]'; kill(); }, 120000);
    const onAbort = () => { note += '\n[aborted]'; kill(); };
    signal.addEventListener('abort', onAbort, { once: true });
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => { err += 'spawn error: ' + e.message; });
    p.on('close', (code) => {
      clearTimeout(timer); signal.removeEventListener('abort', onAbort);
      // stderr first so the model sees errors before long stdout
      let r = 'exit code: ' + code;
      if (err.trim()) r += '\n[stderr]\n' + trunc(err, 8000);
      if (out.trim()) r += '\n[stdout]\n' + out;
      else if (!err.trim()) r += '\n(no output: the command printed nothing. Pipe to | Out-String or use Select-Object; do not rerun the same thing.)';
      resolve(trunc(r + note, 20000));
    });
  });
}

// computer control via control.ps1 (JSON in env, so no quoting problems)
function runControl(obj) {
  return new Promise((resolve) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'control.ps1')],
      { windowsHide: true, env: { ...process.env, BOB_CTL: JSON.stringify(obj) } });
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d));
    const timer = setTimeout(() => killTree(p.pid), 20000);
    p.on('error', (e) => { err += e.message; });
    p.on('close', async (code) => {
      clearTimeout(timer);
      await sleep(400);
      resolve(code === 0 ? out.trim() || 'done' : 'Error: ' + (err.trim() || out.trim() || 'exit ' + code));
    });
  });
}

async function takeScreenshot() {
  const d = screen.getPrimaryDisplay();
  const realW = Math.round(d.size.width * d.scaleFactor), realH = Math.round(d.size.height * d.scaleFactor);
  const k = Math.min(1, 1280 / Math.max(realW, realH)); // ~900 image tokens, ~9s on the local model
  const srcs = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(realW * k), height: Math.round(realH * k) } });
  const src = srcs.find((x) => String(x.display_id) === String(d.id)) || srcs[0];
  if (!src) throw new Error('no screen source');
  const sz = src.thumbnail.getSize();
  const factor = Math.round((realW / sz.width) * 1000) / 1000;
  return { image: src.thumbnail.toDataURL(), w: sz.width, h: sz.height, factor };
}

// open_app: path/URL directly, else best-matching Start Menu / Desktop shortcut
function findLnks(dir, depth, out) {
  let ds; try { ds = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ds) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < 5) findLnks(f, depth + 1, out); }
    else if (/\.lnk$/i.test(e.name)) out.push({ file: f, name: e.name.replace(/\.lnk$/i, '') });
  }
  return out;
}
async function openApp(q) {
  q = String(q || '').trim().replace(/^"|"$/g, '');
  if (!q) return 'Error: name_or_path is empty.';
  if (/^[a-z][a-z0-9+.-]+:/i.test(q) && !/^[a-z]:[\\/]/i.test(q)) { await shell.openExternal(q); return 'Opened URL: ' + q; }
  const ex = path.resolve(q);
  if (/[\\/]/.test(q) && fs.existsSync(ex)) {
    const e = await shell.openPath(ex);
    return e ? 'Error: ' + e : 'Opened: ' + ex;
  }
  const roots = [path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(process.env.ProgramData || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'), app.getPath('desktop')];
  const all = []; for (const r of roots) if (r) findLnks(r, 0, all);
  const lq = q.toLowerCase().replace(/\.(exe|lnk)$/, '');
  const score = (n) => { n = n.toLowerCase(); return n === lq ? 3 : n.startsWith(lq) ? 2 : n.includes(lq) ? 1 : 0; };
  const best = all.map((x) => ({ ...x, s: score(x.name) })).filter((x) => x.s).sort((a, b) => b.s - a.s || a.name.length - b.name.length)[0];
  if (best) {
    const e = await shell.openPath(best.file);
    return e ? 'Error: ' + e : 'Opened "' + best.name + '" (' + best.file + ')';
  }
  // ponytail: "closest" = names sharing the first letter, then the rest alphabetically; no fuzzy distance
  const names = [...new Set(all.map((x) => x.name))].sort();
  const near = names.filter((n) => n[0].toLowerCase() === lq[0]).concat(names).filter((n, i, arr) => arr.indexOf(n) === i).slice(0, 10);
  return 'NOT FOUND: no app, file or shortcut matched "' + q + '". Tell the user it is not installed / not found. Do NOT open a different app on your own; you may list these names in case one is what they meant: ' + (near.join(', ') || '(none)');
}

const pendingApprovals = new Map(); // approvalId -> { convId, name, resolve }
const chatApproved = new Map(); // convId -> Set of tool names approved for the rest of the chat (in memory)
let approvalSeq = 0;
// Bob may NEVER delete or wipe anything, anywhere: no approval can unlock it.
// Also catches the usual bypasses: script files containing deletes, encoded commands, Invoke-Expression.
const DESTRUCTIVE_RE = new RegExp([
  '(^|[\\s|;&(`{\'"])(remove-item|rm|del|erase|rd|rmdir|ri|clear-content|clc|clear-item|cli|clear-recyclebin|format-volume|format|clear-disk|initialize-disk|remove-partition|cipher|diskpart|sdelete|takeown|vssadmin|wbadmin|bcdedit|shred|unlink|remove-itemproperty|rp)(\\s|$|\\.exe|[;|)}\'"])',
  '::delete\\s*\\(', '\\.delete\\s*\\(', 'deletefile', '-delete\\b', 'deletetree', 'rmtree', 'os\\.(remove|unlink|rmdir|removedirs)\\b',
  '\\.unlink\\s*\\(', '\\bfs\\.(rm|rmdir|unlink)(sync)?\\b', 'rimraf', 'robocopy[^|;]*\\/(mir|purge|move)\\b', '\\bgit\\s+(clean|reset\\s+--hard)',
  '(^|\\s)-e(nc|ncodedcommand)?\\s', 'invoke-expression', '(^|[\\s|;(])iex(\\s|$|\\()', 'frombase64string', 'set-content[^|;]*-value\\s*(\'\'|""|\\$null)',
].join('|'), 'i');
const SCRIPT_EXT_RE = /\.(ps1|psm1|bat|cmd|vbs|js|py|sh)$/i;
const BLOCKED_MSG = 'BLOCKED: Bob is not allowed to delete, wipe or overwrite-to-empty anything, anywhere, in any way (no scripts, no workarounds). Do not retry. Tell the user to do it themselves.';
function isDestructive(cmd, cwd) {
  if (DESTRUCTIVE_RE.test(cmd)) return true;
  // running a script file? check what is inside it too
  for (const m of String(cmd).matchAll(/[^\s"'&;|]+\.(?:ps1|psm1|bat|cmd|vbs|js|py|sh)\b/gi)) {
    try { if (DESTRUCTIVE_RE.test(fs.readFileSync(path.resolve(cwd || '.', m[0]), 'utf8'))) return true; } catch {}
  }
  return false;
}
function askApproval(ctx, name, args, toolCallId) {
  if (S.autoApprove || (chatApproved.get(ctx.convId) || new Set()).has(name)) return Promise.resolve(true);
  const approvalId = 'ap' + Date.now() + '_' + ++approvalSeq;
  return new Promise((resolve) => {
    pendingApprovals.set(approvalId, { convId: ctx.convId, name, resolve });
    emit(ctx, { type: 'approval', approvalId, toolCallId, name, args });
  });
}

async function execTool(ctx, name, args, callId) {
  const abs = (p) => path.resolve(ctx.workdir, String(p || '.'));
  if (SELFTEST && SELFTEST_DENY.has(name)) return 'Denied in selftest';
  try {
    switch (name) {
      case 'memory':
        return memoryTool(ctx, args);
      case 'run_command': {
        const cwd = args.cwd ? abs(args.cwd) : ctx.workdir;
        if (isDestructive(normalizeCommand(args.command), cwd)) return BLOCKED_MSG;
        if (!(await askApproval(ctx, name, args, callId))) return 'User denied this action.';
        return await runPowershell(args.command, cwd, ctx.signal);
      }
      case 'write_file': {
        const f = abs(args.path);
        if (SCRIPT_EXT_RE.test(f) && DESTRUCTIVE_RE.test(String(args.content ?? ''))) return BLOCKED_MSG;
        if (!(await askApproval(ctx, name, args, callId))) return 'User denied this action.';
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, String(args.content ?? ''));
        return `Wrote ${Buffer.byteLength(String(args.content ?? ''))} bytes to ${f}`;
      }
      case 'calculate': {
        const e = String(args.expression || '').replace(/\^/g, '**').replace(/,/g, '');
        // whitelist: numbers, operators, parens only, so Function() can't reach anything else
        if (!/^[\d\s+\-*/().%]+$/.test(e)) return 'Only numbers and + - * / % ( ) ^ are allowed.';
        try { return String(Function('"use strict";return (' + e + ')')()); } catch { return 'Invalid expression.'; }
      }
      case 'open_app': {
        const r = await openApp(args.name_or_path);
        // the app just opened becomes the target for keys/clicks (window titles usually contain the app name)
        if (/^Opened/.test(r) && !/[\/:]/.test(String(args.name_or_path))) ctx.target = String(args.name_or_path);
        return r;
      }
      case 'plan': {
        let st = args.steps;
        if (typeof st === 'string') { try { st = JSON.parse(st); } catch { st = st.split(/\r?\n/); } } // ponytail: small models sometimes send a string
        st = (Array.isArray(st) ? st : []).map((x) => String(x).replace(/^\s*\d+[.)]\s*/, '').trim()).filter(Boolean).slice(0, 10);
        if (!st.length) return 'Error: plan needs a "steps" array of short strings.';
        ctx.plan = st.map((text) => ({ text, status: 'open' }));
        emit(ctx, { type: 'plan', steps: ctx.plan.map((x) => ({ text: x.text, status: x.status })) });
        return 'Plan saved.\n' + planText(ctx.plan) +
          '\nCheck it against the request before acting: every detail in the right step (WHO goes where the name/search goes, the MESSAGE goes in the chat box, no empty type_text). If something is misplaced, call plan again; otherwise do step 1.' +
          '\nOnly say something was sent/saved/done if your last screenshot clearly shows it (e.g. your exact message text in the chat). If unsure, say what you see.';
      }
      case 'step': {
        if (!ctx.plan) return 'Error: no plan yet. Call plan first.';
        const i = Math.round(Number(args.index));
        if (!(i >= 1 && i <= ctx.plan.length)) return `Error: index must be 1-${ctx.plan.length}.`;
        // Bob ticks steps itself when the matching tool runs (autoTick); the model can only mark a step blocked
        if (args.status !== 'blocked') {
          const nx = ctx.plan.findIndex((x) => x.status === 'open');
          // IGNORED counts as a failed call, so tick-spam runs into the failure budget instead of looping
          return nx >= 0 ? `IGNORED: you can't tick steps; Bob ticks them when their tool succeeds. Step ${nx + 1} "${ctx.plan[nx].text}" is next: call that tool now.` : 'All steps are finished: give the final answer.';
        }
        ctx.plan[i - 1].status = 'blocked';
        ctx.plan[i - 1].note = args.note ? String(args.note).slice(0, 200) : undefined;
        emit(ctx, { type: 'plan', steps: ctx.plan.map((x) => ({ text: x.text, status: x.status })) });
        const nx = ctx.plan.findIndex((x) => x.status === 'open');
        return planText(ctx.plan) + (nx >= 0 ? `\nNext: step ${nx + 1}.` : '\nAll steps are finished: give the final answer.');
      }
      case 'wait': {
        const sec = Math.min(15, Math.max(0, Number(args.seconds) || 1));
        await sleep(sec * 1000);
        return `Waited ${sec}s.`;
      }
      case 'focus_window':
      {
        const r = await runControl({ action: 'focus', title: String(args.title || '') });
        if (/^focused:/.test(r)) ctx.target = String(args.title || ''); // keys/clicks are re-aimed at this window
        return r;
      }
      case 'list_windows':
        return await runControl({ action: 'windows' });
      case 'screenshot': {
        const sc = await takeScreenshot();
        shotFactor = sc.factor;
        return { image: sc.image, text: `Screenshot taken (${sc.w}x${sc.h}). For mouse_click/scroll use x/y exactly as they appear in this image; Bob converts them to screen pixels.` };
      }
      case 'mouse_click': case 'type_text': case 'press_keys': case 'scroll': {
        if (!(await askApproval(ctx, name, args, callId))) return 'User denied this action.';
        const act = { mouse_click: 'click', type_text: 'type', press_keys: 'keys', scroll: 'scroll' }[name];
        // ponytail: small models botch the image->screen math, so Bob scales the last screenshot's coords itself
        const sx = (v) => (v == null ? v : Math.round(Number(v) * shotFactor));
        return await runControl({ action: act, x: sx(args.x), y: sx(args.y), button: args.button, double: !!args.double, text: args.text, keys: args.keys, amount: args.amount, target: ctx.target || '' });
      }
      case 'read_file':
        return trunc(fs.readFileSync(abs(args.path), 'utf8'), 20000);
      case 'list_dir':
        return fs.readdirSync(abs(args.path), { withFileTypes: true })
          .map((d) => (d.isDirectory() ? d.name + '/' : d.name)).join('\n') || '(empty)';
      case 'web_search': {
        const res = await webSearch(String(args.query || ''));
        return res.length
          ? res.map((r, i) => `${i + 1}. ${r.t}\n   ${r.u}\n   ${r.s}`).join('\n')
          : 'Search failed: no results from Bing or DuckDuckGo. Do NOT retry this search. Use fetch_url on a known site instead (for news: https://news.google.com/rss/search?q=<topic>), or tell the user.';
      }
      case 'fetch_url': {
        try { return trunc(await renderPage(String(args.url), PAGE_TEXT_JS, 1200), 20000); } catch {}
        // ponytail: plain fetch fallback when the hidden browser fails (timeouts, downloads)
        const r = await fetch(args.url, { headers: { 'User-Agent': UA }, signal: ctx.signal });
        const html = await r.text();
        const txt = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<\/(p|div|li|h\d|tr|br)>/gi, '\n');
        return trunc(cleanHtml(txt), 20000);
      }
      case 'load_skill': {
        const sk = scanSkills().find((x) => x.name === String(args.name));
        return sk ? sk.body + '\n\nSkill folder: ' + sk.dir : 'Unknown skill: ' + args.name;
      }
      case 'antigravity_agent': {
        if (!agyModelList.some((m) => m.id === args.model)) return 'Unknown model. Available: ' + agyModelList.map((m) => m.id).join(', ');
        if (!(await askApproval(ctx, name, args, callId))) return 'User denied this action.';
        return trunc((await runAgy({ task: String(args.task || ''), model: args.model, cwd: ctx.workdir, signal: ctx.signal })) || '(no output)', 20000);
      }
      case 'spawn_agent': {
        if (ctx.agent) return 'Sub-agents cannot spawn further agents.'; // depth 1 only
        const label = args.label || 'agent';
        // sub-agents get 3 minutes and 5 tools, then must answer with what they have
        const ac = new AbortController();
        const onParent = () => ac.abort();
        ctx.signal.addEventListener('abort', onParent, { once: true });
        const timer = setTimeout(() => ac.abort(), 180000);
        try {
          const out = await runLoop({ ...ctx, agent: label, plan: null, signal: ac.signal, maxTools: 5 },
            [{ role: 'system', content: systemPrompt(ctx.mode, ctx.workdir) + '\n\nYou are a sub-agent: do only this task in at most 5 tool calls, then reply with a concise final answer (include source URLs).' },
             { role: 'user', content: String(args.task || '') }], false);
          return out || (ac.signal.aborted ? 'Sub-agent ran out of time without an answer.' : '(no answer)');
        } finally { clearTimeout(timer); ctx.signal.removeEventListener('abort', onParent); }
      }
      default:
        return 'Unknown tool: ' + name;
    }
  } catch (e) {
    return 'Error: ' + (e.message || e);
  }
}

// ---------------------------------------------------------------- LLM loop
// After a work tool succeeds, tick the first open step it satisfies: a step naming that tool, or a step naming no tool.
// Open "wait"/"screenshot" steps before it are ticked too (skipping a wait is harmless).
function autoTick(ctx, name) {
  if (!ctx.plan) return;
  for (let i = 0; i < ctx.plan.length; i++) {
    const s = ctx.plan[i];
    if (s.status !== 'open') continue;
    const named = (s.text.match(TOOL_NAME_RE) || [])[0];
    if (!named || named === name) {
      for (let j = 0; j < i; j++) if (ctx.plan[j].status === 'open' && /\b(wait|screenshot)\b/.test(ctx.plan[j].text)) ctx.plan[j].status = 'done';
      s.status = 'done';
      emit(ctx, { type: 'plan', steps: ctx.plan.map((x) => ({ text: x.text, status: x.status })) });
      return;
    }
    if (!/\b(wait|screenshot)\b/.test(s.text)) return; // ponytail: only waits/screenshots may be skipped over
  }
}
// Small models often write the plan as text ("[plan] 1. ... [/plan]" or a numbered list) instead of calling plan.
function planFromText(t) {
  const blk = (String(t).match(/\[plan\]([\s\S]*?)(\[\/plan\]|$)/i) || [])[1] || t;
  const st = [...String(blk).matchAll(/^\s*\d+[.)]\s+(.+)$/gm)].map((m) => m[1].trim()).slice(0, 10);
  return st.length >= 2 ? st : null;
}
function planText(plan) {
  return plan.map((x, i) => `${i + 1}. [${x.status === 'done' ? 'x' : x.status === 'blocked' ? '!' : ' '}] ${x.text}${x.note ? ' (' + x.note + ')' : ''}`).join('\n');
}
// ponytail: crude keyword heuristic for "the user asked for several actions"
const ACT_WORDS = /\b(send|text|message|type|write|click)\b/;
const ACT_VERBS = /\b(open|make|create|put|list|find|search|show|calculate|save|run|download|install|read|copy|move|delete|rename|send|text|message|type|write|click)\b/g;
function looksMultiStep(t) {
  t = String(t || '').toLowerCase();
  if (ACT_WORDS.test(t)) return true;
  return /( and | then |,)/.test(t) && (t.match(ACT_VERBS) || []).length >= 2;
}
function lastUserText(msgs) {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role !== 'user') continue;
    const t = typeof m.content === 'string' ? m.content : (Array.isArray(m.content) ? m.content.map((p) => p.text || '').join(' ') : '');
    if (t.trim() && t.trim() !== '[screenshot]') return t;
  }
  return '';
}

function emit(ctx, ev) {
  const o = { conversationId: ctx.convId, ...ev };
  if (ctx.agent) o.agent = ctx.agent;
  send('event', o);
}

function systemPrompt(mode, workdir, viaAgy) {
  const now = new Date();
  let s = 'You are Bob, a helpful assistant running on the user\'s Windows PC. Use tools when useful.' +
    `\n\nSystem facts: OS Windows 10. Username: ${os.userInfo().username}. Home: ${os.homedir()}. Desktop: ${app.getPath('desktop')}. Documents: ${app.getPath('documents')}. Downloads: ${app.getPath('downloads')}. Current date/time: ${now.toLocaleString()} (${Intl.DateTimeFormat().resolvedOptions().timeZone}).` +
    '\nrun_command runs **PowerShell** (not cmd): do not use cmd syntax like start "" or cmd /c. To open apps or files use the open_app tool. If a tool call fails twice, stop retrying and explain to the user.' +
    '\n\nStyle: be short, direct and plain. Think briefly. Never pretend or guess what a tool returned, what a page says, or what an image shows: if a tool fails or an image was omitted, say so in one sentence. Answer from tool results only; when you used web results, end with "Sources:" and the URLs.' +
    '\nUse tools only when you actually need them. For math always use the calculate tool (never mental math). NEVER use a tool for: greetings or chit-chat, well-known facts (capitals, definitions), the date/time (it is above), or anything already in your memory below. Don\'t list your abilities unless asked.';
  if (!viaAgy) {
    s += '\n\n## How to work' +
      '\n- For any task with more than one action: first call `plan` with 2-7 concrete steps, then do them one by one by calling the real tool for each (open_app, wait, focus_window, press_keys, type_text, write_file...). Bob ticks each step automatically when its tool succeeds (you never tick steps yourself). Keep going until all are done. Opening an app is never the whole task. Greetings, questions and single-action requests need no plan.' +
      '\n- After every GUI action, verify: take a screenshot (or list_windows) and check it worked before the next step. If it didn\'t, try a different way (max 2 tries per step), then mark the step blocked.' +
      '\n- GUI tactics: open_app, wait 3, focus_window, then prefer keyboard shortcuts (press_keys) over clicking. Click only when no shortcut exists, using coordinates from a fresh screenshot. type_text and press_keys go to whichever window has focus (their result names it): if it is the wrong one, focus_window again.' +
      '\n- Ask the user only when information is missing (e.g. which friend, what message). Do not ask permission for each step: the app already asks for approval.' +
      '\n- If an action comes back denied, do NOT retry it or anything after it that depends on it: mark that step blocked and tell the user it was denied. Never claim you did something that was denied or failed.' +
      '\n- If a step was denied or is blocked, say so plainly in the final answer; never claim it was done.' +
      '\n- When done, reply in 1-3 short sentences: what you did and the result.' +
      '\n- Questions get their answer in the chat itself. Only write files or open apps when the user asked for that.';
  }
  if (mode === 'code') s += `\n\nYou are a coding agent. The project / work folder is: ${workdir}. "The folder", "work folder", "here" and relative paths all mean this folder: create and read files there unless the user names another path. Read before you edit; keep changes minimal.`;
  if (!viaAgy) s += '\n\nWhen the user tells you something lasting about themselves, their preferences, projects, setup or how they want you to behave, save it with the memory tool right away (one short line, no duplicates). Don\'t save one-off chit-chat. Use what you remember without announcing it.';
  const um = capNewest(readText(MEM_FILE).trim(), 6000);
  if (um) s += '\n\n## What you remember about the user (already saved: never add these again; when asked about them, answer straight from here with no tools)\n' + um;
  if (mode === 'code' && workdir) {
    const pm = capNewest(readText(path.join(workdir, 'BOB.md')).trim(), 6000);
    if (pm) s += '\n\n## Project memory\n' + pm;
  }
  const all = scanSkills();
  // Always-on skills ("always: true" in frontmatter, or ticked in Settings) are baked into the prompt: no load_skill needed.
  const core = new Set(Array.isArray(S.coreSkills) ? S.coreSkills : []);
  const on = all.filter((x) => x.always || core.has(x.name));
  if (on.length) {
    let budget = 9000; // ponytail: ~2.5K tokens of a 32K local context; trim skills, don't drop memory
    s += '\n\n## Built-in know-how (you already know this, follow it without loading anything)';
    for (const x of on) { const b = trunc(x.body, Math.max(0, budget)); budget -= b.length; if (b) s += `\n\n### ${x.name}\n${b}`; }
  }
  const sk = all.filter((x) => !on.includes(x));
  if (sk.length) {
    s += viaAgy
      ? '\n\nAvailable skills (read the SKILL.md in the folder when a task matches):\n' + sk.map((x) => '- ' + x.name + ': ' + x.description + ' (' + path.join(x.dir, 'SKILL.md') + ')').join('\n')
      : '\n\nAvailable skills (only for tasks that clearly match):\n' + sk.map((x) => '- ' + x.name + ': ' + String(x.description).slice(0, 140)).join('\n') + '\nCall load_skill when a task matches one.';
  }
  if (!viaAgy && agyModelList.length) {
    s += '\n\nYou can hire Antigravity agents with antigravity_agent for heavy work (e.g. Gemini for big reading jobs). Models: ' +
      agyModelList.map((m) => m.id).join(', ') + '. Several can run in parallel.';
  }
  return s;
}

function endpoint() {
  const p = S.provider;
  const base = p === 'custom' ? S.customBaseUrl.replace(/\/+$/, '') : BASE[p];
  return { url: base + '/chat/completions', key: S.keys[p] || '', model: S.models[p] || (p === 'local' ? 'local' : '') };
}

// Splits <think>...</think> out of content: think text -> thinking events, rest -> delta + acc.content.
function feedContent(ctx, acc, chunk, final) {
  acc.pend = (acc.pend || '') + chunk;
  for (;;) {
    const tag = acc.mode === 'think' ? '</think>' : '<think>';
    const i = acc.pend.indexOf(tag);
    const put = (t) => {
      if (!t) return;
      if (acc.mode === 'think') emit(ctx, { type: 'thinking', text: t });
      else { acc.content += t; emit(ctx, { type: 'delta', text: t }); }
    };
    if (i >= 0) { put(acc.pend.slice(0, i)); acc.pend = acc.pend.slice(i + tag.length); acc.mode = acc.mode === 'think' ? 'text' : 'think'; continue; }
    // hold back a possible partial tag at the end
    let keep = 0;
    if (!final) for (let n = Math.min(tag.length - 1, acc.pend.length); n > 0; n--) if (tag.startsWith(acc.pend.slice(-n))) { keep = n; break; }
    put(acc.pend.slice(0, acc.pend.length - keep)); acc.pend = acc.pend.slice(acc.pend.length - keep);
    return;
  }
}

const NO_VISION = '[image omitted: local model has no vision projector — add the mmproj .gguf to models/]';
function stripImages(msgs) {
  return msgs.map((m) => (Array.isArray(m.content)
    ? { ...m, content: m.content.map((p) => (p && p.type === 'image_url' ? { type: 'text', text: NO_VISION } : p)) } : m));
}

// Streams one completion; mutates acc = {content, calls} as data arrives so aborts keep partial text.
async function streamChat(ctx, msgs, acc, tools) {
  const ep = endpoint();
  if (!ep.model) throw new Error(`No model name set for provider "${S.provider}" (Settings).`);
  if (S.provider === 'local' && model.state !== 'ready') throw new Error(`Local model is not ready (state: ${model.state}).`);
  const headers = { 'Content-Type': 'application/json' };
  if (ep.key) headers.Authorization = 'Bearer ' + ep.key;
  const body = { model: ep.model, messages: S.provider === 'local' && !model.vision ? stripImages(msgs) : msgs, stream: true };
  // Qwen thinking makes a 4B model slow and loopy; off unless the user turns it on
  if (S.provider === 'local') body.chat_template_kwargs = { enable_thinking: !!S.localThinking };
  if (tools) body.tools = toolList(ctx);
  const r = await fetch(ep.url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctx.signal });
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${trunc(await r.text(), 500)}`);
  const reader = r.body.getReader();
  acc.mode = 'text'; acc.pend = '';
  const td = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += td.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      let j; try { j = JSON.parse(data); } catch { continue; }
      if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
      const d = j.choices && j.choices[0] && j.choices[0].delta;
      if (!d) continue;
      const rc = d.reasoning_content || d.reasoning;
      if (rc && typeof rc === 'string') emit(ctx, { type: 'thinking', text: rc });
      if (d.content) feedContent(ctx, acc, d.content);
      for (const tc of d.tool_calls || []) {
        const c = (acc.calls[tc.index ?? 0] ||= { id: '', name: '', args: '' });
        if (tc.id) c.id = tc.id;
        if (tc.function) {
          if (tc.function.name) c.name += tc.function.name;
          if (tc.function.arguments) c.args += tc.function.arguments;
        }
      }
    }
  }
  feedContent(ctx, acc, '', true);
}

// ---- per-chat memory: shrink old tool results, summarize old messages when near the context limit
const msgText = (m) => (typeof m.content === 'string' ? m.content
  : Array.isArray(m.content) ? m.content.map((p) => (p && p.type === 'image_url' ? '[image]' : (p && p.text) || '')).join(' ') : '');
function estTokens(msgs) {
  let c = 0;
  for (const m of msgs) {
    if (typeof m.content === 'string') c += m.content.length;
    else if (Array.isArray(m.content)) for (const p of m.content) c += p && p.type === 'image_url' ? 3500 : String((p && p.text) || '').length; // image = 1000 tokens
    if (m.tool_calls) c += JSON.stringify(m.tool_calls).length;
  }
  return Math.ceil(c / 3.5);
}
function shrinkOld(msgs) {
  for (let i = 0; i < msgs.length - 10; i++) {
    const m = msgs[i];
    if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > 1500) m.content = trunc(m.content, 1500);
  }
}
async function maybeCompact(ctx, msgs, save) {
  if (ctx.noCompact) return;
  const budget = S.provider === 'local' ? S.ctxK * 1024 : 100000;
  if (estTokens(msgs) <= budget * 0.7) return;
  const body = msgs.slice(1);
  let cut = body.length - 6;
  while (cut > 0 && body[cut].role === 'tool') cut--; // never split a tool_call from its results
  if (cut < 1) return;
  const old = body.slice(0, cut);
  const lines = old.map((m) => (m.role === 'tool' ? 'Tool result: ' + trunc(msgText(m), 600)
    : (m.role === 'user' ? 'User: ' : 'Assistant: ') + trunc(msgText(m), 1500) +
      (m.tool_calls ? ' [called ' + m.tool_calls.map((c) => c.function.name + '(' + trunc(c.function.arguments || '', 150) + ')').join(', ') + ']' : '')));
  // ponytail: transcript is rendered as plain text and tail-capped so the summary request itself fits the context
  const transcript = lines.join('\n').slice(-Math.floor(budget * 3.5 * 0.5));
  const ep = endpoint();
  const headers = { 'Content-Type': 'application/json' };
  if (ep.key) headers.Authorization = 'Bearer ' + ep.key;
  const reqBody = { model: ep.model, stream: false, max_tokens: 700, messages: [{ role: 'user', content: transcript +
    '\n\n---\nSummarize this conversation so far for your own future reference: user goals, decisions, facts learned, files touched, open tasks. Bullet points, max 300 words.' }] };
  if (S.provider === 'local') reqBody.chat_template_kwargs = { enable_thinking: false };
  let sum = '';
  try {
    const r = await fetch(ep.url, { method: 'POST', headers, body: JSON.stringify(reqBody), signal: ctx.signal });
    if (!r.ok) return;
    const j = await r.json();
    sum = String(j.choices[0].message.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  } catch { return; }
  if (!sum) return;
  if (ctx.conv) ctx.conv.archive = (ctx.conv.archive || []).concat(old);
  msgs.splice(1, cut, { role: 'user', content: '[Summary of earlier conversation]\n' + sum }, { role: 'assistant', content: 'OK.' });
  if (estTokens(msgs) > budget * 0.7) ctx.noCompact = true; // recent messages alone are too big; don't loop
  emit(ctx, { type: 'compacted' });
  if (save) save();
}

// msgs: full message list incl. system. Pushes new messages onto it. Returns the final assistant text.
// persist: top-level only -> saves conversation after each step.
async function runLoop(ctx, msgs, persist, save) {
  let last = '', blocked = 0, used = 0, fails = 0, nudges = 0, askedFinish = false, note = null;
  const denied = new Set(), read = new Set();
  const recent = []; // keys of the last 3 calls in this turn
  for (let it = 0; it < 25; it++) {
    if (ctx.signal.aborted) break;
    shrinkOld(msgs);
    if (persist) await maybeCompact(ctx, msgs, save); // ponytail: sub-agents are short-lived, not compacted
    if (it === 0 && persist && !ctx.plan && looksMultiStep(lastUserText(msgs))) {
      note = '[Bob: this request has several actions. First call plan with the concrete steps, copying every detail the user gave (names, message text, file names) into the steps. Then do them one by one.]';
    }
    const acc = { content: '', calls: [] };
    // Tool budget: after 8 calls (20 once a plan exists) or 3 failed commands in a row, force a plain answer (no tools offered).
    const outOfBudget = used >= (ctx.maxTools || (ctx.plan ? 20 : 8)) || fails >= 3;
    const sendMsgs = outOfBudget
      ? [...msgs, { role: 'user', content: '[Bob system note: tool budget for this message is used up. Answer the user now in plain words with what you found, and say briefly what did not work. No more tools.]' }]
      : note ? [...msgs, { role: 'user', content: note }] : msgs; // nudge notes go to a copy only, never into history
    note = null;
    try {
      await streamChat(ctx, sendMsgs, acc, !outOfBudget);
    } catch (e) {
      if (ctx.signal.aborted) { if (acc.content) msgs.push({ role: 'assistant', content: acc.content }); break; }
      throw e;
    }
    if (!ctx.plan && persist && acc.content && looksMultiStep(lastUserText(msgs))) {
      const st = planFromText(acc.content);
      if (st) { ctx.plan = st.map((text) => ({ text, status: 'open' })); emit(ctx, { type: 'plan', steps: ctx.plan.map((x) => ({ text: x.text, status: x.status })) }); }
    }
    const calls = acc.calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || 'call_' + Date.now() + '_' + i }));
    const am = { role: 'assistant', content: acc.content || null };
    if (calls.length) am.tool_calls = calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args || '{}' } }));
    msgs.push(am);
    if (acc.content) last = acc.content;
    if (save) save();
    if (!calls.length) {
      if (!outOfBudget && !ctx.signal.aborted) {
        const open = ctx.plan ? ctx.plan.findIndex((x) => x.status === 'open') : -1;
        if (open >= 0 && nudges < 3 && !ctx.plan.some((x) => x.status === 'blocked')) {
          nudges++;
          note = `[Bob: not finished. Step ${open + 1} "${ctx.plan[open].text}" has not been done yet (its tool has not run). Do it now by calling the tool. Don't redo finished steps. If it truly can't be done, tell the user why in one sentence.]\n${planText(ctx.plan)}`;
          emit(ctx, { type: 'nudge', kind: 'plan', n: nudges });
          continue;
        }
        // ponytail: no plan -> one gentle check when a multi-action request ended after <=1 tool with a short reply
        if (persist && !ctx.plan && !askedFinish && used <= 1 && acc.content.length < 400 && looksMultiStep(lastUserText(msgs))) {
          askedFinish = true;
          note = '[Bob: did you fully finish what the user asked? If not, continue with tools; if yes, give the final answer.]';
          emit(ctx, { type: 'nudge', kind: 'finish', n: 1 });
          continue;
        }
      }
      break;
    }

    // run tools: spawn_agent in parallel (started immediately), the rest sequentially
    const images = [];
    const run = (c) => {
      let args = {}; try { args = JSON.parse(c.args || '{}'); } catch {}
      emit(ctx, { type: 'tool_call', id: c.id, name: c.name, args });
      // ponytail: screenshots are legitimately repeatable, so they skip the guard
      const key = c.name + '|' + JSON.stringify(args);
      // ponytail: GUI sequences legitimately repeat these (wait 1, {ENTER}), so they skip the guard; the tool budget still caps them
      // exempt tools may repeat twice in a row (wait 1, {ENTER}), not a third time
      const dup = NO_DUP_GUARD.has(c.name)
        ? c.name !== 'screenshot' && recent.length >= 2 && recent.slice(-2).every((k) => k === key)
        : recent.includes(key);
      recent.push(key); if (recent.length > 3) recent.shift();
      if (dup) {
        blocked++;
        const res = 'Already tried this exact call — it did not work. Try something different or tell the user.';
        emit(ctx, { type: 'tool_result', id: c.id, result: res });
        return Promise.resolve(res);
      }
      return (ctx.signal.aborted ? Promise.resolve('Aborted.') : execTool(ctx, c.name, args, c.id)).then((res) => {
        let image;
        if (res && typeof res === 'object') { image = res.image; res = res.text; }
        res = String(res);
        if (c.name !== 'plan' && c.name !== 'step' && !BAD_RESULT_RE.test(res)) autoTick(ctx, c.name);
        if (ctx.plan && /denied/i.test(res)) { // a denied action blocks its step; steps after it usually depend on it
          const s = ctx.plan.find((x) => x.status === 'open' && (x.text.match(TOOL_NAME_RE) || [])[0] === c.name) || ctx.plan.find((x) => x.status === 'open');
          if (s) { s.status = 'blocked'; s.note = 'denied'; emit(ctx, { type: 'plan', steps: ctx.plan.map((x) => ({ text: x.text, status: x.status })) }); }
        }
        const ev = { type: 'tool_result', id: c.id, result: trunc(res, 4000) };
        if (image) { ev.image = image; images.push(image); }
        emit(ctx, ev);
        return res;
      });
    };
    const results = new Array(calls.length);
    const par = calls.map((c, i) => (PARALLEL.has(c.name) ? run(c).then((r) => (results[i] = r)) : null));
    for (let i = 0; i < calls.length; i++) if (!par[i]) results[i] = await run(calls[i]);
    await Promise.all(par.filter(Boolean));
    used += calls.filter((c) => c.name !== 'plan' && c.name !== 'step').length; // bookkeeping calls are free
    for (let i = 0; i < calls.length; i++) {
      const bad = BAD_RESULT_RE.test(String(results[i]));
      fails = bad ? fails + 1 : 0;
      if (/denied/i.test(String(results[i]))) denied.add(calls[i].name);
      if (calls[i].name === 'fetch_url' && !BAD_RESULT_RE.test(String(results[i]))) {
        try { const u = JSON.parse(calls[i].args || '{}').url; if (u) read.add(String(u)); } catch {}
      }
    }
    calls.forEach((c, i) => msgs.push({ role: 'tool', tool_call_id: c.id, content: trunc(String(results[i]), 8000) }));
    // tool messages can't carry images on most servers: attach them as a user message after all tool results
    for (const img of images) msgs.push({ role: 'user', content: [{ type: 'text', text: '[screenshot]' }, { type: 'image_url', image_url: { url: img } }] });
    if (save) save();
    if (blocked >= 3) throw new Error('Stopped: Bob was repeating itself.');
  }
  // Honesty footer: the model must not hide denied actions; if its answer doesn't admit them, Bob says it.
  if (denied.size && !/den(y|ied)|block|couldn|could not|didn.t|unable|not able/i.test(last)) {
    const foot = `\n\n⚠ Not done: ${[...denied].join(', ')} ${denied.size > 1 ? 'were' : 'was'} denied, so that part didn't happen.`;
    emit(ctx, { type: 'delta', text: foot });
    const am = [...msgs].reverse().find((m) => m.role === 'assistant' && m.content);
    if (am) am.content += foot;
    last += foot;
  }
  // Plan footer: steps whose tool never ran did not happen, whatever the answer says.
  const undone = ctx.agent == null && ctx.plan ? ctx.plan.filter((x) => x.status !== 'done' && !/\b(wait|screenshot)\b/.test(x.text)) : [];
  if (undone.length && !denied.size) {
    const foot = `\n\n⚠ Not done: ${undone.map((x) => '"' + x.text + '"').join(', ')} never ran.`;
    emit(ctx, { type: 'delta', text: foot });
    const am = [...msgs].reverse().find((m) => m.role === 'assistant' && m.content);
    if (am) am.content += foot;
    last += foot;
  }
  // Sources footer: when pages were read but the answer cites none, list what was actually read.
  if (read.size && ctx.agent == null && !/https?:\/\//.test(last)) {
    const foot = '\n\nSources: ' + [...read].join(' · ');
    emit(ctx, { type: 'delta', text: foot });
    const am = [...msgs].reverse().find((m) => m.role === 'assistant' && m.content);
    if (am) am.content += foot;
    last += foot;
  }
  return last;
}

const running = new Map(); // convId -> AbortController

async function handleSend({ conversationId, mode, text, workdir, images }) {
  let conv;
  if (conversationId) conv = readConv(conversationId);
  else conv = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), mode, title: '', workdir: workdir || '', messages: [] };
  if (workdir) conv.workdir = workdir;
  conv.mode = mode || conv.mode;
  if (running.has(conv.id)) return { conversationId: conv.id };
  const ac = new AbortController();
  running.set(conv.id, ac);
  const ctx = { convId: conv.id, mode: conv.mode, workdir: conv.workdir || os.homedir(), signal: ac.signal, conv };

  if (!conv.title) { conv.title = String(text).slice(0, 40); }
  const sm = String(text).match(/^\/([\w.-]+)(?:\s+([\s\S]*))?$/);
  const skill = sm && scanSkills().find((x) => x.name === sm[1]);
  if (skill) text = 'Use this skill:\n' + skill.body + '\n\nUser request: ' + (sm[2] || '');
  const imgs = Array.isArray(images) ? images.filter((u) => typeof u === 'string' && u) : [];
  conv.messages.push({ role: 'user', content: imgs.length ? [{ type: 'text', text }, ...imgs.map((u) => ({ type: 'image_url', image_url: { url: u } }))] : text });
  saveConv(conv);

  (async () => {
    if (conv.messages.length === 1) emit(ctx, { type: 'title', title: conv.title });
    if (S.provider === 'antigravity') {
      try {
        const hist = conv.messages.slice(0, -1).filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content)
          .map((m) => (m.role === 'user' ? 'User: ' : 'Assistant: ') + m.content).join('\n\n');
        const task = systemPrompt(conv.mode, ctx.workdir, true) + '\n\n# Conversation so far\n' + (hist.slice(-60000) || '(none)') +
          '\n\n# New message\nUser: ' + text + (imgs.length ? ' [' + imgs.length + ' image(s) attached; not available to this provider]' : '') + '\n\nReply to the new message as the Assistant.';
        const ans = await runAgy({ task, model: S.models.antigravity || 'gemini-4-argon-high', cwd: ctx.workdir, signal: ctx.signal });
        if (ans) { emit(ctx, { type: 'delta', text: ans }); conv.messages.push({ role: 'assistant', content: ans }); }
        saveConv(conv);
        emit(ctx, { type: 'done' });
      } catch (e) {
        saveConv(conv);
        emit(ctx, { type: 'error', message: e.message || String(e) });
      } finally { running.delete(conv.id); }
      return;
    }
    // system prompt is prepended per request, not stored
    const msgs = [{ role: 'system', content: systemPrompt(conv.mode, ctx.workdir) }, ...conv.messages];
    const save = () => { conv.messages = msgs.slice(1); saveConv(conv); };
    try {
      await runLoop(ctx, msgs, true, save);
      save();
      emit(ctx, { type: 'done' });
    } catch (e) {
      save();
      emit(ctx, { type: 'error', message: e.message || String(e) });
    } finally {
      running.delete(conv.id);
      for (const [id, a] of pendingApprovals) if (a.convId === conv.id) { a.resolve(false); pendingApprovals.delete(id); }
    }
  })();
  return { conversationId: conv.id };
}

// ---------------------------------------------------------------- IPC
function sysInfo() {
  return new Promise((resolve) => {
    const info = { ramMB: Math.round(os.totalmem() / 1048576), cpus: os.cpus().length };
    execFile('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
      { windowsHide: true, timeout: 5000 }, (err, out) => {
        if (!err && out) {
          const [name, mem] = out.trim().split(/\r?\n/)[0].split(',').map((s) => s.trim());
          info.gpu = name; info.vramMB = Number(mem) || undefined;
        }
        resolve(info);
      });
  });
}

function registerIpc() {
  const h = ipcMain.handle.bind(ipcMain);
  h('getSettings', () => redacted());
  h('saveSettings', (_e, p) => saveSettings(p));
  h('restartModel', () => { startModel(); });
  h('modelStatus', () => modelStatus());
  h('systemInfo', () => sysInfo());
  h('listConversations', (_e, mode) => listConvs(mode));
  h('loadConversation', (_e, id) => {
    const c = readConv(id);
    return { id: c.id, mode: c.mode, title: c.title, workdir: c.workdir, messages: c.messages };
  });
  // to the Recycle Bin, so a deleted chat (and what Bob did in it) can still be looked at
  h('deleteConversation', (_e, id) => shell.trashItem(convFile(id)).catch(() => {}));
  h('send', (_e, a) => handleSend(a));
  h('stop', (_e, id) => {
    const ac = running.get(id);
    if (ac) ac.abort();
    for (const [aid, a] of pendingApprovals) if (a.convId === id) { a.resolve(false); pendingApprovals.delete(aid); }
  });
  h('approve', (_e, id, allowed, scope) => {
    const a = pendingApprovals.get(id);
    if (a) {
      pendingApprovals.delete(id);
      if (allowed && scope === 'chat') {
        if (!chatApproved.has(a.convId)) chatApproved.set(a.convId, new Set());
        chatApproved.get(a.convId).add(a.name);
      }
      a.resolve(!!allowed);
    }
  });
  h('pickFolder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  h('getMemory', () => readText(MEM_FILE));
  h('setMemory', (_e, t) => { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(MEM_FILE, String(t || '')); return true; });
  h('listSkills', () => listSkills());
  h('agyModels', () => agyModelList);
}

// ---------------------------------------------------------------- app
function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, title: 'Bob', backgroundColor: '#0a0a0b', autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true, nodeIntegration: false,
    },
  });
  win.loadFile(path.join(ROOT, 'index.html'));
  win.on('closed', () => { win = null; });
}

// external links open in the default browser
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
});

function killAll() { stopModel(); }

if (SELFTEST) {
  app.whenReady().then(async () => {
    loadSettings();
    let code = 1;
    try {
      code = await require('./selftest').run({
        ROOT, DATA, S, model, startModel, sleep, handleSend, running,
        arg: (k) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : ''; },
        setSink: (f) => { sink = f; },
        setPaths: (convs, mem) => { CONVS = convs; MEM_FILE = mem; fs.mkdirSync(CONVS, { recursive: true }); },
      });
    } catch (e) { console.error('selftest crashed:', (e && e.stack) || e); }
    killAll();
    app.exit(code);
  });
} else if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(() => {
  fs.mkdirSync(CONVS, { recursive: true });
  loadSettings();
  registerIpc();
  createWindow();
  watchModels();
  startModel();
  loadAgyModels();
});

app.on('before-quit', killAll);
app.on('window-all-closed', () => { if (SELFTEST) return; killAll(); app.quit(); });
process.on('exit', killAll);
