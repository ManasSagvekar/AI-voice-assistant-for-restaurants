import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createStore } from '../server/store.js';
import { createLicense } from '../server/license.js';

// Supabase with or without the heartbeat migration; records each heartbeat it receives.
function fakeSupabase({ heartbeat = true, urlColumn = true } = {}) {
  const beats = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const reply = (v, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(v === undefined ? '' : JSON.stringify(v)); };
      if (req.url.startsWith('/auth/v1/token')) return reply({ access_token: 'a', refresh_token: 'r', expires_in: 3600 });
      if (req.url === '/rest/v1/rpc/login_email') return reply('owner@example.com');
      if (req.url === '/rest/v1/rpc/restaurant_access') return reply({ allowed: true, subscription_expires_at: new Date(Date.now() + 30 * 864e5).toISOString(), restaurant_id: 'r1', name: 'Test' });
      if (req.url === '/rest/v1/rpc/device_heartbeat' && heartbeat && (urlColumn || !body.includes('p_dashboard_url'))) { beats.push({ auth: req.headers.authorization, ...JSON.parse(body) }); res.writeHead(204); return res.end(); }
      reply({ message: 'not found' }, 404);
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${srv.address().port}`, beats, close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }) })));
}
const settle = () => new Promise((r) => setTimeout(r, 300));

for (const heartbeat of [true, false]) {
  test(`a linked computer ${heartbeat ? 'reports that it is on, with its version' : 'keeps working when the heartbeat migration is missing'}`, async () => {
    const sb = await fakeSupabase({ heartbeat });
    const directory = mkdtempSync(path.join(tmpdir(), 'crisp-heartbeat-test-'));
    const store = createStore(path.join(directory, 'device.db'));
    try {
      const license = createLicense(store, { url: sb.url, anonKey: 'anon', version: '2.0.0+abc1234' });
      await license.link('resto', 'password');
      license.start();
      await settle();
      assert.equal(license.status().active, true);
      if (heartbeat) {
        assert.equal(sb.beats.length, 1);
        assert.equal(sb.beats[0].p_version, '2.0.0+abc1234');
        assert.equal(sb.beats[0].auth, 'Bearer a', 'signed with the restaurant session');
        assert.ok(Date.parse(sb.beats[0].p_started_at) <= Date.now());
      }
    } finally { await sb.close(); store.db.close(); rmSync(directory, { recursive: true, force: true }); }
  });
}

for (const urlColumn of [true, false]) {
  test(`the remote dashboard's address goes with the heartbeat${urlColumn ? '' : ', and is left out for a database without its column'}`, async () => {
    const sb = await fakeSupabase({ urlColumn });
    const directory = mkdtempSync(path.join(tmpdir(), 'crisp-heartbeat-test-'));
    const store = createStore(path.join(directory, 'device.db'));
    try {
      const license = createLicense(store, { url: sb.url, anonKey: 'anon', version: '2.0.0', dashboardUrl: () => 'https://a-b.trycloudflare.com' });
      await license.link('resto', 'password');
      license.start();
      await settle();
      assert.equal(sb.beats.length, 1);
      if (urlColumn) assert.equal(sb.beats[0].p_dashboard_url, 'https://a-b.trycloudflare.com');
      else assert.equal('p_dashboard_url' in sb.beats[0], false);
    } finally { await sb.close(); store.db.close(); rmSync(directory, { recursive: true, force: true }); }
  });
}
