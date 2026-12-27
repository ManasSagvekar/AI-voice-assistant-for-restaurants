// Receipt printers on the restaurant's network: kitchen tickets (KOT) the moment an order comes in,
// and bills and receipts when staff ask. Most restaurant thermal printers (Epson, TVS, Xprinter,
// Rugtek…) take ESC/POS text on TCP port 9100. A print that fails is kept, so the dashboard can say so
// and offer to print it from the browser instead.
import net from 'node:net';
import { fmt, currency, describeSplit, MODIFIERS } from '../shared/engine.js';

const ESC = '\x1b', GS = '\x1d';
const INIT = `${ESC}@`, BOLD = `${ESC}E\x01`, NOBOLD = `${ESC}E\x00`, BIG = `${GS}!\x11`, TALL = `${GS}!\x01`, NORMAL = `${GS}!\x00`;
const CENTER = `${ESC}a\x01`, LEFT = `${ESC}a\x00`, CUT = `\n\n\n${GS}V\x42\x00`;

// Printers only know plain ASCII here: accents are dropped, and anything else becomes '?'.
const ascii = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"')
  .replace(/[\u2013\u2014]/g, '-').replace(/\u00d7/g, 'x').replace(/[^\x20-\x7e\n]/g, '?');
const money = (n) => {
  const s = fmt(n);
  const code = currency();
  return /^[\x20-\x7e]*$/.test(s) ? s : s.replace(/[^\x20-\x7e]+/g, code === 'INR' ? 'Rs.' : `${code} `);
};
const modsText = (mods) => (mods || []).map((k) => (MODIFIERS[k] ? MODIFIERS[k].label : k)).join(', ');
const tableName = (t) => `Table ${String(t).slice(1)}`;
const when = (t) => new Date(t).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

// Text laid out for a paper `width` characters wide (48 on 80 mm paper, 32 on 58 mm).
function layout(width) {
  const wrap = (s, w = width) => {
    const out = [];
    for (const para of ascii(s).split('\n')) {
      let line = '';
      for (const word of para.split(/\s+/).filter(Boolean)) {
        if ((line + ' ' + word).trim().length > w) { if (line) out.push(line); line = word.slice(0, w); } else line = (line + ' ' + word).trim();
      }
      out.push(line);
    }
    return out;
  };
  const pair = (left, right) => {
    const r = ascii(right);
    const lines = wrap(left, width - r.length - 1);
    lines[lines.length - 1] = lines[lines.length - 1].padEnd(width - r.length) + r;
    return lines.join('\n');
  };
  const rule = (ch = '-') => ch.repeat(width);
  return { wrap: (s) => wrap(s).join('\n'), pair, rule };
}

export function kitchenTicket(order, width = 48, { reprint = false } = {}) {
  const { wrap, rule } = layout(width);
  const out = [INIT, CENTER, BOLD, BIG, ascii(`${tableName(order.table)}`), NORMAL, '\n', ascii(`KITCHEN ${reprint ? '(COPY) ' : ''}- ${order.id}`), NOBOLD, '\n', when(order.createdAt), '\n', LEFT, rule(), '\n'];
  for (const l of order.lines) {
    out.push(BOLD, TALL, wrap(`${l.qty} x ${l.name}`), NORMAL, NOBOLD, '\n');
    if (l.mods && l.mods.length) out.push(wrap(`   ${modsText(l.mods)}`), '\n');
  }
  if (order.note) out.push(rule(), '\n', BOLD, wrap(`NOTE: ${order.note}`), NOBOLD, '\n');
  out.push(rule(), CUT);
  return out.join('');
}

export function voidTicket(v, width = 48) {
  const { wrap, rule } = layout(width);
  return [INIT, CENTER, BOLD, BIG, 'VOID', NORMAL, '\n', ascii(`${tableName(v.table)} - ${v.order}`), NOBOLD, '\n', when(Date.now()), '\n', LEFT, rule(), '\n',
    BOLD, TALL, wrap(`${v.qty} x ${v.item}`), NORMAL, NOBOLD, '\n', wrap(`Reason: ${v.reason}`), '\n', wrap(`By: ${v.by}`), '\n', rule(), CUT].join('');
}

// A bill, or a receipt once it is paid. With GST split on, the tax shows as CGST and SGST halves.
export function billTicket(b, width = 48) {
  const { wrap, pair, rule } = layout(width);
  const rate = b.billing ? b.billing.taxRate : null;
  const label = b.taxLabel || 'Tax';
  const out = [INIT, CENTER, BOLD, TALL, wrap(b.restaurant || ''), NORMAL, NOBOLD, '\n'];
  if (b.address) out.push(wrap(b.address), '\n');
  if (b.taxId) out.push(wrap(`${label === 'GST' ? 'GSTIN' : 'Tax no.'} ${b.taxId}`), '\n');
  out.push(BOLD, b.taxId ? 'TAX INVOICE' : 'BILL', b.reprint ? ' (COPY)' : '', NOBOLD, '\n', LEFT, rule(), '\n');
  out.push(pair(`Invoice ${b.invoice || b.number}`, tableName(b.table)), '\n', pair(when(b.at), b.sac ? `SAC ${b.sac}` : ''), '\n', rule(), '\n');
  for (const l of b.lines) {
    out.push(pair(`${l.qty} x ${l.name}`, money(l.total)), '\n');
    if (l.mods && l.mods.length) out.push(wrap(`   ${modsText(l.mods)}`), '\n');
  }
  out.push(rule(), '\n', pair('Subtotal', money(b.subtotal)), '\n');
  if (b.discount > 0) out.push(pair(`Discount${b.discountNote ? ` (${b.discountNote})` : ''}`, `-${money(b.discount)}`), '\n');
  if (b.service > 0) out.push(pair(`Service charge${b.billing ? ` ${b.billing.serviceRate}%` : ''}`, money(b.service)), '\n');
  if (b.tax > 0) {
    const inc = b.billing && b.billing.taxIncluded ? 'Incl. ' : '';
    if (b.taxSplit) {
      const half = Math.round(b.tax * 50) / 100;
      const h = rate === null ? '' : ` ${rate / 2}%`;
      out.push(pair(`${inc}CGST${h}`, money(half)), '\n', pair(`${inc}SGST${h}`, money(Math.round((b.tax - half) * 100) / 100)), '\n');
    } else out.push(pair(`${inc}${label}${rate === null ? '' : ` ${rate}%`}`, money(b.tax)), '\n');
  }
  out.push(rule('='), '\n', BOLD, TALL, pair('TOTAL', money(b.total)), NORMAL, NOBOLD, '\n', rule('='), '\n');
  if (b.split > 1) out.push(wrap(`Split ${b.split} ways: ${ascii(describeSplit(b.total, b.split, { each: true }))}`), '\n');
  if (b.paid) out.push(pair(`Paid by ${b.paid.method.toUpperCase()}`, money(b.total + (b.paid.tip || 0))), '\n', b.paid.tip ? `${pair('  includes tip', money(b.paid.tip))}\n` : '');
  if (b.footer) out.push('\n', CENTER, wrap(b.footer), '\n', LEFT);
  out.push(CUT);
  return out.join('');
}

export function reportTicket(r, { restaurant = '', width = 48, closed = null } = {}) {
  const { wrap, pair, rule } = layout(width);
  const m = (k) => r.byMethod[k];
  const out = [INIT, CENTER, BOLD, TALL, wrap(restaurant), NORMAL, '\n', closed ? 'DAY CLOSE' : 'SALES SO FAR', NOBOLD, '\n', `${when(r.from)} to ${when(r.to)}`, '\n', LEFT, rule(), '\n'];
  out.push(pair('Payments', String(r.payments)), '\n', pair('Orders', String(r.orders)), '\n', rule(), '\n');
  out.push(pair('Food sales', money(r.gross)), '\n', pair('Discounts', `-${money(r.discounts)}`), '\n', pair('Service charge', money(r.service)), '\n', pair('Tax', money(r.tax)), '\n');
  out.push(BOLD, pair('Collected', money(r.collected)), NOBOLD, '\n', pair('Refunds', `-${money(r.refunded)}`), '\n', BOLD, pair('Takings', money(r.takings)), NOBOLD, '\n', pair('Tips', money(r.tips)), '\n', rule(), '\n');
  for (const k of ['cash', 'card', 'upi', 'other']) if (m(k).count || m(k).refunds) out.push(pair(`${k.toUpperCase()} (${m(k).count})`, money(m(k).amount)), '\n');
  out.push(rule(), '\n', pair('Voids', `${r.voids.count} / ${money(r.voids.amount)}`), '\n', pair('Unpaid tables', money(r.unpaid)), '\n');
  if (r.firstInvoice) out.push(pair('Invoices', `${r.firstInvoice} - ${r.lastInvoice}`), '\n');
  if (r.replacedInvoices.length) out.push(wrap(`Replaced bills: ${r.replacedInvoices.map((x) => x.invoice).join(', ')}`), '\n');
  out.push(rule(), '\n', pair('Opening cash', money(r.float)), '\n', BOLD, pair('Cash expected', money(r.expectedCash)), NOBOLD, '\n');
  if (closed && closed.countedCash !== null) out.push(pair('Cash counted', money(closed.countedCash)), '\n', BOLD, pair('Difference', money(closed.difference)), NOBOLD, '\n');
  out.push(CUT);
  return out.join('');
}

// Sends one job: connect, write, done. Printers answer nothing back, so a clean close is success.
export function sendRaw({ host, port = 9100 }, data, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port });
    const fail = (e) => { sock.destroy(); reject(e); };
    sock.setTimeout(timeoutMs, () => fail(new Error('the printer did not answer')));
    sock.on('error', (e) => fail(new Error(e.code === 'ECONNREFUSED' ? 'it refused the connection' : e.code === 'EHOSTUNREACH' || e.code === 'ETIMEDOUT' ? 'it is not on the network' : e.message)));
    sock.on('connect', () => sock.end(Buffer.from(data, 'latin1')));
    sock.on('close', (hadError) => { if (!hadError) resolve(); });
  });
}

// config(): { kitchen: { host, port, width } | null, bill: {…} | null, autoKitchen, autoReceipt }.
// onChange() is called whenever the printers' status or the list of failed prints changes.
export function createPrinters({ config, onChange = () => {}, send = sendRaw }) {
  const status = { kitchen: null, bill: null }; // { ok, error, at }
  let failed = []; // { id, kind, printer, title, at, error, ref }
  let seq = 0;
  const queues = { kitchen: Promise.resolve(), bill: Promise.resolve() };
  const target = (which) => { const c = config(); return c[which] && c[which].host ? c[which] : null; };

  function job(which, kind, title, data, ref) {
    const printer = target(which);
    if (!printer) return false;
    queues[which] = queues[which].then(async () => {
      let error = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try { await send(printer, data); error = null; break; } catch (e) { error = e.message; await new Promise((r) => setTimeout(r, 1500)); }
      }
      status[which] = { ok: !error, error, at: Date.now() };
      if (error) {
        failed = [{ id: `P${++seq}`, kind, printer: which, title, at: Date.now(), error, ref }, ...failed].slice(0, 20);
        console.error(`[printer] ${which} printer: ${title} not printed (${error}).`);
      } else failed = failed.filter((f) => !(f.kind === kind && f.ref === ref));
      onChange();
    });
    return true;
  }
  const width = (which) => (target(which) || {}).width || 48;
  return {
    kitchen(order, { reprint = false, force = false } = {}) {
      if (!order || (!force && !config().autoKitchen)) return false;
      return job('kitchen', 'kitchen', `Kitchen ticket for ${order.id}, ${tableName(order.table)}`, kitchenTicket(order, width('kitchen'), { reprint }), order.id);
    },
    voided(v) { return job('kitchen', 'void', `Void slip for ${v.order}`, voidTicket(v, width('kitchen')), `${v.order}:${v.item}`); },
    // Bills go to the bill printer, or the kitchen printer when that is the only one.
    bill(b) {
      const which = target('bill') ? 'bill' : 'kitchen';
      return job(which, 'bill', `${b.paid ? 'Receipt' : 'Bill'} ${b.invoice || b.number}, ${tableName(b.table)}`, billTicket(b, width(which)), b.invoice || String(b.number));
    },
    report(r, opts) { const which = target('bill') ? 'bill' : 'kitchen'; return job(which, 'report', 'Sales report', reportTicket(r, { ...opts, width: width(which) }), 'report'); },
    test(which) {
      const { rule } = layout(width(which));
      return job(which, 'test', `Test page on the ${which} printer`, [INIT, CENTER, BOLD, TALL, 'Crisp', NORMAL, NOBOLD, '\n', `${which} printer works`, '\n', when(Date.now()), '\n', rule(), CUT].join(''), `test:${which}`);
    },
    dismiss(id) { const before = failed.length; failed = failed.filter((f) => f.id !== id); if (failed.length !== before) onChange(); },
    state: () => ({ kitchen: target('kitchen') ? status.kitchen || { ok: null } : null, bill: target('bill') ? status.bill || { ok: null } : null, failed }),
  };
}
