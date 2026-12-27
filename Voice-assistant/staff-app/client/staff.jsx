// The Staff tab (owner only): everyone who signs in, each with their own 6-digit PIN and role, and
// the record of who did what.
import { useState, useEffect, useCallback, api, ago } from '../../client/ui.jsx';
import { ROLE_LABEL } from './money.jsx';

const ROLE_HELP = {
  manager: 'Everything except managing staff: menu, settings, discounts, voids, refunds and reports.',
  waiter: 'Tables, orders, bills and payments, and taking dishes off. Discounts, voids and refunds need a manager’s PIN.',
  kitchen: 'The kitchen screen: moving orders on and taking dishes off.',
  owner: 'Everything, including staff.',
};
const field = 'w-full bg-sand rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-gold/50';

// A new PIN is shown once, here, for the owner to pass on. It isn't stored anywhere it can be read back.
function PinShown({ who, pin, onClose }) {
  return (
    <div className="rounded-xl bg-[#E8F3EC] border border-[#A9D2B8] px-4 py-3 text-sm flex flex-wrap items-center gap-3" role="status">
      <span className="flex-1 min-w-0">{who}’s PIN is <strong className="font-mono text-lg tracking-[0.3em]">{pin}</strong>. Give it to them now: it won’t be shown again.</span>
      <button className="btn-outline py-1 px-3 text-[13px]" onClick={onClose}>Done</button>
    </div>
  );
}

export function StaffView({ toast }) {
  const [list, setList] = useState(null);
  const [shown, setShown] = useState(null); // { who, pin }
  const [form, setForm] = useState({ name: '', role: 'waiter', pin: '' });
  const load = useCallback(() => api('/api/admin/staff').then((d) => setList(d.staff), (e) => toast(e.message, 'danger')), [toast]);
  useEffect(() => { load(); }, [load]);
  const add = async (e) => {
    e.preventDefault();
    try {
      const out = await api('/api/admin/staff', 'POST', { name: form.name.trim(), role: form.role, ...(form.pin ? { pin: form.pin } : {}) });
      setShown({ who: out.staff.name, pin: out.pin });
      setForm({ name: '', role: form.role, pin: '' });
      load();
    } catch (x) { toast(x.message, 'danger'); }
  };
  const change = async (m, patch, done) => {
    try {
      const out = await api(`/api/admin/staff/${m.id}`, 'PATCH', patch);
      if (out.pin) setShown({ who: out.staff.name, pin: out.pin });
      if (done) toast(done);
      load();
    } catch (x) { toast(x.message, 'danger'); }
  };
  return (
    <div className="flex flex-col gap-4">
      {shown && <PinShown {...shown} onClose={() => setShown(null)} />}
      <form onSubmit={add} className="glass rounded-2xl p-4 flex flex-col gap-3">
        <p className="label">Add someone</p>
        <div className="grid sm:grid-cols-[1fr_auto_auto] gap-3 items-end">
          <label className="block"><span className="text-[12px] text-muted block mb-1">Name</span><input value={form.name} maxLength={40} onChange={(e) => setForm({ ...form, name: e.target.value })} className={field} /></label>
          <label className="block"><span className="text-[12px] text-muted block mb-1">Role</span>
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} className={field}>
              {['waiter', 'kitchen', 'manager', 'owner'].map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </select></label>
          <label className="block"><span className="text-[12px] text-muted block mb-1">PIN (blank: make one)</span><input value={form.pin} inputMode="numeric" onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, '').slice(0, 6) })} placeholder="6 digits" className={field + ' w-32'} /></label>
        </div>
        <p className="text-[12px] text-muted">{ROLE_HELP[form.role]}</p>
        <button className="btn-gold self-start py-2 disabled:opacity-40" disabled={!form.name.trim() || (form.pin && form.pin.length !== 6)}>Add</button>
      </form>
      <section className="glass rounded-2xl overflow-x-auto">
        <p className="label px-4 pt-4">Staff</p>
        <p className="text-[12px] text-muted px-4 mt-1">The restaurant PIN from the admin app always signs in as the owner. A new PIN, a new role or switching someone off signs them out at once.</p>
        {!list ? <p className="px-4 py-4 text-sm text-muted">Loading…</p> : !list.length ? <p className="px-4 py-4 text-sm text-muted">No one added yet. Until then, everyone uses the restaurant PIN.</p> : (
          <table className="w-full text-sm min-w-[560px] mt-2">
            <thead><tr className="text-left text-muted text-[11.5px] uppercase tracking-wider"><th className="font-medium px-4 py-2">Name</th><th className="font-medium px-2">Role</th><th className="font-medium px-2">Added</th><th className="font-medium px-4 text-right">Actions</th></tr></thead>
            <tbody className="divide-y divide-line">
              {list.map((m) => (
                <tr key={m.id} className={m.active ? '' : 'opacity-50'}>
                  <td className="px-4 py-2">{m.name}{!m.active && <span className="text-muted"> · switched off</span>}</td>
                  <td className="px-2 py-2">
                    <select aria-label={`${m.name}'s role`} value={m.role} disabled={!m.active} onChange={(e) => change(m, { role: e.target.value }, `${m.name} is now ${ROLE_LABEL[e.target.value].toLowerCase()}.`)} className="bg-transparent">
                      {['waiter', 'kitchen', 'manager', 'owner'].map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                    </select>
                  </td>
                  <td className="px-2 py-2 text-muted whitespace-nowrap">{new Date(m.createdAt).toLocaleDateString()}</td>
                  <td className="px-4 py-2 text-right whitespace-nowrap">
                    <button className="text-gold-dark hover:underline" onClick={() => change(m, { newPin: true })}>{m.active ? 'New PIN' : 'Switch on'}</button>
                    {m.active && <button className="ml-4 text-muted hover:text-[#B5462E]" onClick={() => window.confirm(`Switch ${m.name} off? They are signed out now and their PIN stops working.`) && change(m, { active: false }, `${m.name} switched off.`)}>Switch off</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <ActivityLog toast={toast} />
    </div>
  );
}

const ACTION = {
  sign_in: 'Signed in', sign_out: 'Signed out', payment: 'Took payment', discount: 'Discount', discount_removed: 'Removed discount', void: 'Void', refund: 'Refund',
  day_closed: 'Closed the day', dish_off: 'Took dish off', dish_on: 'Put dish back', dish_changed: 'Changed dish', menu_import: 'Imported menu', settings: 'Changed settings',
  staff_added: 'Added staff', staff_changed: 'Changed staff', staff_new_pin: 'New PIN for', staff_off: 'Switched off', table_released: 'Released table',
};
export function ActivityLog({ toast }) {
  const [list, setList] = useState(null);
  const [only, setOnly] = useState('money');
  useEffect(() => { api('/api/admin/activity').then((d) => setList(d.activity), (e) => toast(e.message, 'danger')); }, [toast]);
  const money = ['payment', 'discount', 'discount_removed', 'void', 'refund', 'day_closed'];
  const shown = (list || []).filter((a) => only === 'all' || money.includes(a.action));
  return (
    <section className="glass rounded-2xl overflow-x-auto">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4">
        <p className="label">Who did what (last 7 days)</p>
        <div className="inline-flex bg-sand rounded-full p-0.5 text-[12px]">
          {[['money', 'Money'], ['all', 'Everything']].map(([k, l]) => <button key={k} onClick={() => setOnly(k)} aria-pressed={only === k} className={'px-3 py-1 rounded-full ' + (only === k ? 'bg-white shadow font-semibold' : 'text-muted')}>{l}</button>)}
        </div>
      </div>
      {!list ? <p className="px-4 py-4 text-sm text-muted">Loading…</p> : !shown.length ? <p className="px-4 py-4 text-sm text-muted">Nothing yet.</p> : (
        <table className="w-full text-sm min-w-[560px] mt-2">
          <tbody className="divide-y divide-line">
            {shown.map((a) => (
              <tr key={a.id}>
                <td className="px-4 py-2 text-muted whitespace-nowrap" title={new Date(a.at).toLocaleString()}>{ago(Date.now() - a.at)}</td>
                <td className="px-2 py-2 whitespace-nowrap">{a.by}</td>
                <td className="px-2 py-2 whitespace-nowrap">{ACTION[a.action] || a.action}</td>
                <td className="px-4 py-2 text-muted">{a.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
