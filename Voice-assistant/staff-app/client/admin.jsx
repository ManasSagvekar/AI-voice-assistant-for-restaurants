// The staff app's entry: sign-in, connecting this computer to its restaurant, and the dashboard shell.
// One app serves three views: /restaurant (dashboard), /kitchen and /floor. Each tab lives in its own
// file: tables.jsx, menu.jsx, ingest.jsx and service.jsx, with shared pieces in common.jsx.
import { useState, useEffect, useCallback, Icon, Toasts, api, useLive, useToasts, Brand, LiveBadge, Loading, useContext, RestaurantContext, useRestaurant, ServicePaused, serviceChanged } from '../../client/ui.jsx';
import { VIEW, useAlerts, SoundToggle, ServiceNotice, LeaveRestaurant, LogoutMenu } from './common.jsx';
import { TablesView, SettleDialog, BillDialog } from './tables.jsx';
import { MeContext, ROLE_LABEL, ApprovalDialog, VoidDialog, TicketDialog, FailedPrints } from './money.jsx';
import { StaffView } from './staff.jsx';
import { ReportView } from './reports.jsx';
import { SettingsView } from './settings.jsx';
import { MenuControl } from './menu.jsx';
import { Ingestor } from './ingest.jsx';
import { OrderQueue, Requests, HealthView, SecurityLog, KitchenScreen, FloorView } from './service.jsx';

function AdminApp() {
  const cfg = useRestaurant();
  const [auth, setAuth] = useState('checking'); // checking | out | in
  const [me, setMe] = useState(null); // { staff: { id, name, role }, can: [...] }
  const [toasts, toast] = useToasts();
  const signedIn = useCallback((d) => { setMe(d); setAuth('in'); }, []);
  useEffect(() => { api('/api/admin/me').then(signedIn, () => setAuth('out')); }, [signedIn]);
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
          : auth === 'in' && me ? <MeContext.Provider value={{ staff: me.staff, can: (p) => me.can.includes(p) }}><Dashboard toast={toast} onLogout={logout} onExpired={() => setAuth('out')} service={cfg.service} /></MeContext.Provider>
          : auth === 'out' ? <Login onIn={signedIn} licensed={cfg.service.state !== 'standalone'} /> : <Loading label="Checking your staff session…" />}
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
    try { onIn(await api('/api/admin/login', 'POST', { pin })); } catch (x) { setErr(x.message); setPin(''); }
    setBusy(false);
  };
  const { restaurant } = useContext(RestaurantContext);
  return (
    <main className="gutter min-h-[100vh] flex flex-col items-center justify-center">
      <form onSubmit={submit} className="w-full max-w-sm glass rounded-3xl p-8">
        <Brand sub="RESTAURANT STAFF" />
        <h1 className="font-serif text-3xl mt-8">Staff sign in</h1>
        <p className="text-sm text-muted mt-1">Enter your {licensed ? '6-digit ' : ''}PIN. The owner can give everyone their own in the Staff tab.</p>
        <label htmlFor="staff-pin" className="label block mt-6 mb-2">Your PIN</label>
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

// Each action is one request. A 403 that asks for a manager's PIN opens the approval box, and the
// same request is sent again with the PIN typed there.
const ROUTES = {
  TOGGLE_86: (a) => [`/api/admin/menu/${a.id}`, 'PATCH', { available: !a.available }],
  UPDATE_ITEM: (a) => [`/api/admin/menu/${a.id}`, 'PATCH', a.patch],
  PUBLISH_ITEMS: (a) => ['/api/admin/menu', 'POST', a.body],
  DISH_PHOTO: (a) => [`/api/admin/menu/${a.id}/photo`, 'POST', { action: a.action }],
  // `from` is the status this screen showed, so a double tap can't move an order on twice.
  ADVANCE_ORDER: (a) => [`/api/admin/orders/${a.id}/advance`, 'POST', { from: a.from }],
  REQUEST_STATUS: (a) => [`/api/admin/requests/${a.id}`, 'POST', { status: a.status, ...a.payment }],
  SETTLE: (a) => [`/api/admin/tables/${a.table}/settle`, 'POST', a.payment],
  SET_MODIFIERS: (a) => ['/api/admin/settings/modifiers', 'PATCH', { modifiers: a.modifiers }],
  SET_TABLE_OCCUPIED: (a) => [`/api/admin/tables/${a.table}/occupancy`, 'PATCH', { occupied: a.occupied }],
  SET_TABLE_COUNT: (a) => ['/api/admin/settings/table-count', 'PATCH', { count: a.count }],
  TABLET_SETTINGS: (a) => ['/api/admin/settings/tablets', 'PATCH', a.patch],
  RELEASE_TABLE: (a) => [`/api/admin/tables/${a.table}/release`, 'POST', {}],
  CREATE_BILL: (a) => [`/api/admin/tables/${a.table}/bill`, 'POST', { print: !!a.print }],
  REPRINT_BILL: (a) => [`/api/admin/bills/${encodeURIComponent(a.invoice)}`, 'GET'],
  PRINT_BILL: (a) => [`/api/admin/bills/${encodeURIComponent(a.invoice)}/print`, 'POST', {}],
  SET_BILLING: (a) => ['/api/admin/settings/billing', 'PATCH', a.body],
  SET_PRINTERS: (a) => ['/api/admin/settings/printers', 'PATCH', a.body],
  TEST_PRINTER: (a) => ['/api/admin/printers/test', 'POST', { which: a.which }],
  DISMISS_PRINT: (a) => [`/api/admin/printers/failed/${a.id}/dismiss`, 'POST', {}],
  PRINT_TICKET: (a) => [`/api/admin/orders/${a.id}/ticket`, 'POST', {}],
  DISCOUNT: (a) => [`/api/admin/tables/${a.table}/discount`, 'POST', a.body],
  VOID: (a) => [`/api/admin/orders/${a.id}/void`, 'POST', a.body],
  REFUND: (a) => [`/api/admin/payments/${a.id}/refund`, 'POST', a.body],
  CLOSE_DAY: (a) => ['/api/admin/report/close', 'POST', a.body],
  PRINT_REPORT: (a) => ['/api/admin/report/print', 'POST', a.body],
  HEALTH: () => ['/api/admin/health', 'GET'],
};

function Dashboard({ toast, onLogout, onExpired, service }) {
  const { snap, online, now } = useLive('/api/admin/events');
  const me = useContext(MeContext);
  const view = me.staff.role === 'kitchen' ? 'kitchen' : VIEW;
  const [sound, setSound] = useAlerts(snap, { requests: view !== 'kitchen', orders: view === 'kitchen' });
  const [approval, setApproval] = useState(null); // { message, resolve }
  const askApproval = useCallback((message) => new Promise((resolve) => setApproval({ message, resolve })), []);
  const dispatch = useCallback(async (a) => {
    const [path, method, body] = ROUTES[a.type](a);
    try {
      return await api(path, method, body);
    } catch (e) {
      if (e.status === 403 && /manager.s PIN/.test(e.message) && body) {
        const approverPin = await askApproval();
        if (!approverPin) return null;
        try { return await api(path, method, { ...body, approverPin }); } catch (e2) { toast(e2.message, 'danger'); return null; }
      }
      if (e.status === 401) { toast('Your staff session ended. Please sign in again.', 'warn'); onExpired(); }
      else toast(e.message, 'danger');
      return null;
    }
  }, [toast, onExpired, askApproval]);
  const { restaurant } = useContext(RestaurantContext);
  useEffect(() => { document.title = `${restaurant} · ${{ kitchen: 'Kitchen', floor: 'Floor' }[view] || 'Dashboard'}`; }, [restaurant, view]);
  const openRequests = snap ? snap.requests.filter((r) => r.status === 'open').length : 0;
  const approvalBox = approval && <ApprovalDialog message={approval.message} onDone={(pin) => { approval.resolve(pin); setApproval(null); }} />;
  if (view === 'kitchen') return <>{approvalBox}{snap ? <KitchenScreen state={snap} dispatch={dispatch} now={now} online={online} sound={sound} setSound={setSound} onLogout={me.staff.role === 'kitchen' ? onLogout : null} /> : <Loading label="Loading tonight's tickets…" />}</>;
  if (view === 'floor') return <>{approvalBox}{snap ? <FloorView state={snap} dispatch={dispatch} now={now} online={online} sound={sound} setSound={setSound} onLogout={onLogout} service={service} toast={toast} /> : <Loading label="Loading tables…" />}</>;
  return (
    <>
      {approvalBox}
      <header className="sticky z-50 pt-3 pb-2 gutter" style={{ top: 'env(safe-area-inset-top, 0px)' }}>
        <nav className="max-w-[1400px] mx-auto glass-nav rounded-2xl px-3 sm:px-5 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="mr-auto"><Brand sub="RESTAURANT STAFF" /></div>
          {openRequests > 0 && <span className="flex items-center gap-1.5 text-xs font-semibold text-[#8A2E1C] bg-[#FBEAE6] rounded-full px-2.5 py-1.5"><Icon name="bell" className="w-3.5 h-3.5" />{openRequests} waiting</span>}
          <a href="/kitchen" target="_blank" rel="noopener" className="flex items-center gap-1.5 text-sm text-muted hover:text-ink"><Icon name="kitchen" className="w-4 h-4" />Kitchen screen</a>
          <a href="/floor" target="_blank" rel="noopener" className="flex items-center gap-1.5 text-sm text-muted hover:text-ink"><Icon name="phone" className="w-4 h-4" />Floor view</a>
          <SoundToggle sound={sound} setSound={setSound} />
          <LiveBadge online={online} />
          <span className="text-sm whitespace-nowrap" title="Signed in">{me.staff.name}{me.staff.name !== ROLE_LABEL[me.staff.role] && <span className="text-muted"> · {ROLE_LABEL[me.staff.role]}</span>}</span>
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
  const me = useContext(MeContext);
  const [tab, setTab] = useState('orders');
  const [bill, setBill] = useState(null);
  const [ticket, setTicket] = useState(null);
  const [voiding, setVoiding] = useState(null);
  const [settling, setSettling] = useState(null); // { table, requestId? }
  const [health, setHealth] = useState(null);
  const canHealth = me.can('security');
  const checkHealth = useCallback(async () => { if (!canHealth) return; const h = await dispatch({ type: 'HEALTH' }); if (h) setHealth(h); }, [dispatch, canHealth]);
  useEffect(() => { checkHealth(); const id = setInterval(checkHealth, 30000); return () => clearInterval(id); }, [checkHealth]);
  const hasPrinter = !!(state.printerSettings && (state.printerSettings.kitchen || state.printerSettings.bill));
  const reprint = async (invoice) => { const b = await dispatch({ type: 'REPRINT_BILL', invoice }); if (b) setBill(b); };
  const toPrinter = async (b) => { if (await dispatch({ type: 'PRINT_BILL', invoice: b.invoice })) toast('Sent to the printer.'); };
  const printTicket = async (o) => {
    if (state.printerSettings && state.printerSettings.kitchen) { if (await dispatch({ type: 'PRINT_TICKET', id: o.id })) toast(`Ticket for ${o.id} sent to the kitchen printer.`); } else setTicket(o);
  };
  const problems = health ? health.checks.filter((c) => c.status !== 'ok').length : null;
  const printBill = async (table) => { const b = await dispatch({ type: 'CREATE_BILL', table }); if (b) setBill(b); };
  const offCount = state.menu.filter((m) => !m.available).length;
  const blocks = state.security.length;
  const busyTables = state.tables.filter((t) => state.occupancy?.[t]).length;
  const tabs = [['orders', 'Live Orders', activeOrders, 'orders'], ['tables', 'Tables', null, 'tables'], ['requests', 'Service Requests', openRequests, 'tables'], ['reports', 'Reports', null, 'reports'], ['menu', 'Menu Control', null, 'menu'], ['ingest', 'Import Menu', null, 'menu'],
    ['staff', 'Staff', null, 'staff'], ['settings', 'Settings', null, 'settings'], ['security', 'Security Log', blocks, 'security'], ['health', 'Health', problems, 'security']].filter((t) => me.can(t[3]));
  const kpis = [
    ['Active orders', activeOrders, `${state.orders.filter((o) => o.status === 'kitchen').length} in the kitchen`],
    ['Open requests', openRequests, 'Server calls and bills'],
    ['Tables in use', `${busyTables} / ${state.tables.length}`, `${state.tables.length - busyTables} free · see the Tables tab`],
    ['86’d items', offCount, `${state.menu.length} dishes on the menu`],
    ['Blocked or throttled', blocks, 'Guardrail, schema, rate limit'],
  ];
  return (
    <main className="gutter pb-16">
      <FailedPrints printers={state.printers} orders={state.orders} dispatch={dispatch} onPrintHere={(f, order) => (order ? setTicket(order) : reprint(f.ref))} />
      {ticket && <TicketDialog order={ticket} onClose={() => setTicket(null)} />}
      {voiding && <VoidDialog order={voiding} dispatch={dispatch} toast={toast} onClose={() => setVoiding(null)} />}
      {state.meta && state.meta.billingSet === false && me.can('settings') && (
        <div className="max-w-[1400px] mx-auto mb-3 rounded-xl bg-[#FFF4E5] border border-[#EBC88F] px-4 py-2.5 text-sm text-[#7A4B06] flex flex-wrap items-center justify-between gap-2">
          <span>Bills show no tax until you set your rate.</span>
          <button className="font-semibold underline" onClick={() => setTab('settings')}>Set it in Settings, Tax and bill</button>
        </div>
      )}
      {bill && <BillDialog bill={bill} onClose={() => setBill(null)} onPrinter={hasPrinter ? toPrinter : null} />}
      {settling && <SettleDialog {...settling} amount={(state.unpaid || {})[settling.table] || 0} discount={(state.discounts || {})[settling.table]} printers={state.printerSettings} dispatch={dispatch} toast={toast} onClose={() => setSettling(null)} />}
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
          {tab === 'orders' && <OrderQueue orders={state.orders} dispatch={dispatch} now={now} undoMs={state.undoMs} onVoid={setVoiding} onTicket={printTicket} />}
          {tab === 'reports' && <ReportView state={state} dispatch={dispatch} toast={toast} onReprint={reprint} />}
          {tab === 'staff' && <StaffView toast={toast} />}
          {tab === 'settings' && <SettingsView state={state} dispatch={dispatch} toast={toast} />}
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
