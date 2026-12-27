// Live service: the order queue, service requests, allergy log, health, security log, kitchen screen and floor view.
import { fmt, RATE_LIMIT, MAX_TURN_MS, ALLERGENS } from '../../shared/engine.js';
import { useState, useEffect, useRef, tableName, mmss, ago, modsText, Icon, chime, LiveBadge, Loading, useContext, RestaurantContext } from '../../client/ui.jsx';
import { readPref, savePref, SoundToggle, ServiceNotice, tableTimes, LogoutMenu } from './common.jsx';
import { SettleDialog } from './tables.jsx';
import { DiscountDialog } from './money.jsx';

// onVoid(order) takes a dish off; onTicket(order) prints its kitchen ticket again.
export function OrderQueue({ orders, dispatch, now, undoMs = 60000, onVoid, onTicket }) {
  const cols = [['received', 'Received', 'Send to kitchen'], ['kitchen', 'Kitchen', 'Mark served'], ['served', 'Served', null]];
  return (
    <div className="grid md:grid-cols-3 gap-4 items-start">
      {cols.map(([status, label, action]) => {
        const list = orders.filter((o) => o.status === status);
        return (
          <section key={status} className="glass-soft rounded-2xl p-3 min-w-0">
            <div className="flex items-center justify-between px-1 mb-3">
              <h3 className="font-serif text-lg">{label}</h3>
              <span className="text-xs text-muted tabular-nums">{list.length}</span>
            </div>
            <div className="flex flex-col gap-3">
              {list.length === 0 && <p className="text-sm text-muted px-1 py-6 text-center">No orders</p>}
              {list.map((o) => (
                <article key={o.id} className="glass rounded-xl p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{tableName(o.table)}</span>
                    <span className="text-[11.5px] text-muted">{o.id} · {ago(now - o.createdAt)}</span>
                  </div>
                  <ul className="mt-2 text-[13px] flex flex-col gap-0.5">
                    {o.lines.map((l) => <li key={l.name + l.mods.join()} className="flex justify-between gap-2"><span className="min-w-0">{l.qty} × {l.name}{l.mods.length ? <strong className="text-[#8A2E1C]"> · {modsText(l.mods)}</strong> : null}</span></li>)}
                  </ul>
                  {o.note && <p className="mt-2 text-[12px] font-semibold bg-[#FFF4E5] text-[#7A4B06] rounded-lg px-2 py-1">{o.note}</p>}
                  {status === 'received' && now - o.createdAt < undoMs && <p className="mt-2 text-[11.5px] text-muted">The guest can still take this back for {mmss(undoMs - (now - o.createdAt))}</p>}
                  {status === 'served' && <div className="mt-3 text-[12px] tabular-nums"><span className="text-muted">Served {ago(now - o.servedAt)}</span></div>}
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <span className="flex items-center gap-3">
                      <span className="font-serif tabular-nums">{fmt(o.total)}</span>
                      {onTicket && <button className="text-[12px] text-muted hover:text-ink" onClick={() => onTicket(o)} title="Print the kitchen ticket again"><Icon name="printer" className="w-3.5 h-3.5 inline" /> Ticket</button>}
                      {onVoid && !o.paid && <button className="text-[12px] text-muted hover:text-[#B5462E]" onClick={() => onVoid(o)}>Void</button>}
                    </span>
                    {action && <button onClick={() => dispatch({ type: 'ADVANCE_ORDER', id: o.id, from: status })} className={status === 'received' ? 'btn-gold py-1.5 px-3 text-[13px]' : 'btn-outline py-1.5 px-3 text-[13px]'}>{action}</button>}
                  </div>
                </article>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

export const ANSWER = { contains: ['Told: contains it', 'text-ink'], free: ['Told: not in this dish', 'text-veg'], unknown: ['Not confirmed: server called', 'text-[#8A2E1C]'] };
export function AllergyLog({ entries, now }) {
  if (!entries.length) return null;
  return (
    <section className="glass rounded-2xl mt-5 overflow-x-auto">
      <p className="label px-4 pt-4">Allergy questions (last 30 days)</p>
      <table className="w-full text-sm min-w-[560px] mt-2">
        <thead><tr className="text-left text-muted text-[11.5px] uppercase tracking-wider"><th className="font-medium px-4 py-2">When</th><th className="font-medium px-2">Table</th><th className="font-medium px-2">Dish</th><th className="font-medium px-2">Asked about</th><th className="font-medium px-4">Answer</th></tr></thead>
        <tbody className="divide-y divide-line">
          {entries.map((e) => (
            <tr key={e.id}>
              <td className="px-4 py-2 text-muted whitespace-nowrap">{ago(now - e.at)}</td>
              <td className="px-2 py-2">{tableName(e.table)}</td>
              <td className="px-2 py-2">{e.item}</td>
              <td className="px-2 py-2">{ALLERGENS[e.allergen] ? ALLERGENS[e.allergen].label : e.allergen}</td>
              <td className={'px-4 py-2 ' + ANSWER[e.answer][1]}>{ANSWER[e.answer][0]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function Requests({ requests, allergenLog, dispatch, now, printBill, onSettle }) {
  if (!requests.length) return <><p className="text-muted text-sm">No service requests yet. Calls from tables appear here instantly.</p><AllergyLog entries={allergenLog} now={now} /></>;
  return (
    <>
    <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
      {requests.map((r) => (
        <article key={r.id} className={'glass rounded-2xl p-4 flex flex-col gap-2 ' + (r.status === 'open' ? 'shadow-[0_0_0_3px_rgba(200,149,71,0.35)]' : 'opacity-80')}>
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 font-semibold"><Icon name={r.type === 'bill' ? 'split' : 'bell'} className="w-4 h-4 text-gold-dark" />{tableName(r.table)}</span>
            <span className="text-[11.5px] text-muted tabular-nums">{r.status === 'open' ? `waiting ${mmss(now - r.at)}` : r.status}</span>
          </div>
          <p className="font-serif text-lg">{r.type === 'bill' ? 'Bill requested' : 'Server called'}</p>
          <p className="text-[13px] text-muted">{r.detail}</p>
          <div className="flex flex-wrap gap-2 mt-1">
            {r.type === 'bill' && <button onClick={() => printBill(r.table)} className="btn-outline py-1.5 px-3 text-[13px]"><Icon name="printer" className="w-3.5 h-3.5" />Print bill</button>}
            {r.status === 'open' && <button onClick={() => dispatch({ type: 'REQUEST_STATUS', id: r.id, status: 'acknowledged' })} className="btn-gold py-1.5 px-3 text-[13px]">Acknowledge</button>}
            {r.status !== 'done' && <button onClick={() => (r.type === 'bill' ? onSettle(r) : dispatch({ type: 'REQUEST_STATUS', id: r.id, status: 'done' }))} className="btn-outline py-1.5 px-3 text-[13px]">{r.type === 'bill' ? 'Mark paid' : 'Mark done'}</button>}
          </div>
        </article>
      ))}
    </div>
    <AllergyLog entries={allergenLog} now={now} />
    </>
  );
}

// Whether the licence is working, with what to do when it isn't.
export const HEALTH_LOOK = { ok: ['bg-[#2E7D4F]', 'Working'], warn: ['bg-[#E8A84C]', 'Needs a look'], down: ['bg-[#B5462E]', 'Not working'] };
export function HealthView({ health, now, onCheck }) {
  if (!health) return <Loading label="Checking the system…" />;
  const worst = health.checks.filter((c) => c.status === 'down').length;
  const look = health.checks.filter((c) => c.status === 'warn').length;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-serif text-xl">{worst ? `${worst} ${worst === 1 ? 'thing isn\u2019t' : 'things aren\u2019t'} working` : look ? `${look} ${look === 1 ? 'thing needs' : 'things need'} a look` : 'Everything is working'}</p>
        <span className="flex items-center gap-3 text-[13px] text-muted">Checked {ago(now - health.at)}<button className="btn-outline py-1.5 px-3 text-[13px]" onClick={onCheck}>Check now</button></span>
      </div>
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {health.checks.map((c) => (
          <article key={c.id} className="glass rounded-2xl p-4 flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">{c.label}</span>
              <span className="flex items-center gap-1.5 text-[12px] text-muted"><span className={'w-2.5 h-2.5 rounded-full ' + HEALTH_LOOK[c.status][0]} />{HEALTH_LOOK[c.status][1]}</span>
            </div>
            <p className="text-sm text-ink break-words">{c.detail}</p>
            {c.fix && <p className="text-[13px] text-[#7A4B06] mt-1">{c.fix}</p>}
          </article>
        ))}
      </div>
    </div>
  );
}

export function SecurityLog({ entries, now }) {
  const tone = { guardrail: 'bg-[#FBEAE6] text-[#8A2E1C]', schema: 'bg-[#EEF1F6] text-[#3A4A66]', ratelimit: 'bg-[#FFF4E5] text-[#7A4B06]' };
  return (
    <div className="grid lg:grid-cols-[minmax(0,1fr)_320px] gap-5 items-start">
      <div className="glass rounded-2xl overflow-x-auto">
        <table className="w-full text-sm min-w-[640px]">
          <thead><tr className="text-left text-muted text-[11.5px] uppercase tracking-wider"><th className="font-medium px-4 py-2.5">When</th><th className="font-medium px-2">Table</th><th className="font-medium px-2">Layer</th><th className="font-medium px-2">Input</th><th className="font-medium px-4">Outcome</th></tr></thead>
          <tbody className="divide-y divide-line">
            {entries.map((e) => (
              <tr key={e.id}>
                <td className="px-4 py-2.5 text-muted whitespace-nowrap">{ago(now - e.at)}</td>
                <td className="px-2 py-2.5">{tableName(e.table)}</td>
                <td className="px-2 py-2.5"><span className={'text-[11.5px] font-medium px-2 py-0.5 rounded-full whitespace-nowrap ' + tone[e.type]}>{e.kind}</span></td>
                <td className="px-2 py-2.5 font-mono text-[12px] max-w-[260px] truncate" title={e.input}>{e.input}</td>
                <td className="px-4 py-2.5 text-[12.5px] text-muted">{e.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="bg-ink text-cream rounded-2xl p-5">
        <p className="text-[10.5px] tracking-[0.3em] uppercase text-gold">Request pipeline</p>
        <ol className="mt-3 flex flex-col gap-3 text-[13px]">
          {[['Rate limiter', `${RATE_LIMIT} commands per minute per table, then a cooldown`], ['Speech safety parse', `${MAX_TURN_MS / 1000}-second turns, control characters stripped, 240-character cap`], ['Input guardrail', 'Prompt injection, price manipulation and off-topic requests are refused'], ['Schema validation', 'Tool calls checked against strict schemas; price fields are stripped'], ['Pricing engine', 'Totals are computed from the menu database only']].map(([h, d], i) => (
            <li key={h} className="flex gap-3"><span className="w-6 h-6 rounded-full border border-gold/60 text-gold flex items-center justify-center text-[11px] shrink-0 tabular-nums">{i + 1}</span><span><span className="font-medium">{h}</span><br /><span className="text-cream/65">{d}</span></span></li>
          ))}
        </ol>
      </div>
    </div>
  );
}


// ---------------- Kitchen screen (/kitchen) ----------------
// Large tickets, oldest first, with a timer against each dish's prep time, a bump button, sound for
// new orders and optional printing. A ticket prints automatically only once the guest's undo
// window has passed.
export function KitchenScreen({ state, dispatch, now, online, sound, setSound, onLogout = null }) {
  const { restaurant } = useContext(RestaurantContext);
  const [autoPrint, setAutoPrint] = useState(() => readPref('flv.autoPrint', false));
  const [printing, setPrinting] = useState(null);
  const printed = useRef(new Set(state.orders.map((o) => o.id)));
  useEffect(() => savePref('flv.autoPrint', autoPrint), [autoPrint]);
  const undoMs = state.undoMs || 60000;
  const tickets = state.orders.filter((o) => o.status !== 'served').sort((a, b) => a.createdAt - b.createdAt);
  useEffect(() => {
    if (!autoPrint || printing) return;
    const next = tickets.find((o) => !printed.current.has(o.id) && now - o.createdAt >= undoMs);
    if (next) setPrinting(next.id);
  }, [autoPrint, printing, tickets, now, undoMs]);
  useEffect(() => {
    if (!printing) return;
    printed.current.add(printing);
    const id = setTimeout(() => { window.print(); setPrinting(null); }, 50);
    return () => clearTimeout(id);
  }, [printing]);
  return (
    <main className="min-h-[100vh] bg-ink text-cream gutter pb-10">
      <header className="sticky top-0 z-10 bg-ink py-3 flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-white/10">
        <h1 className="font-serif text-2xl mr-auto">{restaurant} · Kitchen</h1>
        <span className="text-sm text-cream/70 tabular-nums">{tickets.length} open ticket{tickets.length === 1 ? '' : 's'}</span>
        {/* With a kitchen printer set up, tickets print there by themselves; this browser print is the backup. */}
        <label className="flex items-center gap-2 text-sm cursor-pointer"><input type="checkbox" checked={autoPrint} onChange={() => setAutoPrint((v) => !v)} className="w-4 h-4" />{state.printerSettings && state.printerSettings.kitchen ? 'Also print from this screen' : 'Print new tickets'}</label>
        <button onClick={() => { setSound((s) => !s); if (!sound) chime('order'); }} className="flex items-center gap-1.5 text-sm text-cream/80 hover:text-cream" aria-pressed={sound}><Icon name={sound ? 'volume' : 'mute'} className="w-4 h-4" />{sound ? 'Sound on' : 'Sound off'}</button>
        <span className={'flex items-center gap-1.5 text-xs ' + (online ? 'text-[#9FD8B4]' : 'text-[#F3C27A]')}><span className={'w-2 h-2 rounded-full ' + (online ? 'bg-[#5FBF85]' : 'bg-[#E8A84C] animate-pulse')} />{online ? 'Live' : 'Reconnecting'}</span>
        {onLogout && <button onClick={onLogout} className="flex items-center gap-1.5 text-sm text-cream/80 hover:text-cream"><Icon name="logout" className="w-4 h-4" />Log out</button>}
      </header>
      {!tickets.length && <p className="text-center text-cream/60 text-xl mt-24">No open tickets. New orders appear here with a sound.</p>}
      <div className="mt-5 grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr))] items-start">
        {tickets.map((o) => {
          const age = now - o.createdAt;
          const late = age > o.prepMins * 60e3;
          const soon = age > o.prepMins * 60e3 * 0.75;
          const undoLeft = o.status === 'received' ? undoMs - age : 0;
          return (
            <article key={o.id} className={'rounded-2xl bg-[#FBF7F0] text-ink overflow-hidden ' + (printing === o.id ? 'print-ticket' : '')}>
              <div className={'px-4 py-3 flex items-center justify-between gap-3 ' + (late ? 'bg-[#B5462E] text-white' : soon ? 'bg-[#E8A84C] text-ink' : 'bg-[#2E7D4F] text-white')}>
                <span className="font-serif text-3xl">{tableName(o.table)}</span>
                <span className="text-right leading-tight"><span className="block font-mono text-2xl tabular-nums">{mmss(age)}</span><span className="text-[11px] opacity-85">{o.id} · target {o.prepMins} min</span></span>
              </div>
              <ul className="px-4 py-3 flex flex-col gap-1.5 text-[19px] leading-snug">
                {o.lines.map((l) => (
                  <li key={l.name + l.mods.join()}><span className="font-bold tabular-nums">{l.qty} ×</span> {l.name}{l.mods.length > 0 && <strong className="block text-[16px] text-[#8A2E1C] uppercase tracking-wide">{modsText(l.mods)}</strong>}</li>
                ))}
              </ul>
              {o.note && <p className="mx-4 mb-3 rounded-lg bg-[#FFE7B8] text-[#5A3604] px-3 py-2 text-[16px] font-bold">{o.note}</p>}
              {undoLeft > 0 && <p className="mx-4 mb-2 text-[13px] text-[#7A4B06]">Guest can still take this back for {mmss(undoLeft)}</p>}
              <div className="px-4 pb-4 flex gap-2 no-print">
                <button onClick={() => dispatch({ type: 'ADVANCE_ORDER', id: o.id, from: o.status })} className={'flex-1 justify-center text-base py-3 ' + (o.status === 'received' ? 'btn-gold' : 'btn-outline')}>{o.status === 'received' ? 'Start cooking' : 'Bump · served'}</button>
                <button onClick={() => setPrinting(o.id)} className="btn-outline px-3" aria-label={`Print ticket for ${tableName(o.table)}`}><Icon name="printer" className="w-5 h-5" /></button>
              </div>
            </article>
          );
        })}
      </div>
    </main>
  );
}

// ---------------- Floor view (/floor), for waiters' phones ----------------
// Open requests, longest wait first, and the tables each waiter has chosen to look after. The choice
// is kept on the phone itself; with none chosen, every table shows.
export function FloorView({ state, dispatch, now, online, sound, setSound, onLogout, service, toast = () => {} }) {
  const { restaurant } = useContext(RestaurantContext);
  const [mine, setMine] = useState(() => readPref('flv.myTables', []));
  const [picking, setPicking] = useState(false);
  const [settling, setSettling] = useState(null);
  const [discounting, setDiscounting] = useState(null);
  useEffect(() => savePref('flv.myTables', mine), [mine]);
  const watch = (t) => !mine.length || mine.includes(t);
  const open = state.requests.filter((r) => r.status !== 'done' && watch(r.table)).sort((a, b) => a.at - b.at);
  const seated = state.tables.filter((t) => watch(t) && state.occupancy?.[t]);
  return (
    <main className="gutter pb-12 max-w-xl mx-auto">
      {settling && <SettleDialog {...settling} amount={(state.unpaid || {})[settling.table] || 0} discount={(state.discounts || {})[settling.table]} printers={state.printerSettings} dispatch={dispatch} toast={toast} onClose={() => setSettling(null)} />}
      {discounting && <DiscountDialog table={discounting} owes={(state.unpaid || {})[discounting] || 0} current={(state.discounts || {})[discounting]} dispatch={dispatch} toast={toast} onClose={() => setDiscounting(null)} />}
      <header className="sticky z-10 pt-3 pb-2 glass-bg" style={{ top: 'env(safe-area-inset-top, 0px)' }}>
        <div className="glass-nav rounded-2xl px-4 py-2.5 flex items-center gap-3">
          <div className="mr-auto min-w-0"><p className="font-serif text-lg truncate">{restaurant}</p><p className="text-[10px] tracking-[0.24em] text-gold-dark">FLOOR</p></div>
          <SoundToggle sound={sound} setSound={setSound} />
          <LiveBadge online={online} />
          <LogoutMenu onLogout={onLogout} compact />
        </div>
        <ServiceNotice service={service} />
      </header>
      <section className="mt-3 glass rounded-2xl p-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm">{mine.length ? `My tables: ${mine.map((t) => t.slice(1)).join(', ')}` : 'Showing every table'}</p>
          <button onClick={() => setPicking((p) => !p)} className="text-sm text-gold-dark font-medium">{picking ? 'Done' : 'Choose tables'}</button>
        </div>
        {picking && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {state.tables.map((t) => <button key={t} onClick={() => setMine((m) => (m.includes(t) ? m.filter((x) => x !== t) : [...m, t].sort((a, b) => a.slice(1) - b.slice(1))))} aria-pressed={mine.includes(t)} className={'chip ' + (mine.includes(t) ? 'chip-on' : '')}>{t.slice(1)}</button>)}
            {mine.length > 0 && <button onClick={() => setMine([])} className="chip">All tables</button>}
          </div>
        )}
      </section>
      <h2 className="font-serif text-xl mt-5 mb-2">Waiting for you {open.length > 0 && <span className="text-[#8A2E1C]">· {open.length}</span>}</h2>
      {!open.length && <p className="text-sm text-muted">Nobody is waiting. New calls play a sound and vibrate this phone.</p>}
      <ul className="flex flex-col gap-2.5">
        {open.map((r) => (
          <li key={r.id} className={'glass rounded-2xl p-4 ' + (r.status === 'open' ? 'shadow-[0_0_0_3px_rgba(200,149,71,0.35)]' : '')}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-serif text-2xl">{tableName(r.table)}</span>
              <span className={'tabular-nums text-sm font-semibold ' + (now - r.at > 180e3 ? 'text-[#B5462E]' : 'text-muted')}>{mmss(now - r.at)}</span>
            </div>
            <p className="font-medium mt-0.5">{r.type === 'bill' ? 'Bill requested' : 'Server called'}{r.status === 'acknowledged' ? ' · on the way' : ''}</p>
            <p className="text-[13px] text-muted">{r.detail}</p>
            <div className="flex gap-2 mt-3">
              {r.status === 'open' && <button onClick={() => dispatch({ type: 'REQUEST_STATUS', id: r.id, status: 'acknowledged' })} className="btn-gold flex-1 justify-center py-2.5">On my way</button>}
              <button onClick={() => (r.type === 'bill' ? setSettling({ table: r.table, requestId: r.id }) : dispatch({ type: 'REQUEST_STATUS', id: r.id, status: 'done' }))} className="btn-outline flex-1 justify-center py-2.5">{r.type === 'bill' ? 'Mark paid' : 'Done'}</button>
            </div>
          </li>
        ))}
      </ul>
      <h2 className="font-serif text-xl mt-6 mb-2">Seated tables</h2>
      {!seated.length && <p className="text-sm text-muted">No seated tables{mine.length ? ' in your section' : ''}.</p>}
      <ul className="flex flex-col divide-y divide-line glass rounded-2xl px-4">
        {seated.map((t) => {
          const { seatedFor } = tableTimes(state, t, now);
          const cooking = state.orders.filter((o) => o.table === t && !o.paid && o.status !== 'served').length;
          const owes = (state.unpaid || {})[t] || 0;
          return (
            <li key={t} className="py-3 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-3">
                <span className="font-medium">{tableName(t)}</span>
                <span className="text-[13px] text-muted text-right">{seatedFor !== null ? `Seated ${Math.floor(seatedFor / 60000)} min` : 'Just seated'}{cooking ? ` · ${cooking} order${cooking === 1 ? '' : 's'} cooking` : ''}</span>
              </div>
              {owes > 0 && (
                <div className="flex gap-2">
                  <button className="btn-outline flex-1 justify-center py-2" onClick={() => setSettling({ table: t })}>Settle {fmt(owes)}</button>
                  <button className="btn-outline py-2 px-3" onClick={() => setDiscounting(t)} aria-label={`Discount for ${tableName(t)}`}>%</button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </main>
  );
}
