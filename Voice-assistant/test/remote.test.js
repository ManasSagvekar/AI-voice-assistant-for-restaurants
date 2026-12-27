// The remote entrance (REMOTE_ACCESS=on): the staff dashboard through a Cloudflare tunnel, and nothing else.
// A stand-in for cloudflared prints a quick-tunnel address the way the real one does.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createRemote } from '../server/remote.js';

const PORT = 3951;
const REMOTE_PORT = 3952;
const PIN = '135791';
const HOST = 'test-remote-crisp.trycloudflare.com';
const directory = mkdtempSync(path.join(tmpdir(), 'crisp-remote-test-'));
const fake = path.join(directory, 'fake-cloudflared.mjs');
writeFileSync(fake, `console.error('INF |  https://${HOST}  |'); setInterval(() => {}, 1e6);\n`);
let server;
let log = '';

before(async () => {
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    env: {
      ...process.env, PORT: String(PORT), HTTPS_PORT: '3953', DB_FILE: path.join(directory, 'restaurant.db'), BACKUP_DIR: path.join(directory, 'b'),
      WHISPER_AUTOSTART: '0', VOICEBOX: 'off', SUPABASE_URL: '', SUPABASE_ANON_KEY: '', STAFF_PIN: PIN, HOST: '127.0.0.1', TABLE_COUNT: '8', HTTPS: '',
      REMOTE_ACCESS: 'on', REMOTE_PORT: String(REMOTE_PORT), CLOUDFLARED: fake,
    },
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => { log += d; if (log.includes('Remote dashboard:')) setTimeout(resolve, 200); });
    server.stderr.on('data', (d) => { log += d; });
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${log}`)));
  });
  server.removeAllListeners('exit');
});
after(async () => {
  server.kill();
  await new Promise((r) => server.once('exit', r));
  rmSync(directory, { recursive: true, force: true });
});

// A visitor on the internet, as cloudflared hands them over: the public host, and Cloudflare naming their address.
function visitor(ip = '203.0.113.7', host = HOST) {
  let cookie = '';
  // http.request, because fetch won't send a Host header of our choosing.
  return (p, method = 'GET', body) => new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : '';
    const req = http.request({ host: '127.0.0.1', port: REMOTE_PORT, path: p, method, headers: {
      Host: host, 'CF-Connecting-IP': ip, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), ...(cookie ? { Cookie: cookie } : {}),
    } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        const set = res.headers['set-cookie'];
        if (set) cookie = set[0].split(';')[0];
        let data = null; try { data = JSON.parse(text); } catch { /* a page */ }
        resolve({ status: res.statusCode, data, headers: { get: (k) => { const v = res.headers[k.toLowerCase()]; return Array.isArray(v) ? v.join(', ') : v ?? null; } } });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

test('prints the remote dashboard address', () => {
  assert.match(log, new RegExp(`Remote dashboard:\\s+https://${HOST.replace(/\./g, '\\.')}/restaurant`));
});

test('only the tunnel\'s own address is answered', async () => {
  assert.equal((await visitor('203.0.113.7', 'evil.example')('/restaurant')).status, 403);
  assert.equal((await visitor('203.0.113.7', 'localhost')('/restaurant')).status, 403);
});

test('a stranger gets the staff sign-in, never the tables or this computer\'s routes', async () => {
  const v = visitor();
  const home = await v('/');
  assert.equal(home.status, 302);
  assert.equal(home.headers.get('location'), '/restaurant');
  assert.equal((await v('/restaurant')).status, 200);
  for (const p of ['/table/1', '/api/tables/T1', '/tablet-setup', '/tablet-ca.crt', '/api/local/busy']) assert.equal((await v(p)).status, 404, p);
  assert.equal((await v('/api/tables/T1/claim', 'POST', {})).status, 404, 'guests can\'t take tables from the internet');
  assert.equal((await v('/api/admin/me')).status, 401);
  assert.equal((await v('/api/admin/connect', 'POST', { username: 'x', password: 'y' })).status, 403);
  assert.equal((await v('/api/admin/disconnect', 'POST', { username: 'x', password: 'y' })).status, 403);
});

test('staff sign in with their PIN over https-only cookies, and may open a table', async () => {
  const v = visitor('203.0.113.8');
  const login = await v('/api/admin/login', 'POST', { pin: PIN });
  assert.equal(login.status, 200);
  assert.match(login.headers.get('set-cookie'), /; Secure/);
  assert.equal((await v('/api/admin/me')).status, 200);
  assert.equal((await v('/api/tables/T1')).status, 200);
  assert.equal((await v('/table/1')).status, 200);
});

test('wrong PINs are limited per visitor, not shared with this computer', async () => {
  const v = visitor('203.0.113.9');
  for (let i = 0; i < 5; i++) assert.equal((await v('/api/admin/login', 'POST', { pin: '000000' })).status, 401);
  assert.equal((await v('/api/admin/login', 'POST', { pin: PIN })).status, 429);
  // The restaurant computer itself is a different address.
  const local = await fetch(`http://127.0.0.1:${PORT}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: PIN }) });
  assert.equal(local.status, 200);
});

test('off unless REMOTE_ACCESS=on; a named tunnel needs its https address', () => {
  const quiet = { log() {}, error() {} };
  assert.equal(createRemote({ env: {}, log: quiet }).status().state, 'off');
  const named = createRemote({ env: { REMOTE_ACCESS: 'on', REMOTE_TUNNEL_TOKEN: 't' }, log: quiet });
  named.start();
  assert.equal(named.status().state, 'error');
  const bad = createRemote({ env: { REMOTE_ACCESS: 'on', REMOTE_TUNNEL_TOKEN: 't', REMOTE_URL: 'http://plain.example' }, log: quiet });
  bad.start();
  assert.equal(bad.status().state, 'error', 'a plain-http address is refused');
});
