// The guest tablet app's entry: claiming the table and the tablet screen that ties everything together.
// The parts live in their own files: menu.jsx (browsing), order.jsx (cart and bill), voice.jsx (the
// assistant), session.jsx (welcome screen and idle reset) and prefs.jsx (language and display).
import { IDLE_LIMIT, WARN_AT, fmt, withSize, cheapestSize, catLabel, priceLine, totals, EMPTY_FILTERS, matchesFilters, describeFilters, upsellFor } from '../../shared/engine.js';
import { ui, labels, dishName } from '../../shared/i18n.js';
import { useState, useEffect, useRef, useMemo, useCallback, tableName, mmss, modsText, Icon, Waveform, VOICE_LABEL, Toasts, api, useLive, useToasts, Brand, LiveBadge, Loading, chime, useContext, RestaurantContext, useRestaurant, ServicePaused } from '../../client/ui.jsx';
import { DEFAULT_PREFS, PrefsContext, usePrefs, LanguagePicker, DisplaySettings } from './prefs.jsx';
import { useVoiceInfo, Caption, VoiceAssistant } from './voice.jsx';
import { SessionRing, Standby, StillThere } from './session.jsx';
import { Preferences, CategoryRail, ProductCard, Customizer } from './menu.jsx';
import { ConfirmOrder, OrderSent, CartDrawer } from './order.jsx';

const tableFromUrl = () => 'T' + Number((location.pathname.match(/\/table\/(\d+)/) || [])[1] || 1);

// Remounting the tablet when service resumes reopens its live connection.
function TableApp() {
  const cfg = useRestaurant();
  const table = tableFromUrl();
  return (
    <RestaurantContext.Provider value={cfg || { restaurant: '', service: { state: 'active', active: true, linked: true } }}>
      {!cfg ? <Loading label="Connecting to the restaurant…" />
        : !cfg.service.active ? <ServicePaused state={cfg.service.state} />
        : <ClaimedTable table={table} />}
    </RestaurantContext.Provider>
  );
}

// A table belongs to the first device that opens it, until staff release it. Opening it claims it;
// after that the tablet checks it still holds it, and a released tablet waits to be set up again
// instead of quietly taking the table back from the device that replaced it.
function ClaimedTable({ table }) {
  const [state, setState] = useState({ status: 'checking' });
  const claim = useCallback(async () => {
    try {
      await api(`/api/tables/${table}/claim`, 'POST', {});
      setState({ status: 'ok' });
    } catch (e) {
      const error = e.body && e.body.error;
      if (error === 'device_has_table') location.replace('/table/' + e.body.table.slice(1));
      else if (error === 'table_held') setState({ status: 'held' });
      else if (error === 'claim_limit') setState({ status: 'limit' });
      else setTimeout(claim, 3000); // not reachable yet
    }
  }, [table]);
  useEffect(() => { claim(); }, [claim]);
  useEffect(() => {
    const check = () => fetch(`/api/tables/${table}/claim`, { cache: 'no-store' }).then((r) => r.json())
      .then((d) => { if (!d.mine && !d.staff) setState((s) => (s.status === 'ok' ? { status: 'released' } : s)); }).catch(() => {});
    const id = setInterval(check, 15000);
    window.addEventListener('table-lost', check);
    return () => { clearInterval(id); window.removeEventListener('table-lost', check); };
  }, [table]);
  if (state.status === 'checking') return <Loading label="Opening this table…" />;
  if (state.status === 'ok') return <TableScreen table={table} />;
  const [title, text] = {
    held: [`${tableName(table)} is in use`, "It's open on another device. If this is your table, ask a member of staff to release it."],
    limit: ['Please ask a member of staff', 'This device has opened a table very recently. Staff can set this table up for you.'],
    released: [`This tablet was released from ${tableName(table)}`, 'Staff released it. If it should stay at this table, tap below.'],
  }[state.status];
  return (
    <main className="gutter min-h-[100vh] flex items-center justify-center text-center">
      <div className="w-full max-w-md glass rounded-3xl p-8" role="status">
        <h1 className="font-serif text-3xl">{title}</h1>
        <p className="text-sm text-muted mt-2">{text}</p>
        {state.status === 'released'
          ? <button className="btn-gold justify-center mt-5" onClick={claim}>Use this tablet for {tableName(table)}</button>
          : <a className="btn-outline justify-center mt-5 inline-flex" href="/">See the tables</a>}
      </div>
    </main>
  );
}

function TableScreen({ table }) {
  const { restaurant } = useContext(RestaurantContext);
  const { snap, online, now } = useLive(`/api/tables/${table}/events`);
  const voice = useVoiceInfo();
  const [prefs, setPrefs] = useState(DEFAULT_PREFS);
  const [voiceState, setVoiceState] = useState('standby');
  const [toasts, toast] = useToasts();
  const t = ui(prefs.lang);
  useEffect(() => { document.title = `${tableName(table)} · ${restaurant}`; }, [table, restaurant]);
  useEffect(() => { document.documentElement.lang = prefs.lang; }, [prefs.lang]);
  return (
    <PrefsContext.Provider value={{ prefs, setPrefs }}>
      <div className="min-h-full" style={{ zoom: prefs.large ? 1.2 : 1 }}>
        <header className="sticky z-50 pt-3 pb-2 gutter" style={{ top: 'env(safe-area-inset-top, 0px)' }}>
          <nav className="max-w-[1400px] mx-auto glass-nav rounded-2xl px-3 sm:px-5 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="mr-auto"><Brand /></div>
            <span className="font-serif text-lg text-ink">{tableName(table)}</span>
            <LanguagePicker compact />
            <DisplaySettings />
            <LiveBadge online={online} />
            <div className={'flex items-center gap-2 rounded-full pl-2.5 pr-3 py-1.5 text-xs font-medium border ' + (voiceState === 'listening' ? 'border-danger-line bg-danger-wash text-danger-dark' : voiceState === 'cooldown' ? 'border-amber-line bg-amber-wash text-amber-dark' : 'border-line bg-cream text-ink')} aria-live="polite">
              <Waveform state={voiceState} size="sm" />
              <span className="whitespace-nowrap">{VOICE_LABEL[voiceState]}</span>
            </div>
          </nav>
        </header>
        {snap ? <Tablet table={table} state={snap} voice={voice} setVoiceState={setVoiceState} toast={toast} now={now} t={t} /> : <Loading label="Connecting to the restaurant…" />}
        <Toasts toasts={toasts} />
      </div>
    </PrefsContext.Provider>
  );
}

function Tablet({ table, state, voice, setVoiceState, toast, now, t }) {
  const { menu, cart, orders: tableOrders, requests } = state;
  const { prefs, setPrefs } = usePrefs();
  const lang = prefs.lang;
  const [session, setSession] = useState(false);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [drawer, setDrawer] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [sent, setSent] = useState(null); // { id, undoUntil } for the overlay after sending
  const [upsellDone, setUpsellDone] = useState(false);
  const [caption, setCaption] = useState(null);
  const [remaining, setRemaining] = useState(IDLE_LIMIT);
  const [customizing, setCustomizing] = useState(null);
  const [serverCall, setServerCall] = useState(null);
  const [liveFeed, setLiveFeed] = useState([]);
  const [cartPulse, setCartPulse] = useState(0);
  const lastAct = useRef(Date.now());
  const voiceRef = useRef(null);
  const warnedRef = useRef(false);
  const visible = true;

  const bump = useCallback(() => { lastAct.current = Date.now(); }, []);
  const pushFeed = useCallback((text) => setLiveFeed((f) => [{ id: Math.random(), text, at: Date.now() }, ...f].slice(0, 6)), []);
  const call = useCallback(async (path, method, body) => {
    try { return await api(`/api/tables/${table}${path}`, method, body); } catch (e) { toast(e.message, 'warn'); return null; }
  }, [table, toast]);

  // Kitchen and staff updates arrive through the live snapshot.
  const prevOrders = useRef(null);
  useEffect(() => {
    const prev = prevOrders.current;
    if (prev) for (const o of tableOrders) {
      const before = prev.find((x) => x.id === o.id);
      if (before && before.status !== o.status) {
        const msg = o.status === 'kitchen' ? `Order ${o.id} is being prepared` : `Order ${o.id} has been served. Enjoy!`;
        pushFeed(msg); toast(msg);
      }
    }
    prevOrders.current = tableOrders;
  }, [tableOrders, pushFeed, toast]);

  const endSession = useCallback((why) => {
    voiceRef.current && voiceRef.current.reset();
    call('/reset', 'POST', {});
    setFilters(EMPTY_FILTERS);
    setDrawer(false); setConfirm(false); setSent(null); setCustomizing(null); setLiveFeed([]); setServerCall(null); setCaption(null); setUpsellDone(false);
    setSession(false);
    setPrefs(DEFAULT_PREFS);
    setRemaining(IDLE_LIMIT);
    if (why === 'timeout') toast(`Session reset after ${IDLE_LIMIT} seconds of inactivity. Cart and filters cleared.`, 'warn');
  }, [call, toast, setPrefs]);
  const endRef = useRef(endSession); endRef.current = endSession;

  const [autoListen, setAutoListen] = useState(false);
  const startSession = useCallback(async (withVoice) => {
    lastAct.current = Date.now();
    warnedRef.current = false;
    setRemaining(IDLE_LIMIT);
    setAutoListen(withVoice);
    setSession(true);
  }, []);

  useEffect(() => { setVoiceState((s) => (session ? (s === 'standby' ? 'idle' : s) : 'standby')); }, [session, setVoiceState]);

  // Inactivity lifecycle. Dialogs the guest is reading (confirm, order sent) count as activity.
  const tRef = useRef(t); tRef.current = t;
  useEffect(() => {
    if (!session || !visible) return;
    lastAct.current = Date.now();
    const id = setInterval(() => {
      const vs = voiceRef.current && voiceRef.current.state();
      if (vs && vs !== 'idle' && vs !== 'cooldown') lastAct.current = Date.now();
      const rem = Math.max(0, IDLE_LIMIT - Math.floor((Date.now() - lastAct.current) / 1000));
      setRemaining(rem);
      if (rem <= WARN_AT && rem > 0 && !warnedRef.current) {
        warnedRef.current = true;
        chime('warn');
        voiceRef.current && voiceRef.current.say(tRef.current.stillThereSay(WARN_AT), true);
      }
      if (rem > WARN_AT) warnedRef.current = false;
      if (rem <= 0) endRef.current('timeout');
    }, 250);
    return () => clearInterval(id);
  }, [session, visible]);

  const shown = useMemo(() => menu.filter((m) => matchesFilters(m, filters)), [menu, filters]);
  const cartCount = cart.reduce((s, l) => s + l.qty, 0);
  const cartTotals = totals(menu, cart);
  const L = labels(lang);

  const addLine = useCallback(async (itemId, qty, mods, size) => {
    const item = menu.find((m) => m.id === itemId);
    if (!(await call('/cart', 'POST', { itemId, qty, mods, ...(size ? { size } : {}) }))) return false;
    setCartPulse((p) => p + 1);
    pushFeed(`Touch: added ${qty} × ${withSize(item.name, item, size)}${mods.length ? ' (' + modsText(mods) + ')' : ''} · ${fmt(priceLine(menu, { itemId, qty, mods, size }).total)}`);
    toast(`${dishName(item, lang)} ✓`);
    return true;
  }, [menu, call, pushFeed, toast, lang]);

  const callServer = useCallback(async (reason) => {
    if (!(await call('/requests', 'POST', { type: 'server', ...(reason ? { reason } : {}) }))) return;
    setServerCall({ at: Date.now() });
    pushFeed('Server called to ' + tableName(table));
    toast(t.serverOnWay);
  }, [call, table, toast, pushFeed, t]);

  const requestBill = useCallback(async (split) => {
    if (!(await call('/requests', 'POST', { type: 'bill', split }))) return;
    pushFeed(`Bill requested${split > 1 ? `, split ${split} ways` : ''}`);
    toast(t.billOnWay);
  }, [call, toast, pushFeed, t]);

  // "Send to kitchen" always goes through the read-back dialog first.
  const placeOrder = useCallback(async () => {
    const r = await call('/orders', 'POST', {});
    if (!r) return;
    setConfirm(false); setDrawer(false); setUpsellDone(false);
    setSent({ id: r.orderId, undoUntil: r.undoUntil });
    chime('order');
    pushFeed(`Order ${r.orderId} sent to the kitchen`);
  }, [call, pushFeed]);

  const undoOrder = useCallback(async (id) => {
    if (!(await call(`/orders/${id}/cancel`, 'POST', {}))) return;
    setSent(null);
    toast(t.undone(id));
    pushFeed(`Order ${id} taken back`);
    setTimeout(() => setDrawer(true), 300);
  }, [call, toast, pushFeed, t]);

  // Results of a server-side assistant turn
  const onAssistant = useCallback((res) => {
    const fx = res.effects || {};
    if (fx.filters) { setFilters(fx.filters); pushFeed('Filters applied: ' + describeFilters(fx.filters)); }
    if (fx.serverCalled) { setServerCall({ at: Date.now() }); pushFeed('Server called by voice'); }
    for (const c of res.inspected || []) {
      if (c.ok && c.tool === 'add_to_cart') {
        const item = menu.find((m) => m.id === c.args.item_id);
        if (item && item.available) { setCartPulse((p) => p + 1); pushFeed(`Voice: added ${c.args.qty} × ${item.name}${c.args.modifiers.length ? ' (' + modsText(c.args.modifiers) + ')' : ''}`); }
      }
      if (c.ok && c.tool === 'set_instructions') pushFeed('Special instruction noted: ' + c.args.text);
    }
    if (fx.upsellAdded) { setCartPulse((p) => p + 1); setUpsellDone(true); }
    if (fx.openConfirm) { setDrawer(false); setConfirm(true); setUpsellDone(true); }
    if (fx.closeConfirm) setConfirm(false);
    if (fx.orderPlaced) { setConfirm(false); setDrawer(false); setUpsellDone(false); setSent({ id: fx.orderPlaced.id, undoUntil: fx.orderPlaced.undoUntil }); chime('order'); }
    if (fx.orderCancelled) { setSent(null); pushFeed(`Order ${fx.orderCancelled} taken back`); }
    if (fx.openCart && !fx.openConfirm && !fx.orderPlaced) setTimeout(() => setDrawer(true), 400);
  }, [menu, pushFeed]);

  const serverReq = serverCall && requests.find((r) => r.type === 'server' && r.at >= serverCall.at - 5000);
  const serverFree = !serverCall || (serverReq && serverReq.status === 'done');
  const saveNote = useCallback((n) => call('/note', 'PUT', { note: n }), [call]);
  const upsell = !upsellDone && upsellFor(menu, cart);

  return (
    <main className="gutter pb-28" onPointerDownCapture={bump} onKeyDownCapture={bump} onWheel={bump} onTouchStart={bump}>
      {!session ? (
        <Standby table={table} menu={menu} onStart={startSession} t={t} />
      ) : (
        <div className="max-w-[1400px] mx-auto">
          <section className="mt-3 flex flex-wrap items-end justify-between gap-4">
            <div className="min-w-0">
              <p className="text-[11px] tracking-[0.3em] text-amber-dark uppercase font-semibold">{tableName(table)} · {t.tonight}</p>
              <h1 className="font-serif text-3xl sm:text-[40px] leading-tight text-ink mt-1 text-balance">{t.whatLike}</h1>
            </div>
            <SessionRing remaining={remaining} />
          </section>

          <div className="mt-5 grid lg:grid-cols-[minmax(0,1fr)_380px] gap-6 items-start">
            <div className="min-w-0 order-2 lg:order-1">
              <Preferences filters={filters} setFilters={setFilters} />
              <CategoryRail filters={filters} setFilters={setFilters} menu={menu} />
              <div className="flex items-baseline justify-between mt-6 mb-3 gap-3">
                <h2 className="font-serif text-2xl text-ink first-letter:uppercase">{lang === 'en' ? describeFilters(filters) : (L.cats[filters.category] || catLabel(filters.category))}</h2>
                <span className="text-sm text-ink/80 tabular-nums shrink-0">{t.dishes(shown.length)}</span>
              </div>
              {shown.length ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-5">
                  {shown.map((item) => (
                    <ProductCard key={item.id} item={item} onAdd={() => setCustomizing(item)} onVoice={() => voiceRef.current && voiceRef.current.simulate('Add ' + item.name)} />
                  ))}
                </div>
              ) : (
                <div className="rounded-2xl border border-dashed border-line bg-white/60 p-10 text-center">
                  <p className="font-serif text-xl">{t.nothingMatches}</p>
                  <p className="text-muted text-sm mt-1">{t.nothingHint}</p>
                  <button onClick={() => setFilters(EMPTY_FILTERS)} className="mt-4 btn-outline">{t.showFull}</button>
                </div>
              )}
            </div>
            <aside className="order-1 lg:order-2 lg:sticky lg:top-[96px] min-w-0">
              <VoiceAssistant ref={voiceRef} table={table} menu={menu} usage={state.usage} voice={voice} onResult={onAssistant} onCaption={setCaption}
                setVoiceState={setVoiceState} bump={bump} toast={toast} autoListen={autoListen} />
            </aside>
          </div>

          <button onClick={() => serverFree && callServer()}
            className={'fixed z-40 flex items-center gap-2 rounded-full px-4 py-3 shadow-xl border text-sm font-medium transition ' + (serverCall ? 'bg-white/70 backdrop-blur-xl border-white/80 text-ink' : 'bg-white/70 backdrop-blur-xl border-gold text-ink hover:bg-gold-wash')}
            style={{ left: 'max(16px, calc(env(safe-area-inset-left, 0px) + 16px))', bottom: 'calc(env(safe-area-inset-bottom, 0px) + 20px)' }}>
            <Icon name="bell" className="w-5 h-5 text-gold-dark" />
            {serverFree ? t.callServer : serverReq && serverReq.status === 'acknowledged' ? t.serverOnWay : t.serverCalled(mmss(now - serverCall.at))}
          </button>

          <button key={cartPulse} onClick={() => setDrawer(true)}
            className={'fixed z-40 flex items-center gap-3 rounded-full pl-4 pr-5 py-3 bg-ink text-cream shadow-xl hover:bg-black transition ' + (cartPulse ? 'cart-pulse' : '')}
            style={{ right: 'max(16px, calc(env(safe-area-inset-right, 0px) + 16px))', bottom: 'calc(env(safe-area-inset-bottom, 0px) + 20px)' }}>
            <Icon name="bag" className="w-5 h-5 text-gold" />
            <span className="text-sm">{t.yourOrder}</span>
            <span className="tabular-nums text-sm font-semibold">{cartCount ? `${cartCount} · ${fmt(cartTotals.total)}` : t.empty}</span>
          </button>

          {caption && <Caption text={caption} />}

          <CartDrawer open={drawer} onClose={() => setDrawer(false)} table={table} menu={menu} cart={cart} note={state.note} saveNote={saveNote} call={call} now={now}
            liveFeed={liveFeed} orders={tableOrders} onSend={() => { setDrawer(false); setConfirm(true); }} requestBill={requestBill} requests={requests}
            undoOrder={undoOrder} callServer={() => serverFree && callServer()} />
          {confirm && <ConfirmOrder menu={menu} cart={cart} note={state.note} upsell={upsell} onSend={placeOrder} onClose={() => setConfirm(false)}
            onAddUpsell={async (item) => { setUpsellDone(true); const small = cheapestSize(item); await addLine(item.id, 1, [], small && small.id); }} onSkipUpsell={() => setUpsellDone(true)} />}
          {sent && <OrderSent sent={sent} now={now} onUndo={() => undoOrder(sent.id)} onClose={() => setSent(null)} />}
          {customizing && <Customizer item={menu.find((m) => m.id === customizing.id)} onClose={() => setCustomizing(null)}
            onAsk={() => callServer(`Allergy question about the ${customizing.name}`)}
            onAdd={async (qty, mods, size) => { if (await addLine(customizing.id, qty, mods, size)) setCustomizing(null); }} />}
          {remaining <= WARN_AT && <StillThere remaining={remaining} onStay={() => { bump(); setRemaining(IDLE_LIMIT); }} />}
        </div>
      )}
    </main>
  );
}


ReactDOM.createRoot(document.getElementById('root')).render(<TableApp />);
