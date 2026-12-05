// Pieces every staff view shares: which view this is, saved preferences, alert sounds and the service notice.
import { useState, useEffect, useRef, Icon, chime, api, serviceChanged, useContext, RestaurantContext } from '../../client/ui.jsx';

// The same staff app serves three views: /restaurant (dashboard), /kitchen and /floor.
export const VIEW = /^\/kitchen/.test(location.pathname) ? 'kitchen' : /^\/floor/.test(location.pathname) ? 'floor' : 'dashboard';
export const readPref = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } };
export const savePref = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } };

// Plays a tone (and buzzes a phone) when a new table request, or on the kitchen screen a new order, arrives.
export function useAlerts(snap, { requests = true, orders = false } = {}) {
  const [sound, setSound] = useState(() => readPref('flv.sound', true));
  const seen = useRef(null);
  useEffect(() => { savePref('flv.sound', sound); }, [sound]);
  useEffect(() => {
    if (!snap) return;
    const ids = new Set([...snap.requests.filter((r) => r.status === 'open').map((r) => r.id), ...snap.orders.map((o) => o.id)]);
    if (seen.current) {
      const newReq = requests && snap.requests.some((r) => r.status === 'open' && !seen.current.has(r.id));
      const newOrder = orders && snap.orders.some((o) => o.status === 'received' && !seen.current.has(o.id));
      if ((newReq || newOrder) && sound) {
        chime(newOrder ? 'order' : 'request');
        try { navigator.vibrate && navigator.vibrate([180, 80, 180]); } catch (e) { /* not a phone */ }
      }
    }
    seen.current = ids;
  }, [snap, sound, requests, orders]);
  return [sound, setSound];
}
export const SoundToggle = ({ sound, setSound }) => (
  <button onClick={() => { setSound((s) => !s); if (!sound) chime('request'); }} className="flex items-center gap-1.5 text-sm text-muted hover:text-ink" aria-pressed={sound} title="Alert sounds for new requests">
    <Icon name={sound ? 'volume' : 'mute'} className="w-4 h-4" />{sound ? 'Sound on' : 'Sound off'}
  </button>
);

// Service notices that matter to staff during service: running offline, and voice usage limits.
export function ServiceNotice({ service }) {
  if (!service) return null;
  const notes = [];
  if (service.offline) notes.push(['warn', "This computer can't reach the licence server. Service continues as normal until your plan's end date; check the internet connection when you can."]);
  if (service.usage === 'throttled') notes.push(['danger', 'Voice usage has reached your plan limit for now. Voice replies are slowed down until the limit resets; ordering by touch and this dashboard work as normal. Ask your provider about a higher limit.']);
  else if (service.usage === 'warn') notes.push(['warn', "Voice usage is over 80% of your plan's limit for this period."]);
  if (!notes.length) return null;
  return (
    <div className="max-w-[1400px] mx-auto mt-2 flex flex-col gap-2">
      {notes.map(([tone, text]) => <p key={text} role="status" className={'rounded-xl px-4 py-2.5 text-sm border ' + (tone === 'danger' ? 'bg-[#FBEAE6] border-[#E6B4A8] text-[#8A2E1C]' : 'bg-[#FFF4E5] border-[#EBC88F] text-[#7A4B06]')}>{text}</p>)}
    </div>
  );
}

// How long a table has been seated (since its first unpaid order) and its longest open request.
export function tableTimes(state, t, now) {
  const unpaid = state.orders.filter((o) => o.table === t && !o.paid);
  const reqs = state.requests.filter((r) => r.table === t && r.status === 'open');
  return {
    seatedFor: unpaid.length ? now - Math.min(...unpaid.map((o) => o.createdAt)) : null,
    waitingFor: reqs.length ? now - Math.min(...reqs.map((r) => r.at)) : null,
    reqs,
  };
}

// Signs this computer out of its restaurant so another restaurant can connect. Without a staff session
// it asks for the restaurant's username and password; its menu and orders stay saved on this computer.
export function LeaveRestaurant({ restaurant, startOpen = false, onCancel }) {
  const [open, setOpen] = useState(startOpen);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (!open) return <button type="button" onClick={() => setOpen(true)} className="text-[13px] text-gold-dark hover:underline mt-4">Not {restaurant}? Log out of this restaurant</button>;
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try { await api('/api/admin/disconnect', 'POST', { username: username.trim(), password }); serviceChanged(); } catch (x) { setErr(x.message); setPassword(''); setBusy(false); }
  };
  const field = 'w-full bg-sand rounded-xl px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-gold/50';
  return (
    <form onSubmit={submit} className="glass rounded-3xl p-6 mt-4 text-left">
      <h2 className="font-serif text-xl">Log out of {restaurant}</h2>
      <p className="text-[13px] text-muted mt-1">Enter {restaurant}'s username and password. Afterwards you can connect another restaurant; {restaurant}'s menu and orders stay saved on this computer.</p>
      <label htmlFor="leave-user" className="label block mt-4 mb-1.5">Restaurant username</label>
      <input id="leave-user" autoComplete="username" autoFocus value={username} onChange={(e) => setUsername(e.target.value.slice(0, 64))} className={field} />
      <label htmlFor="leave-pass" className="label block mt-3 mb-1.5">Password</label>
      <input id="leave-pass" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value.slice(0, 200))} className={field} />
      {err && <p className="text-sm text-[#B5462E] mt-2" role="alert">{err}</p>}
      <div className="flex gap-2 mt-4">
        <button type="button" onClick={() => { setOpen(false); setErr(''); onCancel?.(); }} className="flex-1 rounded-full px-4 py-2.5 text-sm bg-sand">Cancel</button>
        <button disabled={!username.trim() || !password || busy} className="btn-gold flex-1 justify-center disabled:bg-[#CFC6B8]">{busy ? 'Logging out…' : 'Log out'}</button>
      </div>
    </form>
  );
}

// The Log out button in the dashboard and floor view headers. It offers the two ways out:
// - Lock: ends this staff session; the restaurant stays connected and the next person signs in with the PIN.
// - Log out of the restaurant: signs this computer out of its restaurant account (with the restaurant's
//   username and password) so another restaurant can connect. Its menu and orders stay saved here.
// A standalone server has no restaurant account, so there the button just locks.
export function LogoutMenu({ onLogout, compact = false }) {
  const { restaurant, service } = useContext(RestaurantContext);
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const box = useRef(null);
  const linked = service.state !== 'standalone';
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!box.current || !box.current.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  const item = 'w-full text-left px-3 py-2.5 rounded-xl hover:bg-sand flex gap-3 items-start';
  return (
    <div ref={box} className="relative">
      <button onClick={() => (linked ? setOpen((o) => !o) : onLogout())} aria-haspopup={linked ? 'menu' : undefined} aria-expanded={linked ? open : undefined}
        className={'btn-outline flex items-center gap-1.5 whitespace-nowrap shrink-0 ' + (compact ? 'px-3 py-1.5 text-[13px]' : 'px-3.5 py-1.5 text-sm')}>
        <Icon name="logout" className="w-4 h-4" />Log out
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full mt-2 z-[70] w-[min(300px,calc(100vw-32px))] glass-strong rounded-2xl p-1.5 shadow-xl">
          <button role="menuitem" className={item} onClick={() => { setOpen(false); onLogout(); }}>
            <Icon name="lock" className="w-4 h-4 mt-0.5 text-gold-dark shrink-0" />
            <span><span className="block text-sm font-semibold">Lock dashboard</span><span className="block text-[12px] text-muted">Staff sign in again with the PIN. {restaurant} stays connected.</span></span>
          </button>
          <button role="menuitem" className={item} onClick={() => { setOpen(false); setLeaving(true); }}>
            <Icon name="link" className="w-4 h-4 mt-0.5 text-gold-dark shrink-0" />
            <span><span className="block text-sm font-semibold">Log out of {restaurant}</span><span className="block text-[12px] text-muted">To switch to another restaurant. Needs {restaurant}'s username and password.</span></span>
          </button>
        </div>
      )}
      {leaving && <div className="fixed inset-0 z-[80] bg-black/40 grid place-items-center p-4" onClick={() => setLeaving(false)}><div className="w-full max-w-md" onClick={(e) => e.stopPropagation()}><LeaveRestaurant restaurant={restaurant} startOpen onCancel={() => setLeaving(false)} /></div></div>}
    </div>
  );
}
