// The staff app's entry: sign-in, connecting this computer to its restaurant, and the dashboard shell.
// One app serves three views: /restaurant (dashboard), /kitchen and /floor. Each tab lives in its own
// file: tables.jsx, menu.jsx, ingest.jsx and service.jsx, with shared pieces in common.jsx.
import { useState, useEffect, useCallback, Icon, Toasts, api, useLive, useToasts, Brand, LiveBadge, Loading, useContext, RestaurantContext, useRestaurant, ServicePaused, serviceChanged } from '../../client/ui.jsx';
import { VIEW, useAlerts, SoundToggle, ServiceNotice, LeaveRestaurant, LogoutMenu } from './common.jsx';
import { TablesView, SettleDialog, BillDialog } from './tables.jsx';
import { MenuControl } from './menu.jsx';
import { Ingestor } from './ingest.jsx';
import { OrderQueue, Requests, HealthView, SecurityLog, KitchenScreen, FloorView } from './service.jsx';

function AdminApp() {
  const cfg = useRestaurant();
  const [auth, setAuth] = useState('checking'); // checking | out | in
  const [toasts, toast] = useToasts();
  useEffect(() => { api('/api/admin/me').then(() => setAuth('in'), () => setAuth('out')); }, []);
  // A suspension closes every staff session on the server, so sign in again once service resumes.
  const active = cfg ? cfg.service.active : true;
  useEffect(() => { if (!active) setAuth('out'); }, [active]);
  const logout = async () => { try { await api('/api/admin/logout', 'POST', {}); } catch (e) {} setAuth('out'); };
  return (
    <RestaurantContext.Provider value={cfg || { restaurant: '', service: { state: 'active', active: true, linked: true } }}>
      <div className="min-h-full glass-bg">
        {!cfg ? <Loading label="Checking your staff session…" />
          : cfg.service.state === 'unlinked' ? <Connect />
          : !cfg.service.active ? <ServicePaused state={cfg.service.state} staff><LeaveRestaurant restaurant={cfg.restaurant} /></ServicePaused>
          : auth === 'in' ? <Dashboard toast={toast} onLogout={logout} onExpired={() => setAuth('out')} service={cfg.service} />
          : auth === 'out' ? <Login onIn={() => setAuth('in')} licensed={cfg.service.state !== 'standalone'} /> : <Loading label="Checking your staff session…" />}
        <Toasts toasts={toasts} />
      </div>
    </RestaurantContext.Provider>
  );
}

// First run: link this system to its restaurant account with the details from the welcome email.
function Connect() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try { await api('/api/admin/connect', 'POST', { username: username.trim(), password }); serviceChanged(); } catch (x) { setErr(x.message); setPassword(''); }
    setBusy(false);
  };
  const field = 'w-full bg-sand rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-gold/50';
  return (
    <main className="gutter min-h-[100vh] flex items-center justify-center">
      <form onSubmit={submit} className="w-full max-w-sm glass rounded-3xl p-8">
        <h1 className="font-serif text-3xl">Connect your restaurant</h1>
        <p className="text-sm text-muted mt-1">Enter the restaurant username and password from your welcome email. You only need to do this once on this computer.</p>
        <label htmlFor="connect-user" className="label block mt-6 mb-2">Restaurant username</label>
        <input id="connect-user" autoComplete="username" autoFocus value={username} onChange={(e) => setUsername(e.target.value.slice(0, 64))} className={field} />
        <label htmlFor="connect-pass" className="label block mt-4 mb-2">Password</label>
        <input id="connect-pass" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value.slice(0, 200))} className={field} />
        {err && <p className="text-sm text-[#B5462E] mt-2" role="alert">{err}</p>}
        <button disabled={!username.trim() || !password || busy} className="btn-gold w-full justify-center mt-5 disabled:bg-[#CFC6B8]">{busy ? 'Connecting…' : 'Connect'}</button>
      </form>
    </main>
  );
}

function Login({ onIn, licensed }) {
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try { await api('/api/admin/login', 'POST', { pin }); onIn(); } catch (x) { setErr(x.message); setPin(''); }
    setBusy(false);
  };
  const { restaurant } = useContext(RestaurantContext);
  return (
    <main className="gutter min-h-[100vh] flex flex-col items-center justify-center">
      <form onSubmit={submit} className="w-full max-w-sm glass rounded-3xl p-8">
        <Brand sub="RESTAURANT STAFF" />
        <h1 className="font-serif text-3xl mt-8">Staff sign in</h1>
        <p className="text-sm text-muted mt-1">Enter the {licensed ? '6-digit ' : ''}staff PIN to open the operations dashboard.</p>
        <label htmlFor="staff-pin" className="label block mt-6 mb-2">Staff PIN</label>
        <input id="staff-pin" type="password" inputMode="numeric" autoComplete="current-password" autoFocus value={pin} onChange={(e) => setPin(licensed ? e.target.value.replace(/\D/g, '').slice(0, 6) : e.target.value.slice(0, 32))}
          className="w-full bg-sand rounded-xl px-4 py-3 text-lg tracking-[0.4em] focus:outline-none focus:ring-2 focus:ring-gold/50" />
        {err && <p className="text-sm text-[#B5462E] mt-2" role="alert">{err}</p>}
        <button disabled={!pin || (licensed && pin.length !== 6) || busy} className="btn-gold w-full justify-center mt-5 disabled:bg-[#CFC6B8]">{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="text-[12px] text-muted mt-5">Guests use the table tablets at /table/1, /table/2 and so on. They can't open this page.</p>
      </form>
      {licensed && <div className="w-full max-w-sm text-center"><LeaveRestaurant restaurant={restaurant} /></div>}
    </main>
  );
}

function Dashboard({ toast, onLogout, onExpired, service }) {
  const { snap, online, now } = useLive('/api/admin/events');
  const [sound, setSound] = useAlerts(snap, { requests: VIEW !== 'kitchen', orders: VIEW === 'kitchen' });
  // Same action names as before; each one is now a request to the shared database.
  const dispatch = useCallback(async (a) => {
    try {
      switch (a.type) {
        case 'TOGGLE_86': return await api(`/api/admin/menu/${a.id}`, 'PATCH', { available: !a.available });
        case 'UPDATE_ITEM': return await api(`/api/admin/menu/${a.id}`, 'PATCH', a.patch);
        case 'PUBLISH_ITEMS': return await api('/api/admin/menu', 'POST', a.body);
        case 'DISH_PHOTO': return await api(`/api/admin/menu/${a.id}/photo`, 'POST', { action: a.action });
        // `from` is the status this screen showed, so a double tap can't move an order on twice.
        case 'ADVANCE_ORDER': return await api(`/api/admin/orders/${a.id}/advance`, 'POST', { from: a.from });
        case 'REQUEST_STATUS': return await api(`/api/admin/requests/${a.id}`, 'POST', { status: a.status, ...a.payment });
        case 'SETTLE': return await api(`/api/admin/tables/${a.table}/settle`, 'POST', a.payment);
        case 'SET_MODIFIERS': return await api('/api/admin/settings/modifiers', 'PATCH', { modifiers: a.modifiers });
        case 'SET_TABLE_OCCUPIED': return await api(`/api/admin/tables/${a.table}/occupancy`, 'PATCH', { occupied: a.occupied });
        case 'SET_TABLE_COUNT': return await api('/api/admin/settings/table-count', 'PATCH', { count: a.count });
        case 'TABLET_SETTINGS': return await api('/api/admin/settings/tablets', 'PATCH', a.patch);
        case 'RELEASE_TABLE': return await api(`/api/admin/tables/${a.table}/release`, 'POST', {});
        case 'CREATE_BILL': return await api(`/api/admin/tables/${a.table}/bill`, 'POST', {});
        case 'SET_BILLING': return await api('/api/admin/settings/billing', 'PATCH', a.body);
        case 'HEALTH': return await api('/api/admin/health');
      }
    } catch (e) {
      if (e.status === 401) { toast('Your staff session ended. Please sign in again.', 'warn'); onExpired(); }
      else toast(e.message, 'danger');
      return null;
    }
  }, [toast, onExpired]);
  const { restaurant } = useContext(RestaurantContext);
  useEffect(() => { document.title = `${restaurant} · ${{ kitchen: 'Kitchen', floor: 'Floor' }[VIEW] || 'Dashboard'}`; }, [restaurant]);
  const openRequests = snap ? snap.requests.filter((r) => r.status === 'open').length : 0;
  if (VIEW === 'kitchen') return snap ? <KitchenScreen state={snap} dispatch={dispatch} now={now} online={online} sound={sound} setSound={setSound} /> : <Loading label="Loading tonight's tickets…" />;
  if (VIEW === 'floor') return snap ? <FloorView state={snap} dispatch={dispatch} now={now} online={online} sound={sound} setSound={setSound} onLogout={onLogout} service={service} /> : <Loading label="Loading tables…" />;
  return (
    <>
      <header className="sticky z-50 pt-3 pb-2 gutter" style={{ top: 'env(safe-area-inset-top, 0px)' }}>
        <nav className="max-w-[1400px] mx-auto glass-nav rounded-2xl px-3 sm:px-5 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="mr-auto"><Brand sub="RESTAURANT STAFF" /></div>
          {openRequests > 0 && <span className="flex items-center gap-1.5 text-xs font-semibold text-[#8A2E1C] bg-[#FBEAE6] rounded-full px-2.5 py-1.5"><Icon name="bell" className="w-3.5 h-3.5" />{openRequests} waiting</span>}
          <a href="/kitchen" target="_blank" rel="noopener" className="flex items-center gap-1.5 text-sm text-muted hover:text-ink"><Icon name="kitchen" className="w-4 h-4" />Kitchen screen</a>
          <a href="/floor" target="_blank" rel="noopener" className="flex items-center gap-1.5 text-sm text-muted hover:text-ink"><Icon name="phone" className="w-4 h-4" />Floor view</a>
          <SoundToggle sound={sound} setSound={setSound} />
          <LiveBadge online={online} />
          <LogoutMenu onLogout={onLogout} />
        </nav>
        <ServiceNotice service={service} />
      </header>
      {snap ? <Admin state={snap} dispatch={dispatch} now={now} toast={toast} activeOrders={snap.orders.filter((o) => o.status !== 'served').length} openRequests={openRequests} /> : <Loading label="Loading tonight's service…" />}
    </>
  );
}

function Admin({ state, dispatch, now, toast, activeOrders, openRequests }) {
  const { restaurant } = useContext(RestaurantContext);
  const [tab, setTab] = useState('orders');
  const [bill, setBill] = useState(null);
  const [settling, setSettling] = useState(null); // { table, requestId? }
  const [health, setHealth] = useState(null);
  const checkHealth = useCallback(async () => { const h = await dispatch({ type: 'HEALTH' }); if (h) setHealth(h); }, [dispatch]);
  useEffect(() => { checkHealth(); const id = setInterval(checkHealth, 30000); return () => clearInterval(id); }, [checkHealth]);
  const problems = health ? health.checks.filter((c) => c.status !== 'ok').length : null;
  const printBill = async (table) => { const b = await dispatch({ type: 'CREATE_BILL', table }); if (b) setBill(b); };
  const offCount = state.menu.filter((m) => !m.available).length;
  const blocks = state.security.length;
  const busyTables = state.tables.filter((t) => state.occupancy?.[t]).length;
  const tabs = [['orders', 'Live Orders', activeOrders], ['tables', 'Tables', null], ['menu', 'Menu Control', null], ['ingest', 'Import Menu', null], ['requests', 'Service Requests', openRequests], ['security', 'Security Log', blocks], ['health', 'Health', problems]];
  const kpis = [
    ['Active orders', activeOrders, `${state.orders.filter((o) => o.status === 'kitchen').length} in the kitchen`],
    ['Open requests', openRequests, 'Server calls and bills'],
    ['Tables in use', `${busyTables} / ${state.tables.length}`, `${state.tables.length - busyTables} free · see the Tables tab`],
    ['86’d items', offCount, `${state.menu.length} dishes on the menu`],
    ['Blocked or throttled', blocks, 'Guardrail, schema, rate limit'],
  ];
  return (
    <main className="gutter pb-16">
      {state.meta && state.meta.billingSet === false && (
        <div className="max-w-[1400px] mx-auto mb-3 rounded-xl bg-[#FFF4E5] border border-[#EBC88F] px-4 py-2.5 text-sm text-[#7A4B06] flex flex-wrap items-center justify-between gap-2">
          <span>Bills show no tax until you set your rate.</span>
          <button className="font-semibold underline" onClick={() => setTab('tables')}>Set it in Tables, Tax and bill</button>
        </div>
      )}
      {bill && <BillDialog bill={bill} onClose={() => setBill(null)} />}
      {settling && <SettleDialog {...settling} amount={(state.unpaid || {})[settling.table] || 0} dispatch={dispatch} toast={toast} onClose={() => setSettling(null)} />}
      <div className="max-w-[1400px] mx-auto">
        <section className="mt-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[11px] tracking-[0.3em] text-gold-dark uppercase">Operations · Dinner service</p>
            <h1 className="font-serif text-3xl sm:text-[40px] leading-tight mt-1">{restaurant}</h1>
          </div>
        </section>
        <section className="mt-5 grid grid-cols-2 lg:grid-cols-5 gap-3">
          {kpis.map(([l, v, s]) => (
            <div key={l} className="glass rounded-2xl px-4 py-3">
              <p className="label">{l}</p>
              <p className="font-serif text-3xl tabular-nums mt-1">{v}</p>
              <p className="text-[12px] text-muted">{s}</p>
            </div>
          ))}
        </section>
        <div className="mt-6 overflow-x-auto no-scrollbar border-b border-line">
          <div className="flex gap-6 min-w-max" role="tablist">
            {tabs.map(([id, label, n]) => (
              <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={'pb-3 text-sm flex items-center gap-2 border-b-2 -mb-px transition ' + (tab === id ? 'border-gold text-ink font-semibold' : 'border-transparent text-muted hover:text-ink')}>
                {label}{n ? <span className={'text-[11px] px-1.5 rounded-full tabular-nums ' + (tab === id ? 'bg-gold text-white' : 'bg-sand text-muted')}>{n}</span> : null}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-5">
          {tab === 'orders' && <OrderQueue orders={state.orders} dispatch={dispatch} now={now} undoMs={state.undoMs} />}
          {tab === 'tables' && <TablesView state={state} now={now} dispatch={dispatch} toast={toast} printBill={printBill} onSettle={(table) => setSettling({ table })} />}
          {tab === 'menu' && <MenuControl menu={state.menu} photosPending={state.photosPending} dispatch={dispatch} toast={toast} />}
          {tab === 'ingest' && <Ingestor dispatch={dispatch} toast={toast} menu={state.menu} onDone={() => setTab('menu')} />}
          {tab === 'health' && <HealthView health={health} now={now} onCheck={checkHealth} />}
          {tab === 'requests' && <Requests requests={state.requests} allergenLog={state.allergenLog || []} dispatch={dispatch} now={now} printBill={printBill} onSettle={(r) => setSettling({ table: r.table, requestId: r.id })} />}
          {tab === 'security' && <SecurityLog entries={state.security} now={now} />}
        </div>
      </div>
    </main>
  );
}


ReactDOM.createRoot(document.getElementById('root')).render(<AdminApp />);
