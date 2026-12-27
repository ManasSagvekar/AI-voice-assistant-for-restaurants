// Personal staff PINs and roles, discounts, voids, refunds, GST invoices, the end-of-day report and
// receipt printers.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createStore } from '../server/store.js';
import { createPrinters, billTicket, kitchenTicket } from '../server/printer.js';
import { setMenuMeta } from '../shared/engine.js';

const tempDir = (name) => mkdtempSync(path.join(tmpdir(), `crisp-${name}-`));
function withStore(run) {
  const directory = tempDir('billing');
  const store = createStore(path.join(directory, 'restaurant.db'));
  try { return run(store); } finally { store.db.close(); setMenuMeta({ currency: 'USD', billing: { taxRate: 0, serviceRate: 0, taxIncluded: false } }); rmSync(directory, { recursive: true, force: true }); }
}
const who = { id: 'owner', name: 'Owner', role: 'owner' };
// A dish at a round price, so the sums are easy to check.
function dish(store, price = 100) {
  const [m] = store.publishItems([{ name: `Test dish ${price}`, price, category: 'mains', desc: '', diet: 'veg', allergens: [], spice: 0 }]);
  return m.id;
}
const order = (store, table, itemId, qty = 1) => { store.addToCart(table, itemId, qty, []); return store.placeOrder(table); };
function gst(store, extra = {}) {
  const billing = { taxRate: 5, taxLabel: 'GST', taxIncluded: false, serviceRate: 0, taxSplit: true, sac: '996331', taxId: '27ABCDE1234F1Z5', ...extra };
  store.setMenuMeta({ currency: 'INR', billing });
  setMenuMeta(store.menuMeta());
}

test('a discount comes off the food, and tax is charged on what is left', () => {
  withStore((store) => {
    gst(store, { serviceRate: 10 });
    const id = dish(store, 100);
    order(store, 'T1', id, 2); // 200 food, 20 service, 11 tax = 231
    assert.equal(store.unpaidTotals().T1, 231);
    store.setDiscount('T1', { kind: 'percent', value: 10, reason: 'Regular guest' }, who);
    assert.equal(store.unpaidTotals().T1, 207.9, '180 food + 18 service + 9.90 tax');
    const bill = store.createBill('T1', { restaurant: 'Spice Route' });
    assert.equal(bill.discount, 20);
    assert.equal(bill.service, 18);
    assert.equal(bill.tax, 9.9);
    assert.equal(bill.total, 207.9);
    const paid = store.settleTable('T1', { method: 'cash', restaurant: 'Spice Route', who });
    assert.equal(paid.amount, 207.9);
    assert.equal(paid.discount, 20);
    assert.equal(paid.invoice, bill.invoice, 'the printed bill is the invoice that was paid');
    assert.equal(store.discountOf('T1'), null, 'the discount is used up');
  });
});

test('invoice numbers run in order through the financial year, and a replaced bill is kept on record', () => {
  withStore((store) => {
    gst(store, { invoicePrefix: 'SR' });
    const id = dish(store, 100);
    order(store, 'T1', id);
    const first = store.createBill('T1', { restaurant: 'R' });
    assert.match(first.invoice, /^SR\d{4}-\d{2}\/0001$/);
    assert.equal(store.createBill('T1', { restaurant: 'R' }).invoice, first.invoice, 'printing again keeps the number');
    order(store, 'T1', id); // another round after the bill was printed
    const second = store.createBill('T1', { restaurant: 'R' });
    assert.match(second.invoice, /\/0002$/);
    store.settleTable('T1', { method: 'card', restaurant: 'R', who });
    const r = store.report();
    assert.deepEqual(r.replacedInvoices.map((x) => [x.invoice, x.replacedBy]), [[first.invoice, second.invoice]]);
    assert.equal(r.firstInvoice, second.invoice);
  });
});

test('voiding a dish works the order out again, and an order with nothing left is cancelled', () => {
  withStore((store) => {
    gst(store);
    const a = dish(store, 100), b = dish(store, 50);
    store.addToCart('T2', a, 2, []); store.addToCart('T2', b, 1, []);
    const oid = store.placeOrder('T2'); // 250 + 12.50 tax
    const v = store.voidLine(oid, 0, 1, 'Sent by mistake', who);
    assert.equal(v.amount, 100);
    const o = store.tableOrders('T2')[0];
    assert.equal(o.subtotal, 150);
    assert.equal(o.tax, 7.5);
    assert.equal(o.total, 157.5);
    store.voidLine(oid, 0, 1, 'Guest left', who);
    const gone = store.voidLine(oid, 0, 1, 'Guest left', who);
    assert.equal(gone.orderGone, true);
    assert.deepEqual(store.tableOrders('T2'), []);
    assert.equal(store.cancelledOrders()[0].voided.reason, 'Guest left');
    assert.equal(store.voidsSince(0).length, 3);
  });
});

test('a refund can never be more than was paid', () => {
  withStore((store) => {
    const id = dish(store, 100);
    order(store, 'T3', id);
    const p = store.settleTable('T3', { method: 'upi', restaurant: 'R', who });
    assert.equal(store.refund(p.id, { amount: 60, method: 'upi', reason: 'Cold food' }, who).ok, true);
    const tooMuch = store.refund(p.id, { amount: 50, method: 'cash', reason: 'Again' }, who);
    assert.equal(tooMuch.ok, false);
    assert.equal(tooMuch.left, 40);
    assert.equal(store.payments()[0].refunded, 60);
  });
});

test('the day report adds up, and closing the day starts a new one', () => {
  withStore((store) => {
    gst(store);
    const id = dish(store, 100);
    order(store, 'T1', id); store.settleTable('T1', { method: 'cash', tip: 10, restaurant: 'R', who }); // 105
    order(store, 'T2', id, 2); store.settleTable('T2', { method: 'card', restaurant: 'R', who: { id: 'S', name: 'Asha', role: 'waiter' } }); // 210
    const pay = store.payments().find((p) => p.method === 'cash');
    store.refund(pay.id, { amount: 5, method: 'cash', reason: 'Overcharged' }, who);
    order(store, 'T3', id); // still unpaid
    const r = store.report({ float: 500 });
    assert.equal(r.gross, 300);
    assert.equal(r.tax, 15);
    assert.equal(r.collected, 315);
    assert.equal(r.refunded, 5);
    assert.equal(r.takings, 310);
    assert.equal(r.byMethod.cash.amount, 105);
    assert.equal(r.expectedCash, 610, '500 float + 105 + 10 tip - 5 refund');
    assert.equal(r.unpaid, 105);
    assert.deepEqual(r.people.map((p) => p.name).sort(), ['Asha', 'Owner']);
    assert.equal(r.topDishes[0].qty, 3);
    const close = store.closeDay({ countedCash: 600, float: 500 }, who);
    assert.equal(close.difference, -10);
    assert.equal(store.report().payments, 0, 'a new day starts after the close');
    assert.equal(store.dayCloses().length, 1);
  });
});

test('a bill prints with CGST and SGST halves, and a kitchen ticket shows the table large', () => {
  withStore((store) => {
    gst(store);
    const id = dish(store, 100);
    order(store, 'T5', id, 3);
    const text = billTicket(store.createBill('T5', { restaurant: 'Spice Route' }));
    assert.match(text, /TAX INVOICE/);
    assert.match(text, /GSTIN 27ABCDE1234F1Z5/);
    assert.match(text, /CGST 2\.5%\s+Rs\.7\.50/);
    assert.match(text, /SGST 2\.5%\s+Rs\.7\.50/);
    assert.match(text, /TOTAL\s+Rs\.315\.00/);
    assert.ok(!/[^\x00-\x7e]/.test(text), 'only characters a printer knows');
    const kot = kitchenTicket(store.tableOrders('T5')[0]);
    assert.match(kot, /Table 5/);
    assert.match(kot, /3 x Test dish 100/);
  });
});

// A stand-in for a network receipt printer: it records what it is sent.
function fakePrinter() {
  const jobs = [];
  const server = net.createServer((s) => { let d = ''; s.on('data', (c) => { d += c.toString('latin1'); }); s.on('end', () => jobs.push(d)); });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ jobs, port: server.address().port, close: () => server.close() })));
}

test('a print that fails is kept for staff, and goes away once it prints', async () => {
  const printer = await fakePrinter();
  let config = { kitchen: { host: '127.0.0.1', port: 1, width: 48 }, bill: null, autoKitchen: true };
  const p = createPrinters({ config: () => config });
  const o = { id: 'ORD-1', table: 'T1', createdAt: Date.now(), lines: [{ qty: 1, name: 'Dal', mods: [] }], note: '' };
  p.kitchen(o);
  await new Promise((r) => setTimeout(r, 3500));
  assert.equal(p.state().kitchen.ok, false);
  assert.equal(p.state().failed[0].ref, 'ORD-1');
  config = { ...config, kitchen: { host: '127.0.0.1', port: printer.port, width: 48 } };
  p.kitchen(o, { reprint: true, force: true });
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(p.state().kitchen.ok, true);
  assert.deepEqual(p.state().failed, []);
  assert.match(printer.jobs[0], /KITCHEN \(COPY\)/);
  printer.close();
});

// ---------- the running server ----------
const PORT = 3932;
const OWNER_PIN = '531790';
const directory = tempDir('staff-server');
let server, printer;
before(async () => {
  printer = await fakePrinter();
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    env: { ...process.env, PORT: String(PORT), DB_FILE: path.join(directory, 'restaurant.db'), BACKUP_DIR: path.join(directory, 'b'), WHISPER_AUTOSTART: '0', VOICEBOX: 'off', SUPABASE_URL: '', SUPABASE_ANON_KEY: '', STAFF_PIN: OWNER_PIN, HOST: '127.0.0.1', TABLE_COUNT: '8', HTTPS: 'off' },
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
  printer.close();
  rmSync(directory, { recursive: true, force: true });
});
// Each person keeps their own cookie, as on their own phone.
function person() {
  let cookie = '';
  return async (p, method = 'GET', body) => {
    const res = await fetch(`http://127.0.0.1:${PORT}${p}`, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}

test('each person signs in with their own PIN, and their role decides what they can do', async () => {
  const owner = person(), waiter = person(), cook = person(), guest = person();
  assert.equal((await owner('/api/admin/login', 'POST', { pin: OWNER_PIN })).data.staff.role, 'owner');
  assert.equal((await owner('/api/admin/staff', 'POST', { name: 'Asha', role: 'waiter', pin: OWNER_PIN })).status, 400, "the owner's PIN can't be given to anyone");
  const asha = await owner('/api/admin/staff', 'POST', { name: 'Asha', role: 'waiter' });
  assert.equal(asha.status, 201);
  assert.match(asha.data.pin, /^\d{6}$/);
  const ravi = await owner('/api/admin/staff', 'POST', { name: 'Ravi', role: 'manager', pin: '246810' });
  const chef = await owner('/api/admin/staff', 'POST', { name: 'Chef', role: 'kitchen' });
  assert.equal((await owner('/api/admin/staff', 'POST', { name: 'Copy', role: 'waiter', pin: '246810' })).status, 400, 'PINs are unique');

  const me = await waiter('/api/admin/login', 'POST', { pin: asha.data.pin });
  assert.deepEqual(me.data.staff.name, 'Asha');
  assert.ok(!me.data.can.includes('menu'));
  const dishId = (await waiter('/api/tables/T2')).data.menu[0].id;
  assert.equal((await waiter(`/api/admin/menu/${dishId}`, 'PATCH', { price: 1 })).status, 403, 'a waiter cannot change prices');
  assert.equal((await waiter(`/api/admin/menu/${dishId}`, 'PATCH', { available: false })).status, 200, 'but can take a dish off');
  await waiter(`/api/admin/menu/${dishId}`, 'PATCH', { available: true });
  assert.equal((await waiter('/api/admin/staff')).status, 403);
  assert.equal((await waiter('/api/admin/settings/billing', 'PATCH', { taxRate: 5, serviceRate: 0 })).status, 403);

  // An order from table 2 prints in the kitchen by itself once a printer is set up.
  assert.equal((await owner('/api/admin/settings/printers', 'PATCH', { kitchen: { host: '127.0.0.1', port: printer.port, width: 48 } })).status, 200);
  await guest('/api/tables/T2/claim', 'POST', {});
  await guest('/api/tables/T2/cart', 'POST', { itemId: dishId, qty: 2, mods: [] });
  const placed = await guest('/api/tables/T2/orders', 'POST', {});
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(printer.jobs.some((j) => j.includes(placed.data.orderId) && j.includes('Table 2')), 'the kitchen ticket printed');

  // A waiter's discount needs a manager's PIN, typed on the same screen.
  assert.equal((await waiter('/api/admin/tables/T2/discount', 'POST', { kind: 'percent', value: 10, reason: 'Birthday' })).status, 403);
  assert.equal((await waiter('/api/admin/tables/T2/discount', 'POST', { kind: 'percent', value: 10, reason: 'Birthday', approverPin: chef.data.pin })).status, 403, 'a cook cannot approve');
  const ok = await waiter('/api/admin/tables/T2/discount', 'POST', { kind: 'percent', value: 10, reason: 'Birthday', approverPin: '246810' });
  assert.equal(ok.status, 200);
  const voided = await waiter(`/api/admin/orders/${placed.data.orderId}/void`, 'POST', { line: 0, qty: 1, reason: 'Wrong dish', approverPin: '246810' });
  assert.equal(voided.status, 200);
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(printer.jobs.some((j) => j.includes('VOID')), 'the kitchen is told about the void');

  assert.equal((await cook('/api/admin/login', 'POST', { pin: chef.data.pin })).status, 200);
  assert.equal((await cook('/api/admin/tables/T2/settle', 'POST', { method: 'cash' })).status, 403, 'the kitchen cannot take payments');
  const paid = await waiter('/api/admin/tables/T2/settle', 'POST', { method: 'upi' });
  assert.ok(paid.data.payment.discount > 0);
  assert.match(paid.data.payment.invoice, /\/0001$/);
  assert.equal((await waiter(`/api/admin/payments/${paid.data.payment.id}/refund`, 'POST', { amount: 1, method: 'upi', reason: 'Test' })).status, 403);

  // Switching someone off signs them out at once.
  assert.equal((await owner(`/api/admin/staff/${asha.data.staff.id}`, 'PATCH', { active: false })).status, 200);
  assert.equal((await waiter('/api/admin/me')).status, 401);
  assert.equal((await waiter('/api/admin/login', 'POST', { pin: asha.data.pin })).status, 401);

  const log = (await owner('/api/admin/activity')).data.activity;
  const actions = log.map((a) => `${a.by}:${a.action}`);
  for (const a of ['Asha:sign_in', 'Ravi:discount', 'Ravi:void', 'Asha:payment', 'Owner:staff_off']) assert.ok(actions.includes(a), `${a} is on record`);
  assert.match(log.find((a) => a.action === 'discount').detail, /asked by Asha/);
  const report = (await owner('/api/admin/report')).data.report;
  assert.equal(report.payments, 1);
  assert.equal(report.voids.count, 1);
  assert.equal(ravi.status, 201);
});
