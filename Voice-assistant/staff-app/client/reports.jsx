// The Reports tab: sales since the day was last closed, every payment (with refunds and reprints),
// closing the day with a cash count, and the past closes.
import { fmt } from '../../shared/engine.js';
import { useState, useEffect, useCallback, useContext, RestaurantContext, api, tableName, Icon } from '../../client/ui.jsx';
import { MeContext, RefundDialog } from './money.jsx';

const field = 'w-full bg-sand rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-gold/50';
const when = (t) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const METHODS = [['cash', 'Cash'], ['card', 'Card'], ['upi', 'UPI'], ['other', 'Other']];

// The report laid out like a receipt, for printing from the browser.
function ReportSheet({ r, close, restaurant }) {
  const row = (l, v, strong) => <div className={'flex justify-between gap-3 ' + (strong ? 'font-bold' : '')}><span>{l}</span><span className="tabular-nums">{v}</span></div>;
  return (
    <article className="print-ticket bg-white text-[#111] w-[72mm] p-3 text-[13px] leading-snug">
      <p className="text-center font-bold text-[16px]">{restaurant}</p>
      <p className="text-center font-bold">{close ? 'Day close' : 'Sales so far'}</p>
      <p className="text-center text-[11px]">{when(r.from)} to {when(r.to)}</p>
      <div className="border-t border-dashed border-current mt-2 pt-2">
        {row('Payments', r.payments)}{row('Food sales', fmt(r.gross))}{row('Discounts', `−${fmt(r.discounts)}`)}{row('Service charge', fmt(r.service))}{row('Tax', fmt(r.tax))}
        {row('Collected', fmt(r.collected), true)}{row('Refunds', `−${fmt(r.refunded)}`)}{row('Takings', fmt(r.takings), true)}{row('Tips', fmt(r.tips))}
      </div>
      <div className="border-t border-dashed border-current mt-2 pt-2">{METHODS.map(([k, l]) => r.byMethod[k].count > 0 && <div key={k}>{row(`${l} (${r.byMethod[k].count})`, fmt(r.byMethod[k].amount))}</div>)}</div>
      <div className="border-t border-dashed border-current mt-2 pt-2">
        {row('Voids', `${r.voids.count} · ${fmt(r.voids.amount)}`)}{row('Unpaid tables', fmt(r.unpaid))}
        {r.firstInvoice && row('Invoices', `${r.firstInvoice} – ${r.lastInvoice}`)}
        {row('Opening cash', fmt(r.float))}{row('Cash expected', fmt(r.expectedCash), true)}
        {close && close.countedCash !== null && <>{row('Cash counted', fmt(close.countedCash))}{row('Difference', fmt(close.difference), true)}</>}
      </div>
    </article>
  );
}

export function ReportView({ state, dispatch, toast, onReprint }) {
  const { restaurant } = useContext(RestaurantContext);
  const me = useContext(MeContext);
  const [data, setData] = useState(null);
  const [float, setFloat] = useState('');
  const [counted, setCounted] = useState('');
  const [printing, setPrinting] = useState(null); // { r, close }
  const [refunding, setRefunding] = useState(null);
  const load = useCallback(() => api(`/api/admin/report?float=${Number(float) || 0}`).then(setData, (e) => toast(e.message, 'danger')), [float, toast]);
  // The report follows the live payments.
  useEffect(() => { load(); }, [load, state.payments]);
  if (!data) return <p className="text-sm text-muted">Loading the report…</p>;
  const r = data.report;
  const closeDay = async () => {
    const countedCash = counted === '' ? null : Number(counted);
    const msg = countedCash === null ? 'Close the day without counting the cash?' : `Close the day with ${fmt(countedCash)} counted in the drawer?`;
    if (!window.confirm(`${msg} The next report starts from now.`)) return;
    const out = await dispatch({ type: 'CLOSE_DAY', body: { countedCash, float: Number(float) || 0 } });
    if (out) {
      const d = out.close.difference;
      toast(d === null ? 'Day closed.' : d === 0 ? 'Day closed. The cash matches.' : `Day closed. The cash is ${d > 0 ? 'over' : 'short'} by ${fmt(Math.abs(d))}.`, d ? 'warn' : undefined);
      setCounted('');
      load();
    }
  };
  const tiles = [
    ['Takings', fmt(r.takings), `${r.payments} payment${r.payments === 1 ? '' : 's'} · ${fmt(r.refunded)} refunded`],
    ['Food sales', fmt(r.gross), `${fmt(r.discounts)} in discounts`],
    ['Tax', fmt(r.tax), `Service charge ${fmt(r.service)}`],
    ['Tips', fmt(r.tips), `Unpaid tables ${fmt(r.unpaid)}`],
  ];
  return (
    <div className="flex flex-col gap-4">
      {printing && (
        <div className="fixed inset-0 z-[60] bg-ink/40 flex items-center justify-center gutter overflow-y-auto" onClick={() => setPrinting(null)}>
          <div className="flex flex-col items-center gap-3 py-6" onClick={(e) => e.stopPropagation()}>
            <ReportSheet {...printing} restaurant={restaurant} />
            <div className="flex gap-2 no-print"><button className="btn-gold" onClick={() => window.print()}><Icon name="printer" className="w-4 h-4" />Print</button><button className="btn-outline" onClick={() => setPrinting(null)}>Close</button></div>
          </div>
        </div>
      )}
      {refunding && <RefundDialog payment={refunding} dispatch={dispatch} toast={toast} onClose={() => setRefunding(null)} />}
      <section className="flex flex-wrap items-end justify-between gap-2">
        <p className="text-sm text-muted">Since {when(r.from)}{data.closes.length ? ', when the day was last closed' : ''}.</p>
        <div className="flex gap-2">
          <button className="btn-outline py-1.5 text-[13px]" onClick={() => setPrinting({ r, close: null })}><Icon name="printer" className="w-4 h-4" />Print here</button>
          {(state.printerSettings.kitchen || state.printerSettings.bill) && <button className="btn-outline py-1.5 text-[13px]" onClick={async () => { if (await dispatch({ type: 'PRINT_REPORT', body: { float: Number(float) || 0 } })) toast('Sent to the printer.'); }}>Receipt printer</button>}
        </div>
      </section>
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {tiles.map(([l, v, s]) => <div key={l} className="glass rounded-2xl px-4 py-3"><p className="label">{l}</p><p className="font-serif text-3xl tabular-nums mt-1">{v}</p><p className="text-[12px] text-muted">{s}</p></div>)}
      </section>
      <div className="grid lg:grid-cols-2 gap-4 items-start">
        <section className="glass rounded-2xl p-4 flex flex-col gap-2 text-sm">
          <p className="label">By payment method</p>
          {METHODS.map(([k, l]) => (
            <div key={k} className="flex justify-between gap-3 tabular-nums"><span>{l} <span className="text-muted">({r.byMethod[k].count})</span></span>
              <span>{fmt(r.byMethod[k].amount)}{r.byMethod[k].tips ? <span className="text-muted"> + {fmt(r.byMethod[k].tips)} tips</span> : null}{r.byMethod[k].refunds ? <span className="text-[#B5462E]"> − {fmt(r.byMethod[k].refunds)}</span> : null}</span></div>
          ))}
          {r.people.length > 0 && <><p className="label mt-3">Taken by</p>{r.people.map((p) => <div key={p.name} className="flex justify-between tabular-nums"><span>{p.name} <span className="text-muted">({p.payments})</span></span><span>{fmt(p.amount)}</span></div>)}</>}
          {r.topDishes.length > 0 && <><p className="label mt-3">Best sellers</p>{r.topDishes.slice(0, 5).map((d) => <div key={d.name} className="flex justify-between tabular-nums"><span className="min-w-0 truncate">{d.qty} × {d.name}</span><span>{fmt(d.total)}</span></div>)}</>}
        </section>
        <section className="glass rounded-2xl p-4 flex flex-col gap-3">
          <p className="label">Close the day</p>
          <div className="grid grid-cols-2 gap-3">
            <label className="block"><span className="text-[12px] text-muted block mb-1">Opening cash in the drawer</span><input value={float} inputMode="decimal" onChange={(e) => setFloat(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="0" className={field} /></label>
            <label className="block"><span className="text-[12px] text-muted block mb-1">Cash counted now</span><input value={counted} inputMode="decimal" onChange={(e) => setCounted(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="Count the drawer" className={field} /></label>
          </div>
          <p className="text-sm">Cash expected: <strong className="tabular-nums">{fmt(r.expectedCash)}</strong>
            {counted !== '' && <span className={Number(counted) === r.expectedCash ? ' text-veg' : ' text-[#B5462E]'}> · {Number(counted) === r.expectedCash ? 'matches' : `${Number(counted) > r.expectedCash ? 'over' : 'short'} by ${fmt(Math.abs(Number(counted) - r.expectedCash))}`}</span>}</p>
          <p className="text-[12px] text-muted">Opening cash, plus cash payments and cash tips, minus cash refunds. {r.voids.count ? `${r.voids.count} void${r.voids.count === 1 ? '' : 's'} (${fmt(r.voids.amount)}) today.` : ''}{r.replacedInvoices.length ? ` ${r.replacedInvoices.length} bill${r.replacedInvoices.length === 1 ? ' was' : 's were'} replaced by a newer one.` : ''}</p>
          <button className="btn-gold self-start py-2" onClick={closeDay}>Close the day</button>
        </section>
      </div>
      <section className="glass rounded-2xl overflow-x-auto">
        <p className="label px-4 pt-4">Payments (last 24 hours)</p>
        {!state.payments.length ? <p className="px-4 py-4 text-sm text-muted">No payments yet.</p> : (
          <table className="w-full text-sm min-w-[640px] mt-2">
            <thead><tr className="text-left text-muted text-[11.5px] uppercase tracking-wider"><th className="font-medium px-4 py-2">Time</th><th className="font-medium px-2">Invoice</th><th className="font-medium px-2">Table</th><th className="font-medium px-2">By</th><th className="font-medium px-2 text-right">Amount</th><th className="font-medium px-4 text-right">Actions</th></tr></thead>
            <tbody className="divide-y divide-line">
              {state.payments.map((p) => (
                <tr key={p.id}>
                  <td className="px-4 py-2 text-muted whitespace-nowrap">{new Date(p.at).toLocaleTimeString(undefined, { timeStyle: 'short' })}</td>
                  <td className="px-2 py-2 whitespace-nowrap">{p.invoice || '—'}</td>
                  <td className="px-2 py-2">{tableName(p.table)}</td>
                  <td className="px-2 py-2">{p.method.toUpperCase()}{p.by ? <span className="text-muted"> · {p.by}</span> : null}</td>
                  <td className="px-2 py-2 text-right tabular-nums whitespace-nowrap">{fmt(p.amount)}{p.discount > 0 && <span className="text-muted"> (−{fmt(p.discount)})</span>}{p.refunded > 0 && <span className="text-[#B5462E]"> · {fmt(p.refunded)} refunded</span>}</td>
                  <td className="px-4 py-2 text-right whitespace-nowrap">
                    {p.invoice && <button className="text-gold-dark hover:underline" onClick={() => onReprint(p.invoice)}>Receipt</button>}
                    {p.refunded < p.amount && <button className="ml-4 text-muted hover:text-[#B5462E]" onClick={() => setRefunding(p)}>Refund{me.can('refund') ? '' : '…'}</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {data.closes.length > 0 && (
        <section className="glass rounded-2xl overflow-x-auto">
          <p className="label px-4 pt-4">Past closes</p>
          <table className="w-full text-sm min-w-[560px] mt-2">
            <tbody className="divide-y divide-line">
              {data.closes.map((c) => (
                <tr key={c.id}>
                  <td className="px-4 py-2 whitespace-nowrap">{when(c.at)}</td>
                  <td className="px-2 py-2">{c.by}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{fmt(c.report.takings)}</td>
                  <td className={'px-2 py-2 text-right tabular-nums ' + (c.difference ? 'text-[#B5462E]' : 'text-muted')}>{c.difference === null ? 'Not counted' : c.difference === 0 ? 'Cash matched' : `Cash ${c.difference > 0 ? 'over' : 'short'} ${fmt(Math.abs(c.difference))}`}</td>
                  <td className="px-4 py-2 text-right"><button className="text-gold-dark hover:underline" onClick={() => setPrinting({ r: c.report, close: c })}>View</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
