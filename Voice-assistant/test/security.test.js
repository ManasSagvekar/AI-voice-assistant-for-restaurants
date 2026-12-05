import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createLicense } from '../server/license.js';
import { readLimited } from '../server/photos.js';

const PORT = 3781;
const dir = mkdtempSync(path.join(tmpdir(), 'security-test-'));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const children = [];
function start(port, sub, env = {}) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    env: { ...process.env, PORT: String(port), HTTPS: 'off', HOST: '127.0.0.1', DB_FILE: path.join(dir, sub, 'f.db'), BACKUP_DIR: path.join(dir, sub, 'b'), WHISPER_AUTOSTART: '0', VOICEBOX: 'off', SUPABASE_URL: '', SUPABASE_ANON_KEY: '', STAFF_PIN: '', ADMIN_URL: '', TABLE_COUNT: '8', ...env },
  });
  const s = { child, log: '', exited: null };
  child.stdout.on('data', (d) => { s.log += d; });
  child.stderr.on('data', (d) => { s.log += d; });
  child.on('exit', (c) => { s.exited = c; });
  children.push(s);
  return s;
}
function hit(port, p, { method = 'GET', headers = {}, body, keep = false } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: { ...(data !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
      if (keep) return resolve({ status: res.statusCode, req });
      let text = ''; res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() }));
    });
    req.on('error', reject);
    if (data !== undefined) req.write(data);
    req.end();
  });
}
async function ready(port) {
  for (let i = 0; i < 80; i++) { try { if ((await hit(port, '/api/config')).status === 200) return; } catch { /* starting */ } await pause(100); }
  throw new Error('server did not start');
}
function device(ip, port = PORT) {
  let cookie = '';
  return Object.assign(async (p, method = 'GET', body, headers = {}) => {
    const r = await hit(port, p, { method, body, headers: { 'X-Forwarded-For': ip, 'X-Forwarded-Proto': 'https', ...(cookie ? { Cookie: cookie } : {}), ...headers } });
    const set = r.headers['set-cookie'];
    if (set) cookie = [...cookie.split('; ').filter(Boolean), ...set.map((c) => c.split(';')[0])].join('; ');
    return r;
  }, { cookie: () => cookie });
}
let app;
before(async () => { app = start(PORT, 'main'); await ready(PORT); });
after(async () => { for (const c of children) c.child.kill(); await pause(300); try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* Windows may still hold it */ } });

test('there is no default PIN: a random one is made, shown once and works', async () => {
  const pin = app.log.match(/New staff PIN: (\d{6})/)?.[1];
  assert.ok(pin, 'the new PIN is shown at first start');
  assert.equal((await hit(PORT, '/api/admin/login', { method: 'POST', body: { pin: '1801' } })).status, 401);
  assert.equal((await hit(PORT, '/api/admin/login', { method: 'POST', body: { pin } })).status, 200);
});

test('malformed input is refused, never a server error', async () => {
  assert.equal((await hit(PORT, '/api/config', { headers: { Cookie: 'flv_table=%E0%A4%A' } })).status, 200);
  const d = device('192.168.5.1');
  await d('/api/tables/T1/claim', 'POST', {});
  for (const body of ['null', '[]', '1']) assert.equal((await d('/api/tables/T1/note', 'PUT', body)).status, 400, body);
});

test('a request naming another host is refused; our own addresses work', async () => {
  assert.equal((await hit(PORT, '/api/config', { headers: { Host: 'evil.example' } })).status, 403);
  for (const Host of ['localhost:3000', '127.0.0.1', '192.168.1.20:3443', 'tablets.local']) assert.equal((await hit(PORT, '/api/config', { headers: { Host } })).status, 200, Host);
});

test('Windows file streams and redirects are handled safely', async () => {
  assert.equal((await hit(PORT, '/assets/admin.js::$DATA')).status, 404);
  const r = await hit(PORT, '/admin');
  assert.equal(r.status, 302);
  assert.ok(r.headers['x-content-type-options'] && r.headers['content-security-policy']);
  assert.match(r.headers['content-security-policy'], /base-uri 'none'; form-action 'self'; object-src 'none'/);
});

test('one table cannot flood the kitchen, staff or live connections', async () => {
  const d = device('192.168.5.2');
  await d('/api/tables/T2/claim', 'POST', {});
  const dish = (await d('/api/tables/T2')).json.menu.find((m) => m.available && !(m.sizes && m.sizes.length));
  const orders = [];
  for (let i = 0; i < 8; i++) { await d('/api/tables/T2/cart', 'POST', { itemId: dish.id, qty: 1, mods: [] }); orders.push((await d('/api/tables/T2/orders', 'POST', {})).status); }
  assert.deepEqual(orders, [201, 201, 201, 201, 201, 201, 429, 429]);
  const calls = [];
  for (let i = 0; i < 12; i++) calls.push((await d('/api/tables/T2/requests', 'POST', { type: 'server' })).status);
  assert.equal(calls.filter((s) => s === 200).length, 10);
  const streams = [];
  for (let i = 0; i < 12; i++) streams.push(await hit(PORT, '/api/tables/T2/events', { keep: true, headers: { 'X-Forwarded-For': '192.168.5.2', 'X-Forwarded-Proto': 'https', Cookie: d.cookie() } }));
  assert.equal(streams.filter((s) => s.status === 200).length, 8);
  for (const s of streams) s.req.destroy();
});

test('a made-up currency is refused', async () => {
  const pin = app.log.match(/New staff PIN: (\d{6})/)[1];
  const staff = device('192.168.5.3');
  await staff('/api/admin/login', 'POST', { pin });
  const r = await staff('/api/admin/menu', 'POST', { items: [{ name: 'x', price: 5, category: 'mains', meals: ['dinner'] }], currency: '__proto__' });
  assert.equal(r.status, 400);
});

test('a very slow connection is dropped', async () => {
  const s = net.connect(PORT, '127.0.0.1');
  s.on('error', () => {});
  s.resume();
  s.write('GET / HTTP/1.1\r\nHost: l');
  const closed = new Promise((r) => s.on('close', r));
  const outcome = await Promise.race([closed.then(() => 'closed'), pause(16000).then(() => 'open')]);
  s.destroy();
  assert.equal(outcome, 'closed');
});

test("a voice program that can't start doesn't stop the server", async () => {
  const bogus = path.join(dir, 'not-a-program.exe');
  writeFileSync(bogus, 'not a program');
  const s = start(3782, 'bad', { STAFF_PIN: '246810', VOICEBOX: '', VOICEBOX_URL: 'http://127.0.0.1:9', VOICEBOX_SERVER: bogus });
  await ready(3782);
  await pause(2500);
  assert.equal(s.exited, null);
  assert.equal((await hit(3782, '/api/config')).status, 200);
});

test('the data folder is closed to other accounts, and this account can still use it', { skip: process.platform !== 'win32' }, async () => {
  const open = path.resolve('.security-test-folder'); // under the project, where every account has access by default
  rmSync(open, { recursive: true, force: true });
  mkdirSync(open);
  writeFileSync(path.join(open, 'existing.txt'), 'kept');
  const everyone = /Authenticated Users|BUILTIN.Users|Everyone/i;
  assert.match(spawnSync('icacls', [open], { encoding: 'utf8' }).stdout, everyone, 'the test needs a folder that starts open');
  const s = start(3784, 'unused', { STAFF_PIN: '246810', DB_FILE: path.join(open, 'f.db'), BACKUP_DIR: path.join(open, 'b') });
  try {
    await ready(3784);
    assert.doesNotMatch(spawnSync('icacls', [open], { encoding: 'utf8' }).stdout, everyone);
    assert.doesNotMatch(spawnSync('icacls', [path.join(open, 'existing.txt')], { encoding: 'utf8' }).stdout, everyone, 'files already there are closed too');
    assert.equal(readFileSync(path.join(open, 'existing.txt'), 'utf8'), 'kept', 'this account can still read them');
    assert.equal((await hit(3784, '/api/admin/login', { method: 'POST', body: { pin: '246810' } })).status, 200, 'the server can still write its database');
  } finally {
    s.child.kill();
    await pause(400);
    rmSync(open, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('winding the clock back does not revive an expired plan', () => {
  const DAY = 864e5, real = Date.now(), saved = new Map([['license_refresh_token', 'x'], ['license_access', JSON.stringify({ allowed: true, restaurant_id: 'r', name: 'T', subscription_expires_at: new Date(real - 2 * DAY).toISOString(), checkedAt: real - 3 * DAY })]]);
  const store = { setting: (k, v) => { if (v === undefined) return saved.get(k) ?? null; saved.set(k, v); return undefined; } };
  const original = Date.now;
  try {
    const first = createLicense(store, { url: 'http://127.0.0.1:9', anonKey: 'a' });
    assert.equal(first.status().active, false);
    Date.now = () => real - 10 * DAY;
    assert.equal(first.status().active, false, 'while running');
    assert.equal(createLicense(store, { url: 'http://127.0.0.1:9', anonKey: 'a' }).status().active, false, 'after a restart');
  } finally { Date.now = original; }
});

test('oversized photos are refused while downloading', async () => {
  const big = new Response(new Uint8Array(1000), { headers: {} });
  await assert.rejects(readLimited(big, 500), /too large/);
  const declared = new Response('x', { headers: { 'content-length': '999999999' } });
  await assert.rejects(readLimited(declared), /too large/);
  assert.equal((await readLimited(new Response('hello'))).toString(), 'hello');
});

// A stand-in for Supabase and the Admin app's sign-in route.
async function fakeCloud() {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      calls.push(req.url);
      const send = (s, b) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
      if (req.url === '/admin/api/restaurant-session') return body.password === 'right' ? send(200, { access_token: 'a', refresh_token: 'r', expires_in: 3600 }) : send(401, {});
      if (req.url.endsWith('/rpc/restaurant_access')) return send(200, { allowed: true, restaurant_id: 'bbbbbbbb-1', name: 'Bistro', subscription_expires_at: new Date(Date.now() + 864e6).toISOString() });
      if (req.url.endsWith('/rpc/verify_staff_pin')) return send(200, body.p_pin === '123456');
      if (req.url.endsWith('/logout')) return send(204, {});
      return send(404, {});
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, calls, close: () => server.close() };
}

test('a licensed computer: signing in avoids the public email lookup, and a PIN alone cannot sign it out', async () => {
  const cloud = await fakeCloud();
  try {
    start(3783, 'licensed', { SUPABASE_URL: cloud.url, SUPABASE_ANON_KEY: 'anon', ADMIN_URL: `${cloud.url}/admin` });
    await ready(3783);
    assert.equal((await hit(3783, '/api/admin/connect', { method: 'POST', body: { username: 'bistro', password: 'wrong' }, headers: { 'X-Forwarded-For': '192.168.6.1' } })).status, 401);
    assert.equal((await hit(3783, '/api/admin/connect', { method: 'POST', body: { username: 'bistro', password: 'right' }, headers: { 'X-Forwarded-For': '192.168.6.1' } })).status, 200);
    assert.ok(!cloud.calls.some((c) => c.includes('login_email')), 'no public lookup');
    const staff = device('192.168.6.2', 3783);
    assert.equal((await staff('/api/admin/login', 'POST', { pin: '123456' })).status, 200);
    assert.equal((await staff('/api/admin/disconnect', 'POST', {})).status, 400);
    assert.equal((await staff('/api/admin/disconnect', 'POST', { username: 'bistro', password: 'wrong' })).status, 401);
    assert.equal((await hit(3783, '/api/config')).json.service.linked, true);
    assert.equal((await staff('/api/admin/disconnect', 'POST', { username: 'bistro', password: 'right' })).status, 200);
    assert.equal((await hit(3783, '/api/config')).json.service.linked, false);
  } finally { cloud.close(); }
});
