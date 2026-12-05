// Fixes from the November 2026 engineering review: order numbers, payments, money rounding, owner-set
// extras, table-count changes, the kitchen list, assistant state across restarts, offline staff sign-in
// and live updates that leave out an unchanged menu.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createStore } from '../server/store.js';
import { createAssistant } from '../server/assistant.js';
import { createLicense } from '../server/license.js';
import { setMenuMeta, splitShares, describeSplit, allowedMods, priceLine, modPrice, modifierOn, MODIFIERS } from '../shared/engine.js';

function tempDir(name) { return mkdtempSync(path.join(tmpdir(), `crisp-${name}-`)); }
function withStore(run) {
  const directory = tempDir('review');
  const store = createStore(path.join(directory, 'restaurant.db'));
  try { return run(store, directory); } finally { store.db.close(); rmSync(directory, { recursive: true, force: true }); }
}
const order = (store, table, n = 1) => { store.addToCart(table, store.menu()[0].id, n, []); return store.placeOrder(table); };

test('an order number is never given out twice, even after the newest order is taken back', () => {
  withStore((store) => {
    const first = order(store, 'T1');
    assert.equal(store.cancelOrder('T1', first, 60000).ok, true);
    const second = order(store, 'T2');
    assert.notEqual(second, first);
    assert.ok(Number(second.slice(4)) > Number(first.slice(4)));
    assert.deepEqual(store.cancelledOrders().map((o) => o.id), [first], 'the cancelled order is kept on record');
  });
});

test('settling a table records how it paid, without needing a bill request', () => {
  withStore((store) => {
    order(store, 'T3', 2);
    order(store, 'T3', 1);
    const owed = store.unpaidTotals().T3;
    assert.ok(owed > 0);
    const payment = store.settleTable('T3', { method: 'upi', tip: 20 });
    assert.equal(payment.method, 'upi');
    assert.equal(payment.amount, owed);
    assert.equal(payment.tip, 20);
    assert.equal(payment.orders.length, 2);
    assert.deepEqual(store.tableOrders('T3'), [], 'nothing left to pay');
    assert.deepEqual(store.tableStatuses(['T3']), { T3: false });
    assert.equal(store.payments()[0].id, payment.id);
    assert.equal(store.settleTable('T3', { method: 'cash' }), null, 'nothing to pay twice');
  });
});

test('marking a bill request paid closes it and records the method', () => {
  withStore((store) => {
    order(store, 'T4');
    store.addRequest('T4', 'bill', 'Bill', 1);
    const req = store.requests('T4')[0];
    store.setRequestStatus(req.id, 'done', { method: 'card', tip: 0 });
    assert.equal(store.payments()[0].method, 'card');
    assert.equal(store.requests('T4')[0].status, 'done');
  });
});

test('the kitchen list keeps every order still being made, however many', () => {
  withStore((store) => {
    for (let i = 0; i < 120; i++) order(store, 'T' + ((i % 8) + 1));
    assert.equal(store.recentOrders().filter((o) => o.status !== 'served').length, 120);
  });
});

test('a second tap on the same order does not move it on twice', () => {
  withStore((store) => {
    const id = order(store, 'T1');
    store.advanceOrder(id, 'received');
    store.advanceOrder(id, 'received'); // the other screen still showed it as received
    assert.equal(store.tableOrders('T1')[0].status, 'kitchen');
  });
});

test('tables with unpaid orders, a cart or a tablet count as busy', () => {
  withStore((store) => {
    order(store, 'T5');
    store.addToCart('T6', store.menu()[0].id, 1, []);
    store.claimTable('T7', 'hash');
    assert.deepEqual(store.busyTables(['T5', 'T6', 'T7', 'T8']), ['T5', 'T6', 'T7']);
  });
});

test('shares of a split bill add up to the total, to the cent', () => {
  setMenuMeta({ currency: 'INR' });
  try {
    assert.deepEqual(splitShares(1000, 3), [333.34, 333.33, 333.33]);
    for (const [total, n] of [[999.99, 7], [0.05, 3], [1234.56, 12]]) {
      assert.equal(Math.round(splitShares(total, n).reduce((s, x) => s + x * 100, 0)), Math.round(total * 100));
    }
    assert.equal(describeSplit(1000, 3), '₹333.34 + 2 × ₹333.33');
    assert.equal(describeSplit(1000, 2, { each: true }), '₹500.00 each');
  } finally { setMenuMeta({ currency: 'USD' }); }
});

test('extras are priced by the restaurant, in its own currency', () => {
  const pizza = { id: 'p', category: 'pizza', price: 400, available: true };
  try {
    setMenuMeta({ currency: 'INR', modifiers: null });
    assert.equal(modifierOn('extra_cheese'), false, 'a dollar price means nothing on a rupee menu');
    assert.equal(modifierOn('no_onion'), true);
    assert.ok(!allowedMods(pizza).includes('extra_cheese'));
    setMenuMeta({ modifiers: { extra_cheese: { on: true, price: 60 } } });
    assert.equal(modPrice('extra_cheese'), 60);
    assert.ok(allowedMods(pizza).includes('extra_cheese'));
    assert.equal(priceLine([pizza], { itemId: 'p', qty: 3, mods: ['extra_cheese'] }).total, 1380);
    // A dish from an imported menu section still takes the requests that suit any dish.
    assert.ok(allowedMods({ category: 'sec-curries' }).includes('no_onion'));
  } finally { setMenuMeta({ currency: 'USD', modifiers: null }); }
  assert.equal(modPrice('extra_cheese'), MODIFIERS.extra_cheese.price);
});

test('a line total is kept to the cent', () => {
  const dish = { id: 'd', category: 'beverages', price: 0.1, available: true };
  assert.equal(priceLine([dish], { itemId: 'd', qty: 3, mods: [] }).total, 0.3);
});

test('the assistant still knows what it asked after a restart', () => {
  const directory = tempDir('assistant');
  const file = path.join(directory, 'restaurant.db');
  try {
    let store = createStore(file);
    store.addToCart('T1', store.menu()[0].id, 1, []);
    createAssistant(store).handle('T1', 'send my order');
    const asked = store.assistantPending('T1');
    assert.ok(asked && ['confirm', 'upsell'].includes(asked.type));
    store.db.close();
    store = createStore(file); // the server restarted
    const out = createAssistant(store).handle('T1', asked.type === 'upsell' ? 'no' : 'yes');
    assert.equal(out.status, 200);
    if (asked.type === 'upsell') createAssistant(store).handle('T1', 'yes');
    assert.equal(store.tableOrders('T1').length, 1, 'the "yes" sent the order');
    store.db.close();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

// A stand-in for Supabase that can be switched off, as when the restaurant's internet drops.
function fakeSupabase() {
  const pin = '135790';
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const args = body ? JSON.parse(body) : {};
      const reply = (v) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
      if (req.url.startsWith('/auth/v1/token')) return reply({ access_token: 'a', refresh_token: 'r', expires_in: 3600 });
      if (req.url === '/rest/v1/rpc/login_email') return reply('owner@example.com');
      if (req.url === '/rest/v1/rpc/restaurant_access') return reply({ allowed: true, subscription_expires_at: new Date(Date.now() + 30 * 864e5).toISOString(), restaurant_id: 'r1', name: 'Test' });
      if (req.url === '/rest/v1/rpc/verify_staff_pin') return reply(args.p_pin === pin);
      res.writeHead(404); res.end();
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${srv.address().port}`, pin, close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }) })));
}

test('staff can sign in with a PIN already used online while the internet is down', async () => {
  const sb = await fakeSupabase();
  const directory = tempDir('license');
  const store = createStore(path.join(directory, 'device.db'));
  try {
    const license = createLicense(store, { url: sb.url, anonKey: 'anon' });
    await license.link('resto', 'password');
    await assert.rejects(async () => { await sb.close(); await license.verifyPin(sb.pin); }, 'no remembered PIN yet');
  } finally { store.db.close(); rmSync(directory, { recursive: true, force: true }); }

  const sb2 = await fakeSupabase();
  const directory2 = tempDir('license');
  const store2 = createStore(path.join(directory2, 'device.db'));
  try {
    const license = createLicense(store2, { url: sb2.url, anonKey: 'anon' });
    await license.link('resto', 'password');
    assert.equal(await license.verifyPin(sb2.pin), true, 'online');
    await sb2.close(); // the internet goes down
    assert.equal(await license.verifyPin(sb2.pin), true, 'offline, the remembered PIN works');
    assert.equal(await license.verifyPin('000000'), false, 'offline, a wrong PIN is still wrong');
    assert.ok(!String(store2.setting('staff_pin_cache')).includes(sb2.pin), 'only a hash is kept');
  } finally { store2.db.close(); rmSync(directory2, { recursive: true, force: true }); }
});

// ---------- the running server ----------
const PORT = 3931;
const PIN = '864209';
const directory = tempDir('review-server');
let server;
before(async () => {
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    env: { ...process.env, PORT: String(PORT), DB_FILE: path.join(directory, 'restaurant.db'), BACKUP_DIR: path.join(directory, 'b'), WHISPER_AUTOSTART: '0', VOICEBOX: 'off', SUPABASE_URL: '', SUPABASE_ANON_KEY: '', STAFF_PIN: PIN, HOST: '127.0.0.1', TABLE_COUNT: '8', HTTPS: 'off' },
  });
  let log = '';
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => { log += d; if (log.includes('Backups')) setTimeout(resolve, 300); });
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${log}`)));
  });
  server.removeAllListeners('exit');
});
after(async () => {
  server.kill();
  await new Promise((r) => server.once('exit', r));
  rmSync(directory, { recursive: true, force: true });
});
let cookie = '';
async function call(p, method = 'GET', body) {
  const res = await fetch(`http://127.0.0.1:${PORT}${p}`, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  return { status: res.status, data: await res.json().catch(() => null) };
}

test('the dashboard refuses to remove a table that still has unpaid orders', async () => {
  assert.equal((await call('/api/admin/login', 'POST', { pin: PIN })).status, 200);
  await call('/api/tables/T8/claim', 'POST', {});
  const dish = (await call('/api/tables/T8')).data.menu[0].id;
  await call('/api/tables/T8/cart', 'POST', { itemId: dish, qty: 1, mods: [] });
  assert.equal((await call('/api/tables/T8/orders', 'POST', {})).status, 201);
  const refused = await call('/api/admin/settings/table-count', 'PATCH', { count: 6 });
  assert.equal(refused.status, 409);
  assert.deepEqual(refused.data.busy, ['T8']);

  const settled = await call('/api/admin/tables/T8/settle', 'POST', { method: 'cash', tip: 0 });
  assert.equal(settled.data.payment.method, 'cash');
  assert.equal((await call('/api/admin/tables/T8/release', 'POST', {})).status, 200);
  assert.equal((await call('/api/admin/settings/table-count', 'PATCH', { count: 6 })).status, 200);
  assert.equal((await call('/api/admin/tables/T9/release', 'POST', {})).status, 404, 'release checks the table exists');
  assert.equal((await call('/api/admin/tables/T1/settle', 'POST', { method: 'cheque' })).status, 400);
});

test('live updates send the menu once, then only when it changes', async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/api/admin/events`, { headers: { Cookie: cookie } });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const next = async () => {
    while (!buffer.includes('\n\n')) buffer += decoder.decode((await reader.read()).value, { stream: true });
    const i = buffer.indexOf('\n\n');
    const event = buffer.slice(0, i); buffer = buffer.slice(i + 2);
    const line = event.split('\n').find((l) => l.startsWith('data: '));
    return line ? JSON.parse(line.slice(6)) : next();
  };
  try {
    const first = await next();
    assert.ok(Array.isArray(first.menu) && first.meta && first.meta.modifierList.length);
    const until = async (ok) => { for (;;) { const d = await next(); if (ok(d)) return d; } };
    await call('/api/admin/tables/T1/occupancy', 'PATCH', { occupied: true });
    const second = await until((d) => d.occupancy.T1 === true);
    assert.equal(second.menu, undefined, 'unchanged menu left out');
    await call('/api/admin/settings/modifiers', 'PATCH', { modifiers: { extra_cheese: { on: true, price: 3 } } });
    const third = await until((d) => d.menu);
    assert.ok(Array.isArray(third.menu), 'changed menu settings sent again');
    assert.equal(third.meta.modifiers.extra_cheese.price, 3);
  } finally { await reader.cancel(); }
});
