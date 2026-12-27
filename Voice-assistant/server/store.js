// SQLite-backed store shared by the customer app and the restaurant dashboard.
// Every write goes through here; callers broadcast the change afterwards.
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { SEED_MENU, DEFAULT_BILLING, billing, billAmounts, totals, priceLine, sizeOf, hasSizes, withSize } from '../shared/engine.js';

const now = () => Date.now();
const id = (p) => p + randomBytes(4).toString('hex').toUpperCase();
const json = (v) => JSON.stringify(v);
const r2 = (n) => Math.round(n * 100) / 100;

export function createStore(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS menu_items (
      id TEXT PRIMARY KEY, sort INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cart_lines (
      id TEXT PRIMARY KEY, table_id TEXT NOT NULL,
      item_id TEXT NOT NULL REFERENCES menu_items(id),
      qty INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 10),
      mods TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cart_by_table ON cart_lines(table_id);
    CREATE TABLE IF NOT EXISTS table_notes (table_id TEXT PRIMARY KEY, note TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS table_statuses (
      table_id TEXT PRIMARY KEY, occupied INTEGER NOT NULL DEFAULT 0 CHECK (occupied IN (0, 1))
    );
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY, seq INTEGER NOT NULL, table_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('received','kitchen','served')),
      created_at INTEGER NOT NULL, kitchen_at INTEGER, served_at INTEGER,
      prep_mins INTEGER NOT NULL, note TEXT NOT NULL, lines TEXT NOT NULL,
      subtotal REAL NOT NULL, tax REAL NOT NULL, total REAL NOT NULL,
      paid INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS orders_by_table ON orders(table_id, paid);
    CREATE TABLE IF NOT EXISTS service_requests (
      id TEXT PRIMARY KEY, table_id TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('server','bill')),
      detail TEXT NOT NULL, split INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL CHECK (status IN ('open','acknowledged','done')),
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS security_log (
      id TEXT PRIMARY KEY, at INTEGER NOT NULL, table_id TEXT NOT NULL,
      type TEXT NOT NULL, kind TEXT NOT NULL, input TEXT NOT NULL, detail TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS staff_sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    -- The one device each table belongs to, until staff release it. Only a hash of its token is kept.
    CREATE TABLE IF NOT EXISTS table_claims (
      table_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, claimed_at INTEGER NOT NULL, last_seen INTEGER NOT NULL
    );
    -- Printed bills: numbered in order, each with a copy of what it said.
    CREATE TABLE IF NOT EXISTS bills (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, table_id TEXT NOT NULL, created_at INTEGER NOT NULL, order_ids TEXT NOT NULL, data TEXT NOT NULL
    );
    -- Orders a guest took back within the undo window: a copy of each, so nothing sent disappears without a trace.
    CREATE TABLE IF NOT EXISTS cancelled_orders (
      id TEXT PRIMARY KEY, table_id TEXT NOT NULL, cancelled_at INTEGER NOT NULL, data TEXT NOT NULL
    );
    -- How each table was settled. Amounts are in the restaurant's currency, rounded to cents.
    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY, table_id TEXT NOT NULL, at INTEGER NOT NULL, order_ids TEXT NOT NULL,
      method TEXT NOT NULL CHECK (method IN ('cash','card','upi','other')),
      amount REAL NOT NULL, tip REAL NOT NULL DEFAULT 0
    );
    -- The question the voice assistant is waiting on for each table, so a restart doesn't lose it.
    CREATE TABLE IF NOT EXISTS assistant_state (
      table_id TEXT PRIMARY KEY, pending TEXT, offered INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS allergen_log (
      id TEXT PRIMARY KEY, at INTEGER NOT NULL, table_id TEXT NOT NULL, item_name TEXT NOT NULL, allergen TEXT NOT NULL,
      answer TEXT NOT NULL CHECK (answer IN ('contains', 'free', 'unknown'))
    );
    -- Everyone who signs in to the dashboard, each with their own PIN and role. Only a keyed hash of
    -- each PIN is kept. The restaurant's own PIN (from the admin app, or STAFF_PIN) always signs in as the owner.
    CREATE TABLE IF NOT EXISTS staff (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('owner','manager','waiter','kitchen')),
      pin_key TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
    );
    -- Who did what: sign-ins, payments, discounts, voids, refunds, menu and settings changes.
    CREATE TABLE IF NOT EXISTS staff_activity (
      id TEXT PRIMARY KEY, at INTEGER NOT NULL, staff_id TEXT NOT NULL, staff_name TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS activity_by_time ON staff_activity(at);
    -- A discount waiting to be applied when the table pays.
    CREATE TABLE IF NOT EXISTS table_discounts (
      table_id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('percent','amount')), value REAL NOT NULL,
      reason TEXT NOT NULL, staff_name TEXT NOT NULL, at INTEGER NOT NULL
    );
    -- Dishes taken off an order after it was sent, with the reason and who did it.
    CREATE TABLE IF NOT EXISTS voids (
      id TEXT PRIMARY KEY, at INTEGER NOT NULL, order_id TEXT NOT NULL, table_id TEXT NOT NULL, item TEXT NOT NULL,
      qty INTEGER NOT NULL, amount REAL NOT NULL, reason TEXT NOT NULL, staff_name TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS refunds (
      id TEXT PRIMARY KEY, at INTEGER NOT NULL, payment_id TEXT NOT NULL, table_id TEXT NOT NULL,
      method TEXT NOT NULL CHECK (method IN ('cash','card','upi','other')), amount REAL NOT NULL, reason TEXT NOT NULL, staff_name TEXT NOT NULL
    );
    -- End-of-day closes: the report as it was, and the cash counted in the drawer.
    CREATE TABLE IF NOT EXISTS day_closes (
      id TEXT PRIMARY KEY, at INTEGER NOT NULL, from_at INTEGER NOT NULL, staff_name TEXT NOT NULL, counted_cash REAL, data TEXT NOT NULL
    );
  `);

  const q = (sql) => db.prepare(sql);
  // Columns added after the first release, for databases that already exist.
  const addColumn = (table, column, type) => {
    if (!q(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  addColumn('cart_lines', 'size', 'TEXT');
  addColumn('orders', 'service', 'REAL NOT NULL DEFAULT 0');
  addColumn('orders', 'billing', 'TEXT');
  // Sessions from before personal PINs have no staff member: they signed in with the restaurant PIN, as the owner.
  addColumn('staff_sessions', 'staff_id', 'TEXT');
  addColumn('staff_sessions', 'staff_name', 'TEXT');
  addColumn('staff_sessions', 'role', 'TEXT');
  // What each payment covered: food before discount, the discount, service, tax, and its invoice.
  addColumn('payments', 'gross', 'REAL');
  addColumn('payments', 'discount', 'REAL NOT NULL DEFAULT 0');
  addColumn('payments', 'service', 'REAL');
  addColumn('payments', 'tax', 'REAL');
  addColumn('payments', 'invoice', 'TEXT');
  addColumn('payments', 'staff_name', 'TEXT');
  const tx = (fn) => (...args) => {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(...args); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };

  if (!q('SELECT COUNT(*) n FROM menu_items').get().n) {
    tx(() => SEED_MENU.forEach((m, i) => q('INSERT INTO menu_items (id, sort, data) VALUES (?, ?, ?)').run(m.id, i, json(m))))();
  }

  if (!q('SELECT value FROM settings WHERE key = ?').get('table_occupancy_order_v1')) {
    q(`UPDATE table_statuses
       SET occupied = CASE WHEN EXISTS (
         SELECT 1 FROM orders WHERE orders.table_id = table_statuses.table_id AND orders.paid = 0
       ) THEN 1 ELSE 0 END`).run();
    q('INSERT INTO settings (key, value) VALUES (?, ?)').run('table_occupancy_order_v1', '1');
  }

  // ---------- menu ----------
  const menu = () => q('SELECT data FROM menu_items ORDER BY sort').all().map((r) => JSON.parse(r.data));
  const item = (itemId) => { const r = q('SELECT data FROM menu_items WHERE id = ?').get(itemId); return r ? JSON.parse(r.data) : null; };
  const saveItem = (m) => q('UPDATE menu_items SET data = ? WHERE id = ?').run(json(m), m.id);

  const updateItem = tx((itemId, patch) => {
    const m = item(itemId);
    if (!m) return null;
    const next = { ...m, ...patch };
    if (patch.vegan || patch.jain) next.diet = 'veg';
    if (patch.diet === 'nonveg') { next.vegan = false; next.jain = false; }
    saveItem(next);
    // Carts can't keep a size that no longer exists, or a line without one on a dish that now needs it.
    if ('sizes' in patch && hasSizes(next)) {
      for (const l of q('SELECT id, size FROM cart_lines WHERE item_id = ?').all(itemId)) {
        if (!sizeOf(next, l.size)) q('DELETE FROM cart_lines WHERE id = ?').run(l.id);
      }
    }
    return next;
  });

  const insertItems = (rows) => {
    let sort = q('SELECT COALESCE(MAX(sort), 0) s FROM menu_items').get().s;
    const taken = new Set(menu().map((m) => m.name.toLowerCase()));
    const added = [];
    for (const r of rows) {
      if (taken.has(r.name.toLowerCase())) continue;
      taken.add(r.name.toLowerCase());
      const m = { aliases: [], ...r, id: id('dish-').toLowerCase(), rating: null, reviews: 0, prep: 15, img: null, available: true, isNew: true };
      q('INSERT INTO menu_items (id, sort, data) VALUES (?, ?, ?)').run(m.id, ++sort, json(m));
      added.push(m);
    }
    return added;
  };
  const publishItems = tx(insertItems);
  // An imported menu that replaces the whole menu. Carts held the old dishes, so they are emptied;
  // orders already sent keep their own copy of each line.
  const replaceMenu = tx((rows) => {
    q('DELETE FROM menu_items').run();
    q('DELETE FROM cart_lines').run();
    return insertItems(rows);
  });

  // The restaurant's currency, imported menu sections ([{ id, label }]) and tax and bill details.
  // billingSet stays false until staff save those details, so the dashboard can ask for them.
  const menuMeta = () => {
    let sections = [];
    let saved = null;
    try { sections = JSON.parse(setting('menu_sections') || '[]'); } catch { /* keep none */ }
    let modifiers = null;
    try { saved = JSON.parse(setting('billing') || 'null'); } catch { /* keep none */ }
    try { modifiers = JSON.parse(setting('modifiers') || 'null'); } catch { /* keep the defaults */ }
    return { currency: setting('currency') || 'USD', sections, billing: { ...DEFAULT_BILLING, ...saved }, billingSet: !!saved, modifiers };
  };
  const setMenuMeta = ({ currency, sections, billing: details, modifiers }) => {
    if (currency) setting('currency', currency);
    if (sections) setting('menu_sections', JSON.stringify(sections));
    if (details) setting('billing', JSON.stringify(details));
    if (modifiers) setting('modifiers', JSON.stringify(modifiers));
  };

  // ---------- carts ----------
  const cart = (table) => q('SELECT id, item_id, qty, mods, size FROM cart_lines WHERE table_id = ? ORDER BY created_at')
    .all(table).map((r) => ({ id: r.id, itemId: r.item_id, qty: r.qty, mods: JSON.parse(r.mods), size: r.size || null }));
  const note = (table) => (q('SELECT note FROM table_notes WHERE table_id = ?').get(table) || {}).note || '';

  const writeToCart = (table, itemId, qty, mods, size = null) => {
    const key = [...mods].sort().join(',');
    const same = cart(table).find((l) => l.itemId === itemId && l.size === size && [...l.mods].sort().join(',') === key);
    if (same) q('UPDATE cart_lines SET qty = ? WHERE id = ?').run(Math.min(10, same.qty + qty), same.id);
    else q('INSERT INTO cart_lines (id, table_id, item_id, qty, mods, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id('L'), table, itemId, Math.min(10, qty), json(mods), size, now());
  };
  const addToCart = tx(writeToCart);
  const changeQty = tx((table, lineId, delta) => {
    const l = q('SELECT qty FROM cart_lines WHERE id = ? AND table_id = ?').get(lineId, table);
    if (!l) return false;
    const n = Math.min(10, l.qty + delta);
    if (n <= 0) q('DELETE FROM cart_lines WHERE id = ?').run(lineId);
    else q('UPDATE cart_lines SET qty = ? WHERE id = ?').run(n, lineId);
    return true;
  });
  const removeLine = (table, lineId) => q('DELETE FROM cart_lines WHERE id = ? AND table_id = ?').run(lineId, table).changes > 0;
  const removeItem = (table, itemId) => q('DELETE FROM cart_lines WHERE item_id = ? AND table_id = ?').run(itemId, table).changes > 0;
  const setNote = (table, text) => q('INSERT INTO table_notes (table_id, note) VALUES (?, ?) ON CONFLICT(table_id) DO UPDATE SET note = excluded.note').run(table, text);
  const tableStatuses = (tables) => Object.fromEntries(tables.map((table) => {
    const row = q('SELECT occupied FROM table_statuses WHERE table_id = ?').get(table);
    return [table, !!row?.occupied];
  }));
  const writeTableOccupied = (table, occupied) =>
    q('INSERT INTO table_statuses (table_id, occupied) VALUES (?, ?) ON CONFLICT(table_id) DO UPDATE SET occupied = excluded.occupied')
      .run(table, occupied ? 1 : 0);
  const setTableOccupied = tx(writeTableOccupied);
  const clearTable = (table) => {
    q('DELETE FROM cart_lines WHERE table_id = ?').run(table);
    q('DELETE FROM table_notes WHERE table_id = ?').run(table);
  };
  const resetTable = tx(clearTable);

  // ---------- orders ----------
  const rowToOrder = (r) => ({
    id: r.id, table: r.table_id, status: r.status, createdAt: r.created_at, kitchenAt: r.kitchen_at, servedAt: r.served_at,
    prepMins: r.prep_mins, note: r.note, lines: JSON.parse(r.lines), subtotal: r.subtotal, service: r.service, tax: r.tax, total: r.total, paid: !!r.paid,
    billing: r.billing ? JSON.parse(r.billing) : null,
  });
  const tableOrders = (table) => q('SELECT * FROM orders WHERE table_id = ? AND paid = 0 ORDER BY created_at DESC').all(table).map(rowToOrder);
  // Every order still being made, however many, plus up to 100 served in the last three hours.
  const recentOrders = () => [
    ...q("SELECT * FROM orders WHERE status != 'served' ORDER BY created_at DESC").all(),
    ...q("SELECT * FROM orders WHERE status = 'served' AND served_at > ? ORDER BY created_at DESC LIMIT 100").all(now() - 3 * 3600e3),
  ].sort((a, b) => b.created_at - a.created_at).map(rowToOrder);

  // Prices come only from the menu table, never from the client.
  const placeOrder = tx((table) => {
    const m = menu();
    const lines = cart(table).filter((l) => (m.find((x) => x.id === l.itemId) || {}).available);
    if (!lines.length) return null;
    const t = totals(m, lines);
    const items = lines.map((l) => m.find((x) => x.id === l.itemId));
    // Order numbers only ever go up, even when the newest order is taken back.
    const seq = Math.max(Number(setting('order_seq')) || 0, q('SELECT COALESCE(MAX(seq), 2040) s FROM orders').get().s) + 1;
    setting('order_seq', String(seq));
    const order = {
      id: 'ORD-' + seq, prepMins: Math.min(45, Math.max(...items.map((i) => i.prep)) + (lines.length - 1) * 2),
      lines: lines.map((l) => { const p = priceLine(m, l); const it = m.find((x) => x.id === l.itemId); return { itemId: l.itemId, name: withSize(it.name, it, l.size), size: l.size, qty: l.qty, mods: l.mods, unit: p.unit, total: p.total }; }),
    };
    // Each order keeps the amounts and rates it was sent with, whatever staff change later.
    const { taxRate, taxLabel, taxIncluded, serviceRate } = billing();
    q(`INSERT INTO orders (id, seq, table_id, status, created_at, prep_mins, note, lines, subtotal, service, tax, total, billing)
       VALUES (?, ?, ?, 'received', ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(order.id, seq, table, now(), order.prepMins, note(table), json(order.lines), t.subtotal, t.service, t.tax, t.total, json({ taxRate, taxLabel, taxIncluded, serviceRate }));
    writeTableOccupied(table, true);
    clearTable(table);
    return order.id;
  });
  // A guest may take an order back shortly after sending it, as long as the kitchen hasn't started it.
  // Its dishes go back into the cart so they can be changed.
  const cancelOrder = tx((table, orderId, windowMs) => {
    const r = q('SELECT * FROM orders WHERE id = ? AND table_id = ? AND paid = 0').get(orderId, table);
    if (!r) return { ok: false, reason: 'not_found' };
    if (r.status !== 'received' || r.created_at < now() - windowMs) return { ok: false, reason: 'too_late' };
    for (const l of JSON.parse(r.lines)) {
      const it = item(l.itemId);
      if (!it || (hasSizes(it) && !sizeOf(it, l.size))) continue;
      writeToCart(table, l.itemId, l.qty, l.mods, sizeOf(it, l.size) ? l.size : null);
    }
    if (r.note) setNote(table, note(table) ? `${note(table)}; ${r.note}` : r.note);
    q('INSERT INTO cancelled_orders (id, table_id, cancelled_at, data) VALUES (?, ?, ?, ?)').run(orderId, table, now(), json(rowToOrder(r)));
    q('DELETE FROM orders WHERE id = ?').run(orderId);
    return { ok: true, id: orderId };
  });
  const latestOrder = (table) => {
    const r = q('SELECT * FROM orders WHERE table_id = ? AND paid = 0 ORDER BY created_at DESC LIMIT 1').get(table);
    return r ? rowToOrder(r) : null;
  };
  // `from`, when given, is the status the screen showed: a second tap from another screen (or a
  // double tap) then does nothing instead of moving the order on twice.
  const advanceOrder = (orderId, from) => {
    const r = q('SELECT status FROM orders WHERE id = ?').get(orderId);
    if (!r) return false;
    if (from && from !== r.status) return true;
    if (r.status === 'received') q("UPDATE orders SET status = 'kitchen', kitchen_at = ? WHERE id = ?").run(now(), orderId);
    else if (r.status === 'kitchen') q("UPDATE orders SET status = 'served', served_at = ? WHERE id = ?").run(now(), orderId);
    return true;
  };

  // ---------- discounts ----------
  const discountOf = (table) => {
    const r = q('SELECT * FROM table_discounts WHERE table_id = ?').get(table);
    return r ? { kind: r.kind, value: r.value, reason: r.reason, by: r.staff_name, at: r.at } : null;
  };
  const setDiscount = (table, d, who) => (d
    ? q('INSERT INTO table_discounts (table_id, kind, value, reason, staff_name, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(table_id) DO UPDATE SET kind = excluded.kind, value = excluded.value, reason = excluded.reason, staff_name = excluded.staff_name, at = excluded.at')
      .run(table, d.kind, d.value, d.reason, who.name, now())
    : q('DELETE FROM table_discounts WHERE table_id = ?').run(table));
  const discounts = () => Object.fromEntries(q('SELECT table_id FROM table_discounts').all().map((r) => [r.table_id, discountOf(r.table_id)]));
  // What a set of orders comes to, after the table's discount. The discount comes off the food;
  // service charge and tax shrink in the same proportion, as they are charged on the food.
  const amountsFor = (orders, d) => {
    const sum = (k, list = orders) => r2(list.reduce((s, o) => s + o[k], 0));
    const subtotal = sum('subtotal'), service = sum('service'), tax = sum('tax'), total = sum('total');
    if (!d || subtotal <= 0) return { subtotal, discount: 0, service, tax, total };
    const discount = r2(Math.min(subtotal, d.kind === 'percent' ? subtotal * d.value / 100 : d.value));
    const f = 1 - discount / subtotal;
    const addedTax = sum('tax', orders.filter((o) => !(o.billing && o.billing.taxIncluded)));
    const s2 = r2(service * f);
    return { subtotal, discount, service: s2, tax: r2(tax * f), total: r2(subtotal - discount + s2 + addedTax * f) };
  };

  // ---------- bills (tax invoices) ----------
  // Invoice numbers run in order through each financial year (April to March for restaurants billing
  // in rupees, as GST requires; the calendar year elsewhere), e.g. 2026-27/0001, with an optional prefix.
  const yearOf = (t) => {
    const d = new Date(t);
    if ((setting('currency') || 'USD') !== 'INR') return String(d.getFullYear());
    const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
    return `${y}-${String(y + 1).slice(2)}`;
  };
  const nextInvoice = (at) => {
    const fy = yearOf(at);
    const n = (Number(setting(`invoice_seq_${fy}`)) || 0) + 1;
    setting(`invoice_seq_${fy}`, String(n));
    return `${menuMeta().billing.invoicePrefix || ''}${fy}/${String(n).padStart(4, '0')}`;
  };
  // A new bill for these orders, numbered. Lines for the same dish are merged.
  const issueBill = (table, orders, { restaurant, split = 1 }) => {
    const merged = new Map();
    for (const l of orders.flatMap((o) => o.lines)) {
      const key = `${l.itemId}|${l.size || ''}|${[...l.mods].sort().join(',')}`;
      const m = merged.get(key);
      if (m) { m.qty += l.qty; m.total = r2(m.total + l.total); } else merged.set(key, { name: l.name, mods: l.mods, qty: l.qty, unit: l.unit, total: l.total });
    }
    // The rates to print, when all the orders were sent with the same ones.
    const rates = orders.map((o) => json(o.billing));
    const details = menuMeta().billing;
    const d = discountOf(table);
    const at = now();
    const data = {
      table, at, orders: orders.map((o) => o.id), restaurant, address: details.address, taxId: details.taxId, footer: details.footer,
      sac: details.sac || '', taxSplit: !!details.taxSplit, lines: [...merged.values()], ...amountsFor(orders, d), split,
      discountNote: d ? `${d.kind === 'percent' ? `${d.value}%` : 'Amount'}${d.reason ? `: ${d.reason}` : ''}` : '',
      billing: new Set(rates).size === 1 ? orders[0].billing : null, taxLabel: (orders[orders.length - 1].billing || details).taxLabel,
      invoice: nextInvoice(at),
    };
    const { lastInsertRowid } = q('INSERT INTO bills (table_id, created_at, order_ids, data) VALUES (?, ?, ?, ?)').run(table, at, json(data.orders), json(data));
    data.number = Number(lastInsertRowid);
    q('UPDATE bills SET data = ? WHERE seq = ?').run(json(data), lastInsertRowid);
    return data;
  };
  // The bill for a table's open orders. Printing it again keeps its number; orders added, taken back
  // or voided since then, or a new discount, make it a new bill, and the old one is marked replaced so
  // the day report can list it. With nothing open, the table's last bill can be printed again.
  const billFor = (table, orders, { restaurant, split }) => {
    const last = q('SELECT * FROM bills WHERE table_id = ? ORDER BY seq DESC LIMIT 1').get(table);
    const lastData = last ? JSON.parse(last.data) : null;
    const amounts = amountsFor(orders, discountOf(table));
    if (lastData && last.order_ids === json(orders.map((o) => o.id)) && !lastData.replacedBy && lastData.total === amounts.total) {
      const again = { ...lastData, split };
      q('UPDATE bills SET data = ? WHERE seq = ?').run(json(again), last.seq);
      return again;
    }
    const bill = issueBill(table, orders, { restaurant, split });
    if (lastData && !lastData.paid && !lastData.replacedBy) q('UPDATE bills SET data = ? WHERE seq = ?').run(json({ ...lastData, replacedBy: bill.invoice }), last.seq);
    return bill;
  };
  const createBill = tx((table, { restaurant }) => {
    const orders = tableOrders(table).reverse();
    if (!orders.length) {
      const last = q('SELECT data FROM bills WHERE table_id = ? ORDER BY seq DESC LIMIT 1').get(table);
      return last ? { ...JSON.parse(last.data), reprint: true } : null;
    }
    const open = q("SELECT split FROM service_requests WHERE table_id = ? AND type = 'bill' AND status != 'done' ORDER BY created_at DESC LIMIT 1").get(table);
    return billFor(table, orders, { restaurant, split: open ? open.split : 1 });
  });
  const bill = (invoice) => { const r = q("SELECT data FROM bills WHERE json_extract(data, '$.invoice') = ?").get(invoice); return r ? JSON.parse(r.data) : null; };

  // ---------- voids ----------
  // Takes `qty` of one line off an order that hasn't been paid, and works its amounts out again with
  // the rates it was sent with. An order with nothing left goes to the cancelled list.
  const voidLine = tx((orderId, index, qty, reason, who) => {
    const r = q('SELECT * FROM orders WHERE id = ? AND paid = 0').get(orderId);
    const lines = r ? JSON.parse(r.lines) : [];
    const l = lines[index];
    if (!l) return { ok: false };
    const n = Math.min(qty, l.qty);
    const each = l.total / l.qty;
    const amount = r2(each * n);
    if (n === l.qty) lines.splice(index, 1); else { l.qty -= n; l.total = r2(each * l.qty); }
    q('INSERT INTO voids (id, at, order_id, table_id, item, qty, amount, reason, staff_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id('VOID-'), now(), orderId, r.table_id, l.name, n, amount, reason, who.name);
    if (!lines.length) {
      q('INSERT INTO cancelled_orders (id, table_id, cancelled_at, data) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING').run(orderId, r.table_id, now(), json({ ...rowToOrder(r), voided: { reason, by: who.name } }));
      q('DELETE FROM orders WHERE id = ?').run(orderId);
      return { ok: true, item: l.name, qty: n, amount, table: r.table_id, orderGone: true };
    }
    const b = r.billing ? { ...DEFAULT_BILLING, ...JSON.parse(r.billing) } : billing();
    const a = billAmounts(r2(lines.reduce((s, x) => s + x.total, 0)), b);
    q('UPDATE orders SET lines = ?, subtotal = ?, service = ?, tax = ?, total = ? WHERE id = ?').run(json(lines), a.subtotal, a.service, a.tax, a.total, orderId);
    return { ok: true, item: l.name, qty: n, amount, table: r.table_id, orderGone: false };
  });
  const voidsSince = (since) => q('SELECT * FROM voids WHERE at > ? ORDER BY at DESC').all(since)
    .map((r) => ({ id: r.id, at: r.at, order: r.order_id, table: r.table_id, item: r.item, qty: r.qty, amount: r.amount, reason: r.reason, by: r.staff_name }));

  // ---------- table claims ----------
  // A table belongs to the first device that opens it, until staff release it.
  const claimOf = (table) => {
    const r = q('SELECT token_hash, claimed_at, last_seen FROM table_claims WHERE table_id = ?').get(table);
    return r ? { tokenHash: r.token_hash, claimedAt: r.claimed_at, lastSeen: r.last_seen } : null;
  };
  const claimedBy = (tokenHash) => q('SELECT table_id FROM table_claims WHERE token_hash = ? ORDER BY claimed_at').all(tokenHash).map((r) => r.table_id);
  const claimTable = tx((table, tokenHash) => {
    if (claimOf(table)) return false;
    q('INSERT INTO table_claims (table_id, token_hash, claimed_at, last_seen) VALUES (?, ?, ?, ?)').run(table, tokenHash, now(), now());
    return true;
  });
  const touchClaim = (table) => q('UPDATE table_claims SET last_seen = ? WHERE table_id = ? AND last_seen < ?').run(now(), table, now() - 60e3);
  const releaseTable = (table) => q('DELETE FROM table_claims WHERE table_id = ?').run(table).changes > 0;
  const claims = () => Object.fromEntries(q('SELECT table_id, claimed_at, last_seen FROM table_claims').all()
    .map((r) => [r.table_id, { claimedAt: r.claimed_at, lastSeen: r.last_seen }]));

  // ---------- service requests ----------
  const rowToReq = (r) => ({ id: r.id, table: r.table_id, type: r.type, detail: r.detail, split: r.split, status: r.status, at: r.created_at });
  const requests = (table) => (table
    ? q("SELECT * FROM service_requests WHERE table_id = ? AND (status != 'done' OR created_at > ?) ORDER BY created_at DESC").all(table, now() - 600e3)
    : q("SELECT * FROM service_requests WHERE status != 'done' OR created_at > ? ORDER BY created_at DESC LIMIT 100").all(now() - 3 * 3600e3)
  ).map(rowToReq);
  const addRequest = (table, type, detail, split = 1) =>
    q("INSERT INTO service_requests (id, table_id, type, detail, split, status, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?)").run(id('REQ-'), table, type, detail, split, now());
  // Settling a table: its unpaid orders (up to `upTo`, when given) are marked paid, the payment is
  // recorded with its method, tip, discount and invoice, open bill requests close and the table is
  // free again. Every payment has a bill: the one already printed for these orders, or a new one.
  // Returns the payment, or null when there was nothing to pay.
  const writeSettle = (table, { method = 'other', tip = 0, upTo = null, restaurant = '', who = null } = {}) => {
    const open = q('SELECT * FROM orders WHERE table_id = ? AND paid = 0 AND created_at <= ? ORDER BY created_at').all(table, upTo ?? now()).map(rowToOrder);
    const split = (q("SELECT split FROM service_requests WHERE table_id = ? AND type = 'bill' AND status != 'done' ORDER BY created_at DESC LIMIT 1").get(table) || {}).split || 1;
    q("UPDATE service_requests SET status = 'done' WHERE table_id = ? AND type = 'bill' AND status != 'done'").run(table);
    writeTableOccupied(table, false);
    if (!open.length) { setDiscount(table, null); return null; }
    const ids = open.map((o) => o.id);
    const b = billFor(table, open, { restaurant, split });
    for (const orderId of ids) q('UPDATE orders SET paid = 1 WHERE id = ?').run(orderId);
    const payment = { id: id('PAY-'), table, at: now(), orders: ids, method, amount: b.total, tip: r2(tip), gross: b.subtotal, discount: b.discount, service: b.service, tax: b.tax, invoice: b.invoice, by: who ? who.name : '' };
    q('INSERT INTO payments (id, table_id, at, order_ids, method, amount, tip, gross, discount, service, tax, invoice, staff_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(payment.id, table, payment.at, json(ids), method, payment.amount, payment.tip, payment.gross, payment.discount, payment.service, payment.tax, payment.invoice, payment.by);
    const seq = (q("SELECT seq FROM bills WHERE json_extract(data, '$.invoice') = ?").get(b.invoice) || {}).seq;
    if (seq) q('UPDATE bills SET data = ? WHERE seq = ?').run(json({ ...b, paid: { method, at: payment.at, tip: payment.tip } }), seq);
    setDiscount(table, null);
    return payment;
  };
  const settleTable = tx(writeSettle);
  // What each table still owes, for the dashboard: { T3: 1240.5 }.
  // What each table still owes, after its discount: { T3: 1240.5 }.
  const unpaidTotals = () => Object.fromEntries(q('SELECT DISTINCT table_id FROM orders WHERE paid = 0').all()
    .map((r) => [r.table_id, amountsFor(tableOrders(r.table_id), discountOf(r.table_id)).total]));
  const rowToPayment = (r) => ({
    id: r.id, table: r.table_id, at: r.at, orders: JSON.parse(r.order_ids), method: r.method, amount: r.amount, tip: r.tip,
    gross: r.gross, discount: r.discount || 0, service: r.service, tax: r.tax, invoice: r.invoice, by: r.staff_name || '',
    refunded: r2(q('SELECT COALESCE(SUM(amount), 0) s FROM refunds WHERE payment_id = ?').get(r.id).s),
  });
  const payments = (since = now() - 24 * 3600e3) => q('SELECT * FROM payments WHERE at > ? ORDER BY at DESC').all(since).map(rowToPayment);
  // Closing a bill request settles the orders the guest asked to pay for.
  const setRequestStatus = tx((reqId, status, pay = {}) => {
    const r = q('SELECT * FROM service_requests WHERE id = ?').get(reqId);
    if (!r) return false;
    q('UPDATE service_requests SET status = ? WHERE id = ?').run(status, reqId);
    if (r.type === 'bill' && status === 'done') writeSettle(r.table_id, { ...pay, upTo: r.created_at });
    return true;
  });
  // Tables that still have something on them: unpaid orders, a cart or a device holding them.
  const busyTables = (tables) => tables.filter((t) =>
    q('SELECT 1 FROM orders WHERE table_id = ? AND paid = 0').get(t) || q('SELECT 1 FROM cart_lines WHERE table_id = ?').get(t) || claimOf(t));
  const cancelledOrders = () => q('SELECT data FROM cancelled_orders WHERE cancelled_at > ? ORDER BY cancelled_at DESC').all(now() - 24 * 3600e3).map((r) => JSON.parse(r.data));

  // ---------- assistant conversation state ----------
  const assistantPending = (table) => {
    const r = q('SELECT pending FROM assistant_state WHERE table_id = ?').get(table);
    try { return r && r.pending ? JSON.parse(r.pending) : null; } catch { return null; }
  };
  const setAssistantPending = (table, value) => q('INSERT INTO assistant_state (table_id, pending) VALUES (?, ?) ON CONFLICT(table_id) DO UPDATE SET pending = excluded.pending').run(table, value ? json(value) : null);
  const assistantOffered = (table) => !!(q('SELECT offered FROM assistant_state WHERE table_id = ?').get(table) || {}).offered;
  const setAssistantOffered = (table, value) => q('INSERT INTO assistant_state (table_id, offered) VALUES (?, ?) ON CONFLICT(table_id) DO UPDATE SET offered = excluded.offered').run(table, value ? 1 : 0);
  const forgetAssistant = (table) => (table ? q('DELETE FROM assistant_state WHERE table_id = ?').run(table) : q('DELETE FROM assistant_state').run());

  // ---------- refunds ----------
  // Money given back on a payment, up to what was paid for the food (tips aren't refunded here).
  const refund = tx((paymentId, { amount, method, reason }, who) => {
    const p = q('SELECT * FROM payments WHERE id = ?').get(paymentId);
    if (!p) return { ok: false, reason: 'not_found' };
    const done = q('SELECT COALESCE(SUM(amount), 0) s FROM refunds WHERE payment_id = ?').get(paymentId).s;
    const left = r2(p.amount - done);
    if (amount > left + 0.001) return { ok: false, reason: 'too_much', left };
    const r = { id: id('REF-'), at: now(), payment: paymentId, table: p.table_id, method, amount: r2(amount), reason, by: who.name, invoice: p.invoice };
    q('INSERT INTO refunds (id, at, payment_id, table_id, method, amount, reason, staff_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(r.id, r.at, paymentId, p.table_id, method, r.amount, reason, who.name);
    return { ok: true, refund: r };
  });
  const refundsSince = (since) => q('SELECT r.*, p.invoice FROM refunds r LEFT JOIN payments p ON p.id = r.payment_id WHERE r.at > ? ORDER BY r.at DESC').all(since)
    .map((r) => ({ id: r.id, at: r.at, payment: r.payment_id, table: r.table_id, method: r.method, amount: r.amount, reason: r.reason, by: r.staff_name, invoice: r.invoice }));

  // ---------- staff ----------
  const rowToStaff = (r) => ({ id: r.id, name: r.name, role: r.role, active: !!r.active, createdAt: r.created_at });
  const staffList = () => q('SELECT * FROM staff ORDER BY active DESC, created_at').all().map(rowToStaff);
  const staffByPinKey = (key) => { const r = q('SELECT * FROM staff WHERE pin_key = ? AND active = 1').get(key); return r ? rowToStaff(r) : null; };
  const staffMember = (staffId) => { const r = q('SELECT * FROM staff WHERE id = ?').get(staffId); return r ? rowToStaff(r) : null; };
  const pinKeyTaken = (key, exceptId = '') => !!q('SELECT 1 FROM staff WHERE pin_key = ? AND id != ?').get(key, exceptId);
  const addStaff = ({ name, role, pinKey }) => {
    const m = { id: id('STF-'), name, role, active: true, createdAt: now() };
    q('INSERT INTO staff (id, name, role, pin_key, active, created_at) VALUES (?, ?, ?, ?, 1, ?)').run(m.id, name, role, pinKey, m.createdAt);
    return m;
  };
  // A new PIN, a new role or switching someone off signs them out everywhere. Switching off frees
  // their PIN for someone else; switching back on needs a new one.
  const updateStaff = tx((staffId, { name, role, pinKey, active }) => {
    const m = staffMember(staffId);
    if (!m) return null;
    if (name) q('UPDATE staff SET name = ? WHERE id = ?').run(name, staffId);
    if (role) q('UPDATE staff SET role = ? WHERE id = ?').run(role, staffId);
    if (pinKey) q('UPDATE staff SET pin_key = ?, active = 1 WHERE id = ?').run(pinKey, staffId);
    if (active === false) q('UPDATE staff SET active = 0, pin_key = ? WHERE id = ?').run(`off:${staffId}`, staffId);
    if (pinKey || active === false || (role && role !== m.role)) q('DELETE FROM staff_sessions WHERE staff_id = ?').run(staffId);
    if (name) q('UPDATE staff_sessions SET staff_name = ? WHERE staff_id = ?').run(name, staffId);
    return staffMember(staffId);
  });
  const logActivity = (who, action, detail = '') => {
    q('INSERT INTO staff_activity (id, at, staff_id, staff_name, action, detail) VALUES (?, ?, ?, ?, ?, ?)').run(id('ACT-'), now(), who.id, who.name, action, String(detail).slice(0, 300));
    q('DELETE FROM staff_activity WHERE at < ?').run(now() - 365 * 864e5);
  };
  const activity = ({ since = now() - 7 * 864e5, limit = 300 } = {}) => q('SELECT * FROM staff_activity WHERE at > ? ORDER BY at DESC LIMIT ?').all(since, limit)
    .map((r) => ({ id: r.id, at: r.at, staffId: r.staff_id, by: r.staff_name, action: r.action, detail: r.detail }));

  // ---------- end of day ----------
  const lastClose = () => q('SELECT * FROM day_closes ORDER BY at DESC LIMIT 1').get() || null;
  // Everything taken since the last close (or the last 24 hours, before the first one).
  const report = ({ from = lastClose()?.at ?? now() - 24 * 3600e3, to = now(), float = 0 } = {}) => {
    const pays = q('SELECT * FROM payments WHERE at > ? AND at <= ? ORDER BY at').all(from, to).map(rowToPayment);
    const refunds = q('SELECT * FROM refunds WHERE at > ? AND at <= ?').all(from, to);
    const voids = q('SELECT * FROM voids WHERE at > ? AND at <= ?').all(from, to);
    const cancelled = q('SELECT data FROM cancelled_orders WHERE cancelled_at > ? AND cancelled_at <= ?').all(from, to).map((r) => JSON.parse(r.data));
    const orders = pays.flatMap((p) => p.orders).map((oid) => q('SELECT * FROM orders WHERE id = ?').get(oid)).filter(Boolean).map(rowToOrder);
    const sum = (list, f) => r2(list.reduce((s, x) => s + (f(x) || 0), 0));
    // Payments recorded before these columns existed: their amounts come from their orders.
    const ordersOf = (p) => orders.filter((o) => p.orders.includes(o.id));
    const gross = sum(pays, (p) => p.gross ?? sum(ordersOf(p), (o) => o.subtotal));
    const service = sum(pays, (p) => p.service ?? sum(ordersOf(p), (o) => o.service));
    const tax = sum(pays, (p) => p.tax ?? sum(ordersOf(p), (o) => o.tax));
    const methods = ['cash', 'card', 'upi', 'other'];
    const byMethod = Object.fromEntries(methods.map((m) => [m, {
      amount: sum(pays.filter((p) => p.method === m), (p) => p.amount), tips: sum(pays.filter((p) => p.method === m), (p) => p.tip),
      refunds: sum(refunds.filter((r) => r.method === m), (r) => r.amount), count: pays.filter((p) => p.method === m).length,
    }]));
    const dishes = new Map();
    for (const l of orders.flatMap((o) => o.lines)) { const d = dishes.get(l.name) || { name: l.name, qty: 0, total: 0 }; d.qty += l.qty; d.total = r2(d.total + l.total); dishes.set(l.name, d); }
    const people = new Map();
    for (const p of pays) { const k = p.by || 'Not recorded'; const x = people.get(k) || { name: k, payments: 0, amount: 0 }; x.payments++; x.amount = r2(x.amount + p.amount); people.set(k, x); }
    const replaced = q("SELECT data FROM bills WHERE created_at > ? AND created_at <= ? AND json_extract(data, '$.replacedBy') IS NOT NULL").all(from, to)
      .map((r) => { const b = JSON.parse(r.data); return { invoice: b.invoice, replacedBy: b.replacedBy, table: b.table }; });
    const invoices = pays.map((p) => p.invoice).filter(Boolean);
    const collected = sum(pays, (p) => p.amount);
    const refunded = sum(refunds, (r) => r.amount);
    const cashIn = byMethod.cash.amount + byMethod.cash.tips - byMethod.cash.refunds;
    return {
      from, to, payments: pays.length, orders: orders.length, guestsTables: new Set(pays.map((p) => p.table)).size,
      gross, discounts: sum(pays, (p) => p.discount), net: r2(gross - sum(pays, (p) => p.discount)), service, tax, collected,
      tips: sum(pays, (p) => p.tip), refunded, takings: r2(collected - refunded), byMethod,
      voids: { count: voids.length, amount: sum(voids, (v) => v.amount), list: voids.map((v) => ({ at: v.at, table: v.table_id, item: v.item, qty: v.qty, amount: v.amount, reason: v.reason, by: v.staff_name })) },
      cancelled: cancelled.length, discountsList: pays.filter((p) => p.discount > 0).map((p) => ({ invoice: p.invoice, table: p.table, amount: p.discount, by: p.by })),
      refundsList: refunds.map((r) => ({ at: r.at, table: r.table_id, method: r.method, amount: r.amount, reason: r.reason, by: r.staff_name })),
      topDishes: [...dishes.values()].sort((a, b) => b.qty - a.qty).slice(0, 10), people: [...people.values()],
      firstInvoice: invoices[0] || '', lastInvoice: invoices[invoices.length - 1] || '', replacedInvoices: replaced,
      unpaid: r2(Object.values(unpaidTotals()).reduce((s, v) => s + v, 0)),
      float: r2(float), expectedCash: r2(float + cashIn),
    };
  };
  const closeDay = tx(({ countedCash = null, float = 0 }, who) => {
    const r = report({ float });
    const close = { id: id('DAY-'), at: r.to, from: r.from, by: who.name, countedCash, difference: countedCash === null ? null : r2(countedCash - r.expectedCash), report: r };
    q('INSERT INTO day_closes (id, at, from_at, staff_name, counted_cash, data) VALUES (?, ?, ?, ?, ?, ?)').run(close.id, close.at, close.from, who.name, countedCash, json(close));
    return close;
  });
  const dayCloses = (limit = 30) => q('SELECT data FROM day_closes ORDER BY at DESC LIMIT ?').all(limit).map((r) => JSON.parse(r.data));

  // ---------- security log ----------
  const logSecurity = (e) => {
    q('INSERT INTO security_log (id, at, table_id, type, kind, input, detail) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id('SEC-'), now(), e.table, e.type, e.kind, String(e.input).slice(0, 240), e.detail);
    q('DELETE FROM security_log WHERE id NOT IN (SELECT id FROM security_log ORDER BY at DESC LIMIT 500)').run();
  };
  const security = () => q('SELECT * FROM security_log ORDER BY at DESC LIMIT 100').all()
    .map((r) => ({ id: r.id, at: r.at, table: r.table_id, type: r.type, kind: r.kind, input: r.input, detail: r.detail }));

  // ---------- staff auth ----------
  const setting = (key, value) => {
    if (value === undefined) return (q('SELECT value FROM settings WHERE key = ?').get(key) || {}).value;
    q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  };
  // `who` is the staff member signing in: { id, name, role }.
  const addSession = (hash, ttlMs, who = { id: 'owner', name: 'Owner', role: 'owner' }) => {
    q('DELETE FROM staff_sessions WHERE expires_at < ?').run(now());
    q('INSERT INTO staff_sessions (token_hash, expires_at, staff_id, staff_name, role) VALUES (?, ?, ?, ?, ?)').run(hash, now() + ttlMs, who.id, who.name, who.role);
  };
  const hasSession = (hash) => !!q('SELECT 1 FROM staff_sessions WHERE token_hash = ? AND expires_at > ?').get(hash, now());
  const sessionOf = (hash) => {
    const r = q('SELECT staff_id, staff_name, role FROM staff_sessions WHERE token_hash = ? AND expires_at > ?').get(hash, now());
    return r ? { id: r.staff_id || 'owner', name: r.staff_name || 'Owner', role: r.role || 'owner' } : null;
  };
  const dropSession = (hash) => q('DELETE FROM staff_sessions WHERE token_hash = ?').run(hash);
  const dropAllSessions = () => q('DELETE FROM staff_sessions').run();

  // ---------- allergy questions ----------
  // A record of what each table was told, so staff can see it and follow up.
  const logAllergen = (table, itemName, allergen, answer) => {
    q('INSERT INTO allergen_log (id, at, table_id, item_name, allergen, answer) VALUES (?, ?, ?, ?, ?, ?)').run(id('ALG-'), now(), table, itemName, allergen, answer);
    q('DELETE FROM allergen_log WHERE at < ?').run(now() - 30 * 864e5);
  };
  const allergenLog = () => q('SELECT * FROM allergen_log ORDER BY at DESC LIMIT 60').all()
    .map((r) => ({ id: r.id, at: r.at, table: r.table_id, item: r.item_name, allergen: r.allergen, answer: r.answer }));

  // ---------- backups ----------
  // VACUUM INTO writes a consistent copy even while the server keeps working.
  const backupTo = (file) => db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);

  return {
    db, menu, item, updateItem, publishItems, replaceMenu, menuMeta, setMenuMeta, cart, note, addToCart, changeQty, removeLine, removeItem, setNote, resetTable,
    tableOrders, recentOrders, placeOrder, cancelOrder, cancelledOrders, latestOrder, advanceOrder, requests, addRequest, setRequestStatus, tableStatuses, setTableOccupied,
    settleTable, unpaidTotals, payments, busyTables, assistantPending, setAssistantPending, assistantOffered, setAssistantOffered, forgetAssistant,
    logSecurity, security, setting, addSession, hasSession, sessionOf, dropSession, dropAllSessions,
    discountOf, setDiscount, discounts, bill, voidLine, voidsSince, refund, refundsSince,
    staffList, staffByPinKey, staffMember, pinKeyTaken, addStaff, updateStaff, logActivity, activity, report, closeDay, dayCloses, lastClose,
    logAllergen, allergenLog, backupTo, createBill, claimOf, claimedBy, claimTable, touchClaim, releaseTable, claims,
  };
}
