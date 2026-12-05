// The cart, sending an order, the undo window and requesting the bill.
import { UNDO_MS, fmt, billing, withSize, cheapestSize, MODIFIERS, modPrice, describeSplit, priceLine, totals } from '../../shared/engine.js';
import { ui, dishName } from '../../shared/i18n.js';
import { useState, useEffect, useRef, tableName, mmss, modsText, Icon, DishImage, StatusPill } from '../../client/ui.jsx';
import { usePrefs, useT } from './prefs.jsx';

// Read-back before anything reaches the kitchen, with the owner's suggested pairing offered once.
// Subtotal, service charge and tax, as this restaurant has set them up.
export function AmountRows({ tot, t }) {
  const b = billing();
  const label = `${b.taxLabel === 'Tax' ? t.tax : b.taxLabel} ${b.taxRate}%`;
  return (
    <>
      <div className="flex justify-between text-muted"><span>{t.subtotal}</span><span>{fmt(tot.subtotal)}</span></div>
      {b.serviceRate > 0 && <div className="flex justify-between text-muted mt-1"><span>{t.service} {b.serviceRate}%</span><span>{fmt(tot.service)}</span></div>}
      {b.taxRate > 0 && <div className="flex justify-between text-muted mt-1"><span>{b.taxIncluded ? t.included(label) : label}</span><span>{fmt(tot.tax)}</span></div>}
    </>
  );
}

export function ConfirmOrder({ menu, cart, note, upsell, onSend, onClose, onAddUpsell, onSkipUpsell }) {
  const { prefs } = usePrefs();
  const t = ui(prefs.lang);
  const [sending, setSending] = useState(false);
  const lines = cart.filter((l) => (menu.find((m) => m.id === l.itemId) || {}).available);
  const tot = totals(menu, lines);
  return (
    <div className="fixed inset-0 z-[58] bg-ink/45 flex items-end sm:items-center justify-center sm:gutter" onClick={onClose}>
      <div className="glass-strong w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl shadow-2xl p-6 max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()} role="dialog" aria-labelledby="confirm-title"
        style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 24px)' }}>
        <h2 id="confirm-title" className="font-serif text-3xl">{t.checkOrder}</h2>
        <p className="text-sm text-muted mt-1">{t.checkHint}</p>
        <ul className="mt-4 flex flex-col divide-y divide-line text-[15px]">
          {lines.map((l) => {
            const item = menu.find((m) => m.id === l.itemId);
            return (
              <li key={l.id} className="py-2.5 flex justify-between gap-3">
                <span className="min-w-0"><span className="font-semibold tabular-nums">{l.qty} ×</span> {withSize(dishName(item, prefs.lang), item, l.size)}{l.mods.length > 0 && <span className="block text-[13px] text-muted">{modsText(l.mods)}</span>}</span>
                <span className="tabular-nums shrink-0">{fmt(priceLine(menu, l).total)}</span>
              </li>
            );
          })}
        </ul>
        {note && <p className="mt-3 text-[13px] bg-[#FFF4E5] text-[#7A4B06] rounded-lg px-3 py-2"><strong>{t.specialInstructions}:</strong> {note}</p>}
        {upsell && (
          <div className="mt-4 rounded-2xl border border-gold/60 bg-gold-wash p-3 flex items-center gap-3">
            <div className="w-14 h-14 rounded-xl overflow-hidden shrink-0 bg-sand"><DishImage item={upsell.item} /></div>
            <div className="min-w-0 flex-1">
              <p className="label">{t.goesWell}</p>
              <p className="font-medium">{withSize(dishName(upsell.item, prefs.lang), upsell.item, (cheapestSize(upsell.item) || {}).id)}</p>
            </div>
            <div className="flex flex-col gap-1 items-end">
              <button className="btn-gold py-1.5 px-3 text-sm" onClick={() => onAddUpsell(upsell.item)}>{t.addFor(fmt(upsell.item.price))}</button>
              <button className="text-[12px] text-muted hover:text-ink" onClick={onSkipUpsell} aria-label="No thanks"><Icon name="x" className="w-3.5 h-3.5 inline" /></button>
            </div>
          </div>
        )}
        <div className="mt-4 text-sm tabular-nums">
          <AmountRows tot={tot} t={t} />
          <div className="flex justify-between font-serif text-2xl mt-1"><span>{t.total}</span><span>{fmt(tot.total)}</span></div>
        </div>
        <div className="mt-5 grid grid-cols-2 gap-3">
          <button className="btn-outline justify-center" onClick={onClose}>{t.keepEditing}</button>
          <button className="btn-gold justify-center disabled:bg-[#CFC6B8]" disabled={!lines.length || sending} onClick={async () => { setSending(true); await onSend(); setSending(false); }}>{t.sendToKitchen}</button>
        </div>
      </div>
    </div>
  );
}

// A clear "it worked" moment after sending, with a one-minute undo.
export function OrderSent({ sent, now, onUndo, onClose }) {
  const t = useT();
  const left = Math.max(0, sent.undoUntil - now);
  useEffect(() => { const id = setTimeout(onClose, 8000); return () => clearTimeout(id); }, [sent.id]);
  return (
    <div className="fixed inset-0 z-[58] bg-ink/45 flex items-center justify-center gutter" onClick={onClose}>
      <div className="glass-strong rounded-3xl shadow-2xl max-w-sm w-full p-7 text-center" role="alertdialog" aria-labelledby="sent-title" onClick={(e) => e.stopPropagation()}>
        <div className="mx-auto w-20 h-20 rounded-full bg-veg text-white flex items-center justify-center sent-pop"><Icon name="check" className="w-10 h-10" /></div>
        <h2 id="sent-title" className="font-serif text-2xl mt-4">{t.orderSent(sent.id)}</h2>
        <div className="mt-5 grid grid-cols-2 gap-3">
          <button className="btn-outline justify-center disabled:opacity-40" disabled={!left} onClick={onUndo}><Icon name="undo" className="w-4 h-4" />{left ? t.undoFor(mmss(left)) : t.undo}</button>
          <button className="btn-gold justify-center" onClick={onClose}>{t.done}</button>
        </div>
      </div>
    </div>
  );
}

// ---------------- Cart drawer ----------------
export function CartDrawer({ open, onClose, table, menu, cart, note, saveNote, call, now, liveFeed, orders, onSend, requestBill, requests, undoOrder, callServer }) {
  const { prefs } = usePrefs();
  const t = ui(prefs.lang);
  const [split, setSplit] = useState(1);
  // The note is edited locally and saved after a pause, so live updates never fight the typing.
  const [draft, setDraft] = useState(note);
  const editing = useRef(false);
  const saveTimer = useRef(null);
  useEffect(() => { if (!editing.current) setDraft(note); }, [note]);
  const onNote = (v) => { setDraft(v); clearTimeout(saveTimer.current); saveTimer.current = setTimeout(() => saveNote(v), 500); };
  const tot = totals(menu, cart);
  const billTotal = orders.reduce((s, o) => s + o.total, 0);
  const billReq = requests.find((r) => r.type === 'bill');
  return (
    <>
      <div className={'fixed inset-0 z-[52] bg-ink/30 transition-opacity ' + (open ? 'opacity-100' : 'opacity-0 pointer-events-none')} onClick={onClose} />
      <aside className={'drawer fixed z-[53] top-0 right-0 h-full w-full sm:w-[420px] glass-strong shadow-2xl flex flex-col ' + (open ? 'drawer-open' : '')}
        style={{ paddingTop: 'env(safe-area-inset-top, 0px)', paddingBottom: 'env(safe-area-inset-bottom, 0px)', paddingRight: 'env(safe-area-inset-right, 0px)' }} aria-hidden={!open} aria-label={t.yourOrder}>
        <div className="flex items-center justify-between gap-2 px-5 py-4 border-b border-line bg-white/50">
          <div>
            <p className="label">{tableName(table)}</p>
            <h2 className="font-serif text-2xl">{t.yourOrder}</h2>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={callServer} className="flex items-center gap-1.5 rounded-full border border-gold px-3 py-2 text-[13px] font-medium hover:bg-gold-wash"><Icon name="bell" className="w-4 h-4 text-gold-dark" />{t.callServer}</button>
            <button onClick={onClose} className="w-10 h-10 rounded-full border border-line flex items-center justify-center" aria-label="Close order"><Icon name="x" className="w-4 h-4" /></button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4 flex flex-col gap-5">
          {liveFeed.length > 0 && (
            <section>
              <p className="label mb-2 flex items-center gap-2"><span className="w-1.5 h-1.5 rounded-full bg-[#B5462E] animate-pulse" /> Live updates</p>
              <ul className="flex flex-col gap-1">
                {liveFeed.slice(0, 4).map((f, i) => <li key={f.id} className={'text-[12.5px] ' + (i === 0 ? 'text-ink feed-in' : 'text-muted')}>{f.text}</li>)}
              </ul>
            </section>
          )}
          <section>
            {cart.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-line p-6 text-center text-sm text-muted">{t.nothingYet}</div>
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {cart.map((l) => {
                  const item = menu.find((m) => m.id === l.itemId);
                  const p = priceLine(menu, l);
                  return (
                    <li key={l.id} className={'py-3 flex gap-3 ' + (item.available ? '' : 'opacity-60')}>
                      <div className="w-14 h-14 rounded-xl overflow-hidden shrink-0 bg-sand"><DishImage item={item} /></div>
                      <div className="flex-1 min-w-0">
                        <div className="flex justify-between gap-2">
                          <p className="font-medium text-[14px] leading-snug">{withSize(dishName(item, prefs.lang), item, l.size)}</p>
                          <p className="tabular-nums text-[14px]">{item.available ? fmt(p.total) : '—'}</p>
                        </div>
                        {l.mods.length > 0 && <p className="text-[12px] text-muted mt-0.5">{l.mods.map((k) => MODIFIERS[k].label + (modPrice(k) ? ` +${fmt(modPrice(k))}` : '')).join(' · ')}</p>}
                        {!item.available && <p className="text-[12px] text-[#B5462E] mt-0.5">Unavailable tonight. It won't be sent to the kitchen.</p>}
                        <div className="flex items-center gap-2 mt-2">
                          <div className="flex items-center border border-line rounded-full bg-white">
                            <button className="w-8 h-8" onClick={() => call(`/cart/${l.id}`, 'PATCH', { delta: -1 })} aria-label="Decrease">{'−'}</button>
                            <span className="w-5 text-center text-sm tabular-nums">{l.qty}</span>
                            <button className="w-8 h-8" onClick={() => call(`/cart/${l.id}`, 'PATCH', { delta: 1 })} aria-label="Increase">+</button>
                          </div>
                          <span className="text-[11.5px] text-muted tabular-nums">{fmt(p.unit)} each</span>
                          <button className="ml-auto text-[12px] text-muted hover:text-[#B5462E]" onClick={() => call(`/cart/${l.id}`, 'DELETE')}>Remove</button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          <section>
            <label htmlFor={`note-${table}`} className="label mb-1.5 block">{t.specialInstructions}</label>
            <textarea id={`note-${table}`} value={draft} onFocus={() => { editing.current = true; }} onBlur={() => { editing.current = false; }} onChange={(e) => onNote(e.target.value.slice(0, 200))} rows={2} placeholder={t.notePlaceholder}
              className="w-full rounded-xl border border-line bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/50 resize-none" />
          </section>
          <section className="rounded-2xl bg-white/70 border border-white/80 p-4 text-sm tabular-nums">
            <AmountRows tot={tot} t={t} />
            <div className="flex justify-between font-serif text-xl mt-2 pt-2 border-t border-line"><span>{t.total}</span><span>{fmt(tot.total)}</span></div>
            <p className="text-[11px] text-muted mt-2">Prices are calculated by the restaurant's pricing engine.</p>
            <button onClick={onSend} disabled={!cart.length} className="btn-gold w-full justify-center mt-3 disabled:bg-[#CFC6B8] disabled:cursor-not-allowed">{t.sendToKitchen}</button>
          </section>
          {orders.length > 0 && (
            <section>
              <p className="label mb-2">{t.sentToKitchen}</p>
              <ul className="flex flex-col gap-2">
                {orders.map((o) => {
                  const left = o.status === 'received' ? o.createdAt + UNDO_MS - now : 0;
                  return (
                    <li key={o.id} className="rounded-xl bg-white/70 border border-white/80 px-3 py-2.5 text-sm flex items-center justify-between gap-2">
                      <div className="min-w-0"><span className="font-medium">{o.id}</span><span className="text-muted"> · {o.lines.reduce((s, l) => s + l.qty, 0)} items · {fmt(o.total)}</span></div>
                      {left > 0
                        ? <button onClick={() => undoOrder(o.id)} className="shrink-0 flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-[12px] font-medium hover:border-[#B5462E] hover:text-[#B5462E]"><Icon name="undo" className="w-3.5 h-3.5" />{t.undoFor(mmss(left))}</button>
                        : <StatusPill status={o.status} />}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          <section className="rounded-2xl bg-white/70 border border-white/80 p-4">
            <p className="font-serif text-lg flex items-center gap-2"><Icon name="split" className="w-4 h-4 text-gold-dark" /> {t.billSplit}</p>
            <div className="mt-3 flex items-center justify-between text-sm">
              <span className="text-muted">{t.splitBetween}</span>
              <div className="flex items-center border border-line rounded-full">
                <button className="w-8 h-8" onClick={() => setSplit((s) => Math.max(1, s - 1))} aria-label="Fewer guests">{'−'}</button>
                <span className="w-16 text-center tabular-nums">{t.guests(split)}</span>
                <button className="w-8 h-8" onClick={() => setSplit((s) => Math.min(12, s + 1))} aria-label="More guests">+</button>
              </div>
            </div>
            <div className="mt-3 text-sm tabular-nums flex justify-between"><span className="text-muted">{t.billTotal}</span><span>{fmt(billTotal)}</span></div>
            {split > 1 && <div className="text-sm tabular-nums flex justify-between mt-1"><span className="text-muted">{t.eachPays}</span><span className="font-semibold">{describeSplit(billTotal, split)}</span></div>}
            <button onClick={() => requestBill(split)} disabled={!billTotal} className="btn-outline w-full justify-center mt-3 disabled:opacity-40 disabled:cursor-not-allowed">
              {billReq ? (billReq.status === 'open' ? t.billRequested : t.billOnWay) : t.requestBill}
            </button>
            {!billTotal && <p className="text-[11.5px] text-muted mt-2">{t.billAvailable}</p>}
          </section>
        </div>
      </aside>
    </>
  );
}
