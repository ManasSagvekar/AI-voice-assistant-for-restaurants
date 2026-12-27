// Keeps the restaurant's server running on the restaurant computer, and updates it at night.
//
//   npm run supervise
//
// - Starts the server and starts it again if it stops, waiting a little longer after each quick crash.
// - Writes everything the server prints to data/logs/server-<date>.log (the newest 14 days are kept).
// - Once a night at UPDATE_HOUR (default 4, local time), when no table has an open order, fetches the
//   latest version from git, installs it, builds it, runs the tests, and restarts the server. If any
//   step fails it goes back to the version that was running. UPDATE_HOUR=off turns this off.
//
// scripts/setup-windows.ps1 makes Windows run this at sign-in.
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG_DIR = process.env.LOG_DIR || path.join(ROOT, 'data', 'logs');
const LOG_KEEP_DAYS = 14;
const UPDATE_HOUR = process.env.UPDATE_HOUR === 'off' ? null : Number(process.env.UPDATE_HOUR ?? 4);
const PORT = Number(process.env.PORT || 3000);
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

mkdirSync(LOG_DIR, { recursive: true });
const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local time
let logDay = '', log = null;
function write(line) {
  if (logDay !== today()) {
    log?.end();
    logDay = today();
    log = createWriteStream(path.join(LOG_DIR, `server-${logDay}.log`), { flags: 'a' });
    const cutoff = Date.now() - LOG_KEEP_DAYS * 864e5;
    for (const f of readdirSync(LOG_DIR)) {
      const m = f.match(/^server-(\d{4}-\d{2}-\d{2})\.log$/);
      if (m && Date.parse(m[1]) < cutoff) rmSync(path.join(LOG_DIR, f), { force: true });
    }
  }
  log.write(line.endsWith('\n') ? line : line + '\n');
  process.stdout.write(line.endsWith('\n') ? line : line + '\n');
}
const say = (msg) => write(`[supervisor ${new Date().toLocaleString('en-GB')}] ${msg}`);

// ---------- the server ----------
let child = null, startedAt = 0, failures = 0, stopping = false, restartTimer = null;
function start() {
  restartTimer = null;
  startedAt = Date.now();
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  child.stdout.on('data', (d) => write(d.toString()));
  child.stderr.on('data', (d) => write(d.toString()));
  child.on('exit', (code, signal) => {
    child = null;
    if (stopping) return;
    // Up for 5 minutes or more counts as a fresh start; quick crashes back off up to a minute.
    failures = Date.now() - startedAt > 5 * 60e3 ? 1 : failures + 1;
    const wait = Math.min(60, 2 ** (failures - 1)) * 1000;
    say(`Server stopped (${signal || `code ${code}`}). Starting it again in ${wait / 1000}s.`);
    restartTimer = setTimeout(start, wait);
  });
}
function stopServer() {
  return new Promise((resolve) => {
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    if (!child) return resolve();
    const c = child;
    const force = setTimeout(() => c.kill('SIGKILL'), 15000);
    c.once('exit', () => { clearTimeout(force); resolve(); });
    // On Windows a kill is immediate, so the server can't stop Whisper and Voicebox itself: end the whole tree.
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else c.kill('SIGTERM');
  });
}

// ---------- nightly update ----------
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32' && cmd === npm, windowsHide: true, timeout: 15 * 60e3 });
  write((r.stdout || '') + (r.stderr || ''));
  return r.status === 0;
};
const git = (...args) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true }).stdout?.trim() || '';

async function busy() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/local/busy`, { signal: AbortSignal.timeout(5000) });
    return r.ok ? (await r.json()).busy === true : false;
  } catch { return false; } // not answering: nothing is being served
}

export async function update({ restart = true } = {}) {
  if (!existsSync(path.join(ROOT, '..', '.git')) && !existsSync(path.join(ROOT, '.git'))) { say('Not a git checkout, so no automatic updates.'); return 'skipped'; }
  if (!run('git', ['fetch', '--quiet', 'origin'])) { say('Update check failed: could not reach the update server.'); return 'failed'; }
  const before = git('rev-parse', 'HEAD');
  const upstream = git('rev-parse', '@{u}');
  if (!upstream || before === upstream) return 'current';
  if (git('status', '--porcelain', '--untracked-files=no')) { say('Update skipped: files in this copy were changed by hand.'); return 'skipped'; }
  say(`Updating ${before.slice(0, 7)} -> ${upstream.slice(0, 7)}.`);
  if (restart) await stopServer();
  const ok = run('git', ['merge', '--ff-only', '--quiet', '@{u}']) && run(npm, ['ci', '--no-audit', '--no-fund']) && run(npm, ['run', 'build']) && run(npm, ['test']);
  if (!ok) {
    say('Update failed; going back to the version that was running.');
    run('git', ['reset', '--hard', '--quiet', before]);
    run(npm, ['ci', '--no-audit', '--no-fund']);
    run(npm, ['run', 'build']);
  } else say('Update installed.');
  if (restart) start();
  return ok ? 'updated' : 'rolled-back';
}

let lastTry = '';
async function nightly() {
  if (UPDATE_HOUR === null || !Number.isInteger(UPDATE_HOUR)) return;
  const now = new Date();
  // Tries from UPDATE_HOUR for three hours, every 10 minutes, until no table has an open order.
  const hoursIn = (now.getHours() - UPDATE_HOUR + 24) % 24;
  if (hoursIn >= 3 || lastTry === today()) return;
  if (await busy()) return;
  lastTry = today();
  await update();
}

const main = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (main && process.argv.includes('--update-now')) {
  // npm run update: just the update, for when the server is stopped; restart it afterwards.
  update({ restart: false }).then((r) => { say(`Update: ${r}.`); process.exit(r === 'failed' || r === 'rolled-back' ? 1 : 0); });
} else if (main) {
  say(`Starting the server${UPDATE_HOUR === null ? '' : `; updates are checked nightly from ${UPDATE_HOUR}:00`}. Logs: ${LOG_DIR}`);
  start();
  setInterval(nightly, 10 * 60e3);
  const quit = async () => { stopping = true; say('Stopping.'); await stopServer(); process.exit(0); };
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);
}
