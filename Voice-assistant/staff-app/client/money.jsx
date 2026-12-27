// Discounts, voids and refunds, the manager-approval PIN, and printing fallbacks: the kitchen ticket
// printed from the browser, and the banner for prints the receipt printer didn't take.
import { fmt } from '../../shared/engine.js';
import { useState, useEffect, tableName, modsText, Icon } from '../../client/ui.jsx';

// Who is signed in and what their role may do. `can('refund')` is false for a waiter: the server then
// asks for a manager's PIN, which ApprovalDialog collects.
export const MeContext = React.createContext({ staff: null, can: () => false });
export const ROLE_LABEL = { owner: 'Owner', manager: 'Manager', waiter: 'Waiter', kitchen: 'Kitchen' };

const field = 'w-full bg-sand rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-gold/50';
function Modal({ label, onClose, children, wide }) {
  useEffect(() => {
    const esc = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[70] bg-ink/40 flex items-center justify-center gutter overflow-y-auto" onClick={onClose}>
      <div className={'glass-strong rounded-2xl p-5 w-full flex flex-col gap-4 my-6 ' + (wide ? 'max-w-md' : 'max-w-sm')} onClick={(e) => e.stopPropagation()} role="dialog" aria-label={label}>{children}</div>
    </div>
  );
}

export function ApprovalDialog({ message, onDone }) {
  const [pin, setPin] = useState('');
  return (
    <Modal label="Manager approval" onClose={() => onDone(null)}>
      <div>
        <p className="label">Manager approval</p>
        <p className="text-sm mt-1">{message || 'A manager or the owner types their PIN to approve this.'}</p>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); if (pin) onDone(pin); }} className="flex flex-col gap-3">
        <input type="password" inputMode="numeric" autoFocus autoComplete="off" aria-label="Manager PIN" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 32))}
          className="w-full bg-sand rounded-xl px-4 py-3 text-lg tracking-[0.4em] focus:outline-none focus:ring-2 focus:ring-gold/50" />
        <div className="flex gap-2">
          <button className="btn-gold flex-1 justify-center disabled:opacity-40" disabled={!pin}>Approve</button>
          <button type="button" className="btn-outline" onClick={() => onDone(null)}>Cancel</button>
        </div>
      </form>
    </Modal>
  );
}

const REASONS = { discount: ['Regular guest', 'Birthday', 'Complaint', 'Staff meal', 'Late food'], void: ['Entered by mistake', 'Guest changed their mind', 'Out of stock', 'Quality issue'], refund: ['Overcharged', 'Quality issue', 'Wrong dish served', 'Paid twice'] };
function ReasonField({ kind, value, onChange }) {
  return (
    <div>
      <span className="text-[12px] text-muted block mb-1">Reason</span>
      <div className="flex flex-wrap gap-1.5 mb-2">{REASONS[kind].map((r) => <button type="button" key={r} onClick={() => onChange(r)} aria-pressed={value === r} className={'chip text-[12px] ' + (value === r ? 'chip-on' : '')}>{r}</button>)}</div>
      <input value={value} maxLength={120} onChange={(e) => onChange(e.target.value)} placeholder="Or type one" className={field} aria-label="Reason" />
    </div>
  );
}

export function DiscountDialog({ table, owes, current, dispatch, toast, onClose }) {
  const [kind, setKind] = useState(current ? current.kind : 'percent');
  const [value, setValue] = useState(current ? String(current.value) : '');
  const [reason, setReason] = useState(current ? current.reason : '');
  const save = async (remove) => {
    const out = await dispatch({ type: 'DISCOUNT', table, body: remove ? { kind: null } : { kind, value: Number(value), reason } });
    if (out) { toast(remove ? 'Discount removed.' : `Discount added. ${tableName(table)} now owes ${fmt(out.total)}.`); onClose(); }
  };
  return (
    <Modal label={`Discount for ${tableName(table)}`} onClose={onClose}>
      <div><p className="label">Discount · {tableName(table)}</p><p className="text-sm text-muted mt-1">Owes {fmt(owes)}. The discount comes off the food; service charge and tax go down with it.</p></div>
      <div className="inline-flex bg-sand rounded-full p-0.5 text-[13px] self-start">
        {[['percent', 'Percent'], ['amount', 'Amount']].map(([k, l]) => <button key={k} onClick={() => setKind(k)} aria-pressed={kind === k} className={'px-3 py-1 rounded-full ' + (kind === k ? 'bg-white shadow font-semibold' : 'text-muted')}>{l}</button>)}
      </div>
      <label className="block"><span className="text-[12px] text-muted block mb-1">{kind === 'percent' ? 'Percent off' : 'Amount off'}</span>
        <input autoFocus value={value} inputMode="decimal" onChange={(e) => setValue(e.target.value.replace(/[^0-9.]/g, ''))} className={field} /></label>
      <ReasonField kind="discount" value={reason} onChange={setReason} />
      <div className="flex gap-2">
        <button className="btn-gold flex-1 justify-center disabled:opacity-40" disabled={!Number(value) || !reason.trim()} onClick={() => save(false)}>Apply</button>
        {current && <button className="btn-outline" onClick={() => save(true)}>Remove</button>}
        <button className="btn-outline" onClick={onClose}>Cancel</button>
      </div>
    </Modal>
  );
}

export function VoidDialog({ order, dispatch, toast, onClose }) {
  const [line, setLine] = useState(order.lines.length === 1 ? 0 : null);
  const [qty, setQty] = useState(1);
  const [reason, setReason] = useState('');
  const l = line === null ? null : order.lines[line];
  const save = async () => {
    if (await dispatch({ type: 'VOID', id: order.id, body: { line, qty, reason } })) { toast(`${qty} × ${l.name} voided.`); onClose(); }
  };
  return (
    <Modal label={`Void from ${order.id}`} onClose={onClose}>
      <div><p className="label">Void · {tableName(order.table)} · {order.id}</p><p className="text-sm text-muted mt-1">Takes a dish off the bill. The kitchen printer gets a void slip.</p></div>
      <div className="flex flex-col gap-1.5">
        {order.lines.map((x, i) => (
          <button key={i} onClick={() => { setLine(i); setQty(1); }} aria-pressed={line === i} className={'chip justify-between text-left ' + (line === i ? 'chip-on' : '')}>
            <span className="min-w-0">{x.qty} × {x.name}{x.mods.length ? ` · ${modsText(x.mods)}` : ''}</span><span className="tabular-nums">{fmt(x.total)}</span>
          </button>
        ))}
      </div>
      {l && l.qty > 1 && (
        <div className="flex items-center gap-3 text-sm"><span className="text-muted">How many</span>
          <button className="btn-outline py-1 px-3" onClick={() => setQty(Math.max(1, qty - 1))} aria-label="Fewer">−</button>
          <span className="tabular-nums w-6 text-center">{qty}</span>
          <button className="btn-outline py-1 px-3" onClick={() => setQty(Math.min(l.qty, qty + 1))} aria-label="More">+</button></div>
      )}
      <ReasonField kind="void" value={reason} onChange={setReason} />
      <div className="flex gap-2">
        <button className="btn-gold flex-1 justify-center disabled:opacity-40" disabled={!l || !reason.trim()} onClick={save}>Void {l ? fmt((l.total / l.qty) * qty) : ''}</button>
        <button className="btn-outline" onClick={onClose}>Cancel</button>
      </div>
    </Modal>
  );
}

export function RefundDialog({ payment, dispatch, toast, onClose }) {
  const left = Math.round((payment.amount - (payment.refunded || 0)) * 100) / 100;
  const [amount, setAmount] = useState(String(left));
  const [method, setMethod] = useState(payment.method);
  const [reason, setReason] = useState('');
  const save = async () => {
    if (await dispatch({ type: 'REFUND', id: payment.id, body: { amount: Number(amount), method, reason } })) { toast(`Refunded ${fmt(Number(amount))}.`); onClose(); }
  };
  return (
    <Modal label={`Refund ${payment.invoice || payment.id}`} onClose={onClose}>
      <div><p className="label">Refund · {tableName(payment.table)} · {payment.invoice || payment.id}</p><p className="text-sm text-muted mt-1">Paid {fmt(payment.amount)} by {payment.method.toUpperCase()}. Up to {fmt(left)} can be refunded.</p></div>
      <label className="block"><span className="text-[12px] text-muted block mb-1">Amount</span><input autoFocus value={amount} inputMode="decimal" onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} className={field} /></label>
      <div><span className="text-[12px] text-muted block mb-1">Given back by</span>
        <div className="grid grid-cols-4 gap-1.5">{['cash', 'card', 'upi', 'other'].map((m) => <button key={m} onClick={() => setMethod(m)} aria-pressed={method === m} className={'chip justify-center ' + (method === m ? 'chip-on' : '')}>{m === 'upi' ? 'UPI' : m[0].toUpperCase() + m.slice(1)}</button>)}</div></div>
      <ReasonField kind="refund" value={reason} onChange={setReason} />
      <div className="flex gap-2">
        <button className="btn-gold flex-1 justify-center disabled:opacity-40" disabled={!(Number(amount) > 0) || Number(amount) > left + 0.001 || !reason.trim()} onClick={save}>Refund</button>
        <button className="btn-outline" onClick={onClose}>Cancel</button>
      </div>
    </Modal>
  );
}

// A kitchen ticket printed from this browser, for when there is no kitchen printer or it didn't print.
export function TicketDialog({ order, onClose }) {
  return (
    <div className="fixed inset-0 z-[70] bg-ink/40 flex items-center justify-center gutter overflow-y-auto" onClick={onClose}>
      <div className="flex flex-col items-center gap-3 py-6" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`Kitchen ticket ${order.id}`}>
        <article className="print-ticket bg-white text-[#111] w-[72mm] p-3 text-[14px] leading-snug shadow-2xl">
          <p className="text-center font-bold text-[22px]">{tableName(order.table)}</p>
          <p className="text-center text-[12px]">Kitchen · {order.id} · {new Date(order.createdAt).toLocaleTimeString(undefined, { timeStyle: 'short' })}</p>
          <ul className="border-t border-dashed border-current mt-2 pt-2 flex flex-col gap-1.5">
            {order.lines.map((l, i) => <li key={i}><p className="font-bold text-[16px]">{l.qty} × {l.name}</p>{l.mods.length > 0 && <p className="text-[12px] pl-4">{modsText(l.mods)}</p>}</li>)}
          </ul>
          {order.note && <p className="border-t border-dashed border-current mt-2 pt-2 font-bold">Note: {order.note}</p>}
        </article>
        <div className="flex gap-2 no-print">
          <button className="btn-gold" onClick={() => window.print()}><Icon name="printer" className="w-4 h-4" />Print</button>
          <button className="btn-outline" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

// Prints the receipt printer didn't take, each with a way to print it here instead.
export function FailedPrints({ printers, orders, dispatch, onPrintHere }) {
  const failed = (printers && printers.failed) || [];
  if (!failed.length) return null;
  return (
    <div className="max-w-[1400px] mx-auto mb-3 rounded-xl bg-[#FBEAE6] border border-[#E5B3A6] px-4 py-2.5 text-sm text-[#8A2E1C] flex flex-col gap-1.5" role="alert">
      {failed.slice(0, 4).map((f) => {
        const order = f.kind === 'kitchen' ? orders.find((o) => o.id === f.ref) : null;
        return (
          <div key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Icon name="printer" className="w-4 h-4 shrink-0" />
            <span className="flex-1 min-w-0">{f.title} didn't print: {f.error}.</span>
            {(order || f.kind === 'bill') && <button className="font-semibold underline" onClick={() => onPrintHere(f, order)}>Print here</button>}
            {order && <button className="font-semibold underline" onClick={() => dispatch({ type: 'PRINT_TICKET', id: order.id })}>Try again</button>}
            <button className="text-[#8A2E1C]/70 hover:text-[#8A2E1C]" onClick={() => dispatch({ type: 'DISMISS_PRINT', id: f.id })} aria-label="Dismiss">✕</button>
          </div>
        );
      })}
    </div>
  );
}
