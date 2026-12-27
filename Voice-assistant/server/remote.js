// Remote access to the staff dashboard, so the owner can open it away from the restaurant (REMOTE_ACCESS=on).
//
// The restaurant computer opens a second, locked-down entrance on 127.0.0.1:REMOTE_PORT, and Cloudflare's
// tunnel program (cloudflared) connects it to a public https address. Nothing on the router changes and no
// port is opened to the internet. index.js marks requests from this entrance as remote: they never count as
// "this computer", only the staff dashboard and its API answer, and connecting or disconnecting the
// restaurant stays on the computer itself.
//
// Without a Cloudflare account this uses a free "quick tunnel": a random *.trycloudflare.com address that
// changes whenever the tunnel restarts. The computer reports the current one to the Admin portal with its
// heartbeat, so the portal always links to the right place. With a domain on Cloudflare, a named tunnel gives a
// fixed address: set REMOTE_TUNNEL_TOKEN (from the Cloudflare dashboard) and REMOTE_URL (its https address).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const QUICK_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/;
const win = process.platform === 'win32';

export function findCloudflared(env = process.env) {
  if (env.CLOUDFLARED) return env.CLOUDFLARED;
  const candidates = win ? [
    path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'cloudflared', 'cloudflared.exe'),
    path.join(env.ProgramFiles || 'C:\\Program Files', 'cloudflared', 'cloudflared.exe'),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'),
  ].filter(Boolean) : [];
  return candidates.find((c) => existsSync(c)) || 'cloudflared';
}

// A fixed address must be https; anything else is ignored rather than linked from the portal.
const httpsUrl = (v) => { try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password ? u.origin : null; } catch { return null; } };

export function createRemote({ env = process.env, handler, limits = {}, onUrl = () => {}, spawnImpl = spawn, log = console } = {}) {
  const enabled = env.REMOTE_ACCESS === 'on';
  const port = Number(env.REMOTE_PORT) || 3002;
  const fixedUrl = httpsUrl(env.REMOTE_URL);
  const token = env.REMOTE_TUNNEL_TOKEN || '';
  let url = null;
  let state = enabled ? 'starting' : 'off';
  let child = null;
  let server = null;
  let quickFailures = 0;
  let stopping = false;

  const setUrl = (next) => {
    if (next === url) return;
    url = next;
    if (url) log.log(`  Remote dashboard:  ${url}/restaurant`);
    onUrl(url);
  };

  function stop() {
    stopping = true;
    if (child) {
      const c = child; child = null;
      if (win) spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F'], { stdio: 'ignore' });
      else c.kill();
    }
    if (server) { server.close(); server = null; }
  }

  function launch() {
    if (stopping) return;
    const exe = findCloudflared(env);
    // A tunnel token is passed in the environment, not on the command line, so other programs can't read it.
    const args = token ? ['tunnel', '--no-autoupdate', 'run'] : ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`];
    // CLOUDFLARED may name a Node script that stands in for it (the tests do).
    const [cmd, argv] = /\.m?js$/.test(exe) ? [process.execPath, [exe, ...args]] : [exe, args];
    try { child = spawnImpl(cmd, argv, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...env, ...(token ? { TUNNEL_TOKEN: token } : {}) } }); }
    catch (e) { state = 'missing'; log.error(`[remote] Could not start cloudflared: ${e.message}`); return; }
    const started = Date.now();
    const me = child;
    const read = (chunk) => {
      const text = String(chunk);
      const quick = !token && text.match(QUICK_URL);
      if (quick) { state = 'on'; setUrl(quick[0]); }
      if (token && /Registered tunnel connection/i.test(text)) { state = 'on'; setUrl(fixedUrl); }
    };
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    child.on('error', (e) => {
      if (child !== me) return;
      child = null;
      state = e.code === 'ENOENT' ? 'missing' : 'error';
      log.error(e.code === 'ENOENT'
        ? '[remote] cloudflared is not installed, so the dashboard has no remote address. Install it (Windows: winget install Cloudflare.cloudflared) and restart.'
        : `[remote] Could not start cloudflared: ${e.message}`);
    });
    child.on('exit', (code) => {
      if (child !== me) return;
      child = null;
      setUrl(null);
      quickFailures = Date.now() - started < 60000 ? quickFailures + 1 : 0;
      if (stopping) return;
      if (quickFailures >= 5) { state = 'error'; log.error('[remote] The tunnel keeps stopping; remote access is off until the server restarts.'); return; }
      state = 'starting';
      log.log(`[remote] Tunnel stopped (exit ${code}); reconnecting`);
      setTimeout(launch, 3000 * quickFailures + 1000).unref();
    });
  }

  function start() {
    if (!enabled) return;
    if (token && !fixedUrl) { state = 'error'; log.error('[remote] REMOTE_TUNNEL_TOKEN needs REMOTE_URL (the tunnel\'s https address).'); return; }
    // Only cloudflared, on this computer, connects here: the entrance never listens on the network.
    server = http.createServer(limits, (req, res) => { req.remote = true; handler(req, res); });
    server.maxConnections = 500;
    server.on('error', (e) => { state = 'error'; log.error(`[remote] Port ${port} is not available (${e.code || e.message}); remote access is off.`); });
    server.listen(port, '127.0.0.1', launch);
    for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { stop(); process.exit(0); });
    process.once('exit', stop);
  }

  return {
    start, stop,
    enabled,
    // The public host requests must name, so another website can't point its own name at this entrance.
    host: () => (url ? new URL(url).host : null),
    url: () => url,
    status: () => ({ state, url }),
  };
}
