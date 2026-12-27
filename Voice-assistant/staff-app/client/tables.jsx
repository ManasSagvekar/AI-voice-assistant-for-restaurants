// The Tables tab: each table's state, discounts, settling and printing bills. The settings cards
// here (tax and bill, extras, tablets, table count) are shown in the Settings tab.
import { fmt, describeSplit, currency } from '../../shared/engine.js';
import { useState, useEffect, useContext, tableName, mmss, ago, modsText, Icon, Switch } from '../../client/ui.jsx';
import { tableTimes } from './common.jsx';
import { DiscountDialog, MeContext } from './money.jsx';

export function TablesView({ state, now, dispatch, toast, printBill, onSettle }) {
  const [discounting, setDiscounting] = useState(null);
  const me = useContext(MeContext);
  return (
    <div className="flex flex-col gap-4">
      {discounting && <DiscountDialog table={discounting} owes={(state.unpaid || {})[discounting] || 0} current={(state.discounts || {})[discounting]} dispatch={dispatch} toast={toast} onClose={() => setDiscounting(null)} />}
      <PaymentsToday payments={state.payments || []} cancelled={state.cancelled || []} />
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
        {state.tables.map((t) => {
        const occupied = state.occupancy?.[t] === true;
        const orders = state.orders.filter((o) => o.table === t && !o.paid && o.status !== 'served');
        const { seatedFor, waitingFor, reqs } = tableTimes(state, t, now);
        const inCart = state.carts[t] || 0;
        const owes = (state.unpaid || {})[t] || 0;
        return (
          <article key={t} className={'glass rounded-2xl p-4 flex flex-col gap-1.5 ' + (reqs.length ? 'shadow-[0_0_0_3px_rgba(200,149,71,0.35)]' : '')}>
            <div className="flex items-center justify-between">
              <span className="font-serif text-xl">{tableName(t)}</span>
              <span className={'text-xs font-semibold rounded-full px-2.5 py-1 ' + (occupied ? 'bg-[#FBEAE6] text-[#8A2E1C]' : 'bg-[#E8F3EC] text-veg')}>
                {occupied ? 'Occupied' : 'Available'}
              </span>
            </div>
            {seatedFor !== null && <p className="text-[13px] text-ink flex items-center gap-1"><Icon name="clock" className="w-3.5 h-3.5 text-gold-dark" />Seated {Math.floor(seatedFor / 60000)} min</p>}
            <p className="text-[13px] text-muted">{inCart ? `${inCart} item${inCart === 1 ? '' : 's'} being chosen` : 'Nothing in the cart'}</p>
            <p className="text-[13px] text-muted">{orders.length ? `${orders.length} order${orders.length === 1 ? '' : 's'} in progress` : 'No open orders'}</p>
            {reqs.length > 0 && <p className="text-[13px] font-medium text-[#8A2E1C]">{reqs.map((r) => (r.type === 'bill' ? 'Bill requested' : 'Server called')).join(' · ')} · waiting {mmss(waitingFor)}</p>}
            <div className="flex items-center justify-between mt-2">
              <span className="text-[13px] text-muted">Table status</span>
              <Switch id={`occupancy-${t}`} on={occupied} label={`${tableName(t)} occupied`} onChange={async () => {
                const result = await dispatch({ type: 'SET_TABLE_OCCUPIED', table: t, occupied: !occupied });
                if (result) toast(`${tableName(t)} marked ${occupied ? 'available' : 'occupied'}.`);
              }} />
            </div>
            <div className="flex items-center justify-between gap-2 mt-1 text-[13px]">
              {state.claims && state.claims[t]
                ? <span className="text-muted">Tablet seen {ago(now - state.claims[t].lastSeen)}</span>
                : <span className="text-muted">No tablet yet</span>}
              {state.claims && state.claims[t] && (
                <button className="text-muted hover:text-[#B5462E]" onClick={async () => {
                  if (!window.confirm(`Release ${tableName(t)} from its tablet? The next device to open this table takes it over.`)) return;
                  if (await dispatch({ type: 'RELEASE_TABLE', table: t })) toast(`${tableName(t)} released.`);
                }}>Release</button>
              )}
            </div>
            <div className="flex items-center justify-between gap-2 text-[13px]">
              <a href={`/table/${t.slice(1)}`} target="_blank" rel="noopener" className="text-gold-dark hover:underline">Open this table's screen</a>
              <button className="text-gold-dark hover:underline flex items-center gap-1" onClick={() => printBill(t)}><Icon name="printer" className="w-3.5 h-3.5" />Bill</button>
            </div>
            {(state.discounts || {})[t] && <p className="text-[12px] text-veg">Discount {state.discounts[t].kind === 'percent' ? `${state.discounts[t].value}%` : fmt(state.discounts[t].value)} · {state.discounts[t].reason}</p>}
            {owes > 0 && (
              <div className="flex gap-1.5 mt-1">
                <button className="btn-outline justify-center py-1.5 text-[13px] flex-1" onClick={() => onSettle(t)}>Settle {fmt(owes)}</button>
                <button className="btn-outline py-1.5 px-2.5 text-[13px]" onClick={() => setDiscounting(t)} title={me.can('discount') ? 'Discount' : 'Discount (needs a manager’s PIN)'}>%</button>
              </div>
            )}
          </article>
        );
        })}
      </div>
    </div>
  );
}


// Tax, service charge and what the printed bill says. Each order keeps the rates it was sent with.
export function BillingCard({ meta, dispatch, toast }) {
  const saved = meta.billing;
  const [form, setForm] = useState(saved);
  useEffect(() => setForm(saved), [JSON.stringify(saved)]); // eslint-disable-line react-hooks/exhaustive-deps
  const up = (patch) => setForm((f) => ({ ...f, ...patch }));
  const field = 'w-full bg-sand rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-gold/50';
  const save = async (e) => {
    e.preventDefault();
    const body = { ...form, taxRate: Number(form.taxRate) || 0, serviceRate: Number(form.serviceRate) || 0 };
    if (await dispatch({ type: 'SET_BILLING', body })) toast('Saved. New orders use these rates; orders already sent keep theirs.');
  };
  return (
    <form onSubmit={save} className="glass rounded-2xl p-4 flex flex-col gap-3">
      <p className="label">Tax and bill</p>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <label className="block"><span className="text-[12px] text-muted block mb-1">Tax name</span><input value={form.taxLabel} maxLength={16} onChange={(e) => up({ taxLabel: e.target.value })} placeholder="VAT, GST…" className={field} /></label>
        <label className="block"><span className="text-[12px] text-muted block mb-1">Tax rate %</span><input value={form.taxRate} inputMode="decimal" onChange={(e) => up({ taxRate: e.target.value.replace(/[^0-9.]/g, '') })} className={field} /></label>
        <label className="block"><span className="text-[12px] text-muted block mb-1">Service charge %</span><input value={form.serviceRate} inputMode="decimal" onChange={(e) => up({ serviceRate: e.target.value.replace(/[^0-9.]/g, '') })} className={field} /></label>
      </div>
      <label className="flex items-center gap-2 text-sm cursor-pointer"><input type="checkbox" className="w-4 h-4 accent-[#2E7D4F]" checked={form.taxIncluded} onChange={() => up({ taxIncluded: !form.taxIncluded })} />Menu prices already include this tax</label>
      <div className="grid sm:grid-cols-2 gap-3">
        <label className="block"><span className="text-[12px] text-muted block mb-1">Address on the bill</span><input value={form.address} maxLength={200} onChange={(e) => up({ address: e.target.value })} className={field} /></label>
        <label className="block"><span className="text-[12px] text-muted block mb-1">Tax number (TRN, GSTIN…)</span><input value={form.taxId} maxLength={40} onChange={(e) => up({ taxId: e.target.value })} className={field} /></label>
      </div>
      <label className="block"><span className="text-[12px] text-muted block mb-1">Line at the bottom of the bill</span><input value={form.footer} maxLength={120} onChange={(e) => up({ footer: e.target.value })} placeholder="Thank you for dining with us" className={field} /></label>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 items-end">
        <label className="block"><span className="text-[12px] text-muted block mb-1">Invoice number prefix</span><input value={form.invoicePrefix || ''} maxLength={6} onChange={(e) => up({ invoicePrefix: e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '') })} placeholder="e.g. SR" className={field} /></label>
        <label className="block"><span className="text-[12px] text-muted block mb-1">SAC code (GST)</span><input value={form.sac || ''} maxLength={10} inputMode="numeric" onChange={(e) => up({ sac: e.target.value.replace(/\D/g, '') })} placeholder="996331" className={field} /></label>
        <label className="flex items-center gap-2 text-sm cursor-pointer pb-1.5"><input type="checkbox" className="w-4 h-4 accent-[#2E7D4F]" checked={!!form.taxSplit} onChange={() => up({ taxSplit: !form.taxSplit })} />Show as CGST + SGST</label>
      </div>
      <p className="text-[12px] text-muted">In India, most restaurants charge 5% GST (CGST 2.5% + SGST 2.5%), SAC code 996331. Invoices are numbered in order through each financial year, April to March, like {form.invoicePrefix || ''}2026-27/0001. Check your rate with your accountant.</p>
      <button className="btn-gold self-start py-2">Save</button>
    </form>
  );
}

// How a table paid: method and tip. It settles every unpaid order on the table (or, from a bill
// request, the orders the guest asked to pay for), closes its bill requests and frees the table.
export const PAY_METHODS = [['cash', 'Cash'], ['card', 'Card'], ['upi', 'UPI'], ['other', 'Other']];
export function SettleDialog({ table, requestId, amount, discount, printers, dispatch, toast, onClose }) {
  const [method, setMethod] = useState(null);
  const [tip, setTip] = useState('');
  const [busy, setBusy] = useState(false);
  const hasPrinter = !!(printers && (printers.kitchen || printers.bill));
  const [receipt, setReceipt] = useState(hasPrinter && !!(printers && printers.autoReceipt));
  const confirm = async () => {
    setBusy(true);
    const payment = { method, tip: Number(tip) || 0, ...(hasPrinter ? { printReceipt: receipt } : {}) };
    const ok = requestId
      ? await dispatch({ type: 'REQUEST_STATUS', id: requestId, status: 'done', payment })
      : await dispatch({ type: 'SETTLE', table, payment });
    setBusy(false);
    if (ok) { toast(`${tableName(table)} settled.`); onClose(); }
  };
  return (
    <div className="fixed inset-0 z-[60] bg-ink/40 flex items-center justify-center gutter" onClick={onClose}>
      <div className="glass-strong rounded-2xl p-5 w-full max-w-sm flex flex-col gap-4" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`Settle ${tableName(table)}`}>
        <div>
          <p className="label">Settle {tableName(table)}</p>
          <p className="font-serif text-3xl tabular-nums mt-1">{fmt(amount)}</p>
          {discount && <p className="text-[12px] text-veg mt-0.5">After a {discount.kind === 'percent' ? `${discount.value}%` : fmt(discount.value)} discount ({discount.reason})</p>}
        </div>
        <div>
          <p className="text-[12px] text-muted mb-1.5">Paid by</p>
          <div className="grid grid-cols-4 gap-1.5">
            {PAY_METHODS.map(([id, label]) => <button key={id} onClick={() => setMethod(id)} aria-pressed={method === id} className={'chip justify-center ' + (method === id ? 'chip-on' : '')}>{label}</button>)}
          </div>
        </div>
        <label className="block"><span className="text-[12px] text-muted block mb-1">Tip (optional)</span>
          <input value={tip} inputMode="decimal" onChange={(e) => setTip(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="0" className="w-full bg-sand rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-gold/50" />
        </label>
        {hasPrinter && <label className="flex items-center gap-2 text-sm cursor-pointer"><input type="checkbox" className="w-4 h-4 accent-[#2E7D4F]" checked={receipt} onChange={() => setReceipt(!receipt)} />Print a receipt</label>}
        <div className="flex gap-2">
          <button className="btn-gold flex-1 justify-center disabled:opacity-40" disabled={!method || busy} onClick={confirm}>Mark paid</button>
          <button className="btn-outline" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

// Takings since this time yesterday, by payment method, and orders guests took back.
export function PaymentsToday({ payments, cancelled }) {
  if (!payments.length && !cancelled.length) return null;
  const by = (m) => payments.filter((p) => p.method === m).reduce((s, p) => s + p.amount, 0);
  const total = payments.reduce((s, p) => s + p.amount, 0);
  const tips = payments.reduce((s, p) => s + p.tip, 0);
  return (
    <section className="glass rounded-2xl px-4 py-3 flex flex-wrap items-baseline gap-x-6 gap-y-1 text-sm">
      <p className="label w-full sm:w-auto">Last 24 hours</p>
      <span><span className="font-serif text-xl tabular-nums">{fmt(total)}</span> <span className="text-muted">from {payments.length} table{payments.length === 1 ? '' : 's'}</span></span>
      {PAY_METHODS.map(([id, label]) => by(id) > 0 && <span key={id} className="tabular-nums"><span className="text-muted">{label}</span> {fmt(by(id))}</span>)}
      {tips > 0 && <span className="tabular-nums"><span className="text-muted">Tips</span> {fmt(tips)}</span>}
      {cancelled.length > 0 && <span className="text-muted">{cancelled.length} order{cancelled.length === 1 ? '' : 's'} taken back by guests ({cancelled.map((o) => o.id).join(', ')})</span>}
    </section>
  );
}

// The owner's prices for paid extras (in the restaurant's own currency) and which requests guests may make.
export function ModifiersCard({ meta, dispatch, toast }) {
  const list = meta.modifierList || [];
  const [form, setForm] = useState(() => Object.fromEntries(list.map((m) => [m.key, { on: m.on, price: String(m.price) }])));
  useEffect(() => setForm(Object.fromEntries(list.map((m) => [m.key, { on: m.on, price: String(m.price) }]))), [JSON.stringify(list)]); // eslint-disable-line react-hooks/exhaustive-deps
  const up = (key, patch) => setForm((f) => ({ ...f, [key]: { ...f[key], ...patch } }));
  const save = async (e) => {
    e.preventDefault();
    const modifiers = Object.fromEntries(list.map((m) => [m.key, { on: !!form[m.key]?.on, price: m.priced ? Number(form[m.key]?.price) || 0 : 0 }]));
    if (await dispatch({ type: 'SET_MODIFIERS', modifiers })) toast('Saved. Guests see these options and prices now.');
  };
  const row = (m) => (
    <label key={m.key} className="flex items-center gap-2 text-sm py-1">
      <input type="checkbox" className="w-4 h-4 accent-[#2E7D4F]" checked={!!form[m.key]?.on} onChange={() => up(m.key, { on: !form[m.key]?.on })} />
      <span className="flex-1 min-w-0">{m.label}</span>
      {m.priced && <input aria-label={`${m.label} price`} value={form[m.key]?.price ?? ''} inputMode="decimal" onChange={(e) => up(m.key, { price: e.target.value.replace(/[^0-9.]/g, '') })} className="w-20 bg-sand rounded-lg px-2 py-1 text-sm text-right tabular-nums focus:outline-none focus:ring-2 focus:ring-gold/50" />}
    </label>
  );
  return (
    <form onSubmit={save} className="glass rounded-2xl p-4 flex flex-col gap-3">
      <div>
        <p className="label">Extras and requests</p>
        <p className="text-[12px] text-muted mt-1">Ticked options are offered on dishes they suit. Prices are in {currency()}; paid extras stay off until you set a price for your menu.</p>
      </div>
      <div className="grid sm:grid-cols-2 gap-x-8">
        <div><p className="text-[12px] text-muted mb-1">Paid extras</p>{list.filter((m) => m.priced).map(row)}</div>
        <div><p className="text-[12px] text-muted mb-1">Free requests</p>{list.filter((m) => !m.priced).map(row)}</div>
      </div>
      <button className="btn-gold self-start py-2">Save</button>
    </form>
  );
}

// The printable bill, sized like a kitchen ticket for an 80 mm receipt printer.
export function BillDialog({ bill, onClose, onPrinter }) {
  const row = (label, value, strong) => <div className={'flex justify-between gap-3 ' + (strong ? 'font-bold text-[16px] border-t border-dashed border-current pt-1.5 mt-1.5' : '')}><span className="min-w-0">{label}</span><span className="tabular-nums shrink-0 whitespace-nowrap">{value}</span></div>;
  const b = bill.billing;
  const rate = (n) => (b ? ` ${n}%` : '');
  const taxLabel = bill.taxLabel || 'Tax';
  return (
    <div className="fixed inset-0 z-[60] bg-ink/40 flex items-center justify-center gutter overflow-y-auto" onClick={onClose}>
      <div className="flex flex-col items-center gap-3 py-6" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`Bill ${bill.number}`}>
        <article className="print-ticket bg-white text-[#111] w-[72mm] p-3 text-[13px] leading-snug shadow-2xl">
          <p className="text-center font-bold text-[17px]">{bill.restaurant}</p>
          {bill.address && <p className="text-center text-[12px]">{bill.address}</p>}
          {bill.taxId && <p className="text-center text-[12px]">{taxLabel === 'GST' ? 'GSTIN' : 'Tax no.'} {bill.taxId}</p>}
          <p className="text-center font-bold text-[12px] mt-1">{bill.taxId ? 'TAX INVOICE' : 'BILL'}{bill.reprint ? ' (COPY)' : ''}</p>
          <div className="border-t border-dashed border-current mt-2 pt-2 flex justify-between gap-2 text-[12px]">
            <span>Invoice {bill.invoice || bill.number} · {tableName(bill.table)}</span>
            <span className="tabular-nums">{new Date(bill.at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}</span>
          </div>
          {bill.sac && <p className="text-[11px]">SAC {bill.sac}</p>}
          <ul className="border-t border-dashed border-current mt-2 pt-2 flex flex-col gap-1">
            {bill.lines.map((l, i) => (
              <li key={i}>
                <div className="flex justify-between gap-3"><span className="min-w-0">{l.qty} × {l.name}</span><span className="tabular-nums shrink-0 whitespace-nowrap">{fmt(l.total)}</span></div>
                {l.mods.length > 0 && <p className="text-[11px] pl-4">{modsText(l.mods)}</p>}
              </li>
            ))}
          </ul>
          <div className="border-t border-dashed border-current mt-2 pt-2">
            {row('Subtotal', fmt(bill.subtotal))}
            {bill.discount > 0 && row(`Discount${bill.discountNote ? ` (${bill.discountNote})` : ''}`, `−${fmt(bill.discount)}`)}
            {bill.service > 0 && row(`Service charge${rate(b && b.serviceRate)}`, fmt(bill.service))}
            {bill.tax > 0 && (bill.taxSplit
              ? <>{row(`${b && b.taxIncluded ? 'Incl. ' : ''}CGST${b ? ` ${b.taxRate / 2}%` : ''}`, fmt(Math.round(bill.tax * 50) / 100))}{row(`${b && b.taxIncluded ? 'Incl. ' : ''}SGST${b ? ` ${b.taxRate / 2}%` : ''}`, fmt(Math.round((bill.tax - Math.round(bill.tax * 50) / 100) * 100) / 100))}</>
              : row(b && b.taxIncluded ? `Includes ${taxLabel}${rate(b.taxRate)}` : `${taxLabel}${rate(b && b.taxRate)}`, fmt(bill.tax)))}
            {row('Total', fmt(bill.total), true)}
            {bill.paid && row(`Paid by ${bill.paid.method.toUpperCase()}`, fmt(bill.total + (bill.paid.tip || 0)))}
            {bill.split > 1 && row(`Split ${bill.split} ways`, describeSplit(bill.total, bill.split, { each: true }))}
          </div>
          {bill.footer && <p className="text-center text-[12px] mt-3">{bill.footer}</p>}
        </article>
        <div className="flex gap-2 no-print">
          <button className="btn-gold" onClick={() => window.print()}><Icon name="printer" className="w-4 h-4" />Print here</button>
          {onPrinter && <button className="btn-outline" onClick={() => onPrinter(bill)}>Receipt printer</button>}
          <button className="btn-outline" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

export function TabletSettings({ settings, dispatch, toast }) {
  const set = async (patch, msg) => { if (await dispatch({ type: 'TABLET_SETTINGS', patch })) toast(msg); };
  const seg = (value, options, onPick) => (
    <div className="inline-flex bg-sand rounded-full p-0.5 text-[13px]">
      {options.map(([v, label]) => <button key={v} onClick={() => v !== value && onPick(v)} aria-pressed={v === value} className={'px-3 py-1 rounded-full ' + (v === value ? 'bg-white shadow text-ink font-semibold' : 'text-muted')}>{label}</button>)}
    </div>
  );
  return (
    <section className="glass rounded-2xl p-4 flex flex-col gap-3">
      <p className="label">Tablet settings</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm">Microphone</span>
        {seg(settings.vad, [['normal', 'Normal room'], ['noisy', 'Noisy room']], (v) => set({ vad: v }, v === 'noisy' ? 'Tablets now ignore more background noise and suggest hold-to-talk.' : 'Tablets use normal speech detection.'))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm">Voice privacy</span>
        {seg(settings.voicePrivacy, [['standard', 'Standard'], ['offline', 'This computer only']], (v) => set({ voicePrivacy: v }, v === 'offline' ? 'No speech or reply text leaves this computer now.' : 'Tablets may use Google voices again.'))}
      </div>
      <p className="text-[12px] text-muted">"This computer only" turns off Google's online voices and the browser's speech recognition. Tablets then use the voice service on this computer, or touch and typing if it isn't running.</p>
    </section>
  );
}

export function TableCountControl({ count, dispatch, toast }) {
  const [value, setValue] = useState(String(count));
  const [saving, setSaving] = useState(false);
  useEffect(() => setValue(String(count)), [count]);

  const save = async (e) => {
    e.preventDefault();
    const next = Number(value);
    if (!Number.isInteger(next) || next < 1 || next > 99) {
      toast('Enter a whole number from 1 to 99.', 'danger');
      return;
    }
    if (next === count) return;
    setSaving(true);
    const result = await dispatch({ type: 'SET_TABLE_COUNT', count: next });
    setSaving(false);
    if (result) toast(`Table count updated to ${next}.`);
  };

  return (
    <form onSubmit={save} className="glass rounded-2xl p-4 flex flex-wrap items-end gap-3">
      <div>
        <label htmlFor="table-count" className="label block mb-1.5">Number of tables</label>
        <input id="table-count" type="number" min="1" max="99" step="1" value={value}
          onChange={(e) => setValue(e.target.value)} className="w-24 bg-white border border-line rounded-xl px-3 py-2 tabular-nums focus:outline-none focus:ring-2 focus:ring-gold/50" />
      </div>
      <button type="submit" disabled={saving || Number(value) === count} className="btn-gold py-2 disabled:bg-gold">
        {saving ? 'Saving…' : 'Save table count'}
      </button>
      <p className="basis-full text-xs text-muted">From 1 to 99. A table can only be removed once it is settled, its cart is empty and its tablet is released.</p>
    </form>
  );
}
