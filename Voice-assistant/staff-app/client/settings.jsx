// The Settings tab (owner and managers): tables, tablets, tax and bill, extras, and receipt printers.
import { useState, useEffect } from '../../client/ui.jsx';
import { TableCountControl, TabletSettings, BillingCard, ModifiersCard } from './tables.jsx';

export function SettingsView({ state, dispatch, toast }) {
  return (
    <div className="grid lg:grid-cols-2 gap-4 items-start">
      <TableCountControl count={state.tables.length} dispatch={dispatch} toast={toast} />
      <TabletSettings settings={state.settings} dispatch={dispatch} toast={toast} />
      <div className="lg:col-span-2"><PrintersCard settings={state.printerSettings} status={state.printers} dispatch={dispatch} toast={toast} /></div>
      <div className="lg:col-span-2"><BillingCard meta={state.meta} dispatch={dispatch} toast={toast} /></div>
      <div className="lg:col-span-2"><ModifiersCard meta={state.meta} dispatch={dispatch} toast={toast} /></div>
    </div>
  );
}

const field = 'w-full bg-sand rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-gold/50';
const asForm = (p) => ({ host: p ? p.host : '', port: p ? String(p.port) : '9100', width: p ? String(p.width) : '48' });
function StatusDot({ s }) {
  if (!s) return null;
  const [color, text] = s.ok === null ? ['bg-[#CFC6B8]', 'Not used yet'] : s.ok ? ['bg-veg', 'Printing'] : ['bg-[#B5462E]', `Not printing: ${s.error}`];
  return <span className="flex items-center gap-1.5 text-[12px] text-muted"><span className={`w-2 h-2 rounded-full ${color}`} />{text}</span>;
}

// Network receipt printers. Kitchen tickets print by themselves as orders arrive; bills print when
// staff press the printer button, and receipts after payment if switched on.
export function PrintersCard({ settings, status, dispatch, toast }) {
  const [form, setForm] = useState(() => ({ kitchen: asForm(settings.kitchen), bill: asForm(settings.bill), autoKitchen: settings.autoKitchen, autoReceipt: settings.autoReceipt }));
  useEffect(() => setForm({ kitchen: asForm(settings.kitchen), bill: asForm(settings.bill), autoKitchen: settings.autoKitchen, autoReceipt: settings.autoReceipt }), [JSON.stringify(settings)]); // eslint-disable-line react-hooks/exhaustive-deps
  const up = (which, patch) => setForm((f) => ({ ...f, [which]: { ...f[which], ...patch } }));
  const save = async (e) => {
    e.preventDefault();
    const one = (p) => (p.host.trim() ? { host: p.host.trim(), port: Number(p.port) || 9100, width: Number(p.width) } : null);
    if (await dispatch({ type: 'SET_PRINTERS', body: { kitchen: one(form.kitchen), bill: one(form.bill), autoKitchen: form.autoKitchen, autoReceipt: form.autoReceipt } })) toast('Printers saved.');
  };
  const printer = (which, label, hint) => (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2"><span className="text-sm font-semibold">{label}</span><StatusDot s={status && status[which]} /></div>
      <div className="grid grid-cols-[1fr_5rem_6rem] gap-2">
        <label className="block"><span className="text-[12px] text-muted block mb-1">Address</span><input value={form[which].host} onChange={(e) => up(which, { host: e.target.value })} placeholder="192.168.1.50" className={field} /></label>
        <label className="block"><span className="text-[12px] text-muted block mb-1">Port</span><input value={form[which].port} inputMode="numeric" onChange={(e) => up(which, { port: e.target.value.replace(/\D/g, '') })} className={field} /></label>
        <label className="block"><span className="text-[12px] text-muted block mb-1">Paper</span>
          <select value={form[which].width} onChange={(e) => up(which, { width: e.target.value })} className={field}><option value="48">80 mm</option><option value="42">80 mm (small font)</option><option value="32">58 mm</option></select></label>
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-[12px] text-muted">{hint}</p>
        {settings[which] && <button type="button" className="text-[13px] text-gold-dark hover:underline whitespace-nowrap" onClick={async () => { if (await dispatch({ type: 'TEST_PRINTER', which })) toast('Test page sent.'); }}>Print a test page</button>}
      </div>
    </div>
  );
  return (
    <form onSubmit={save} className="glass rounded-2xl p-4 flex flex-col gap-4">
      <div>
        <p className="label">Receipt printers</p>
        <p className="text-[12px] text-muted mt-1">Thermal printers on the restaurant’s network (most take port 9100). The address is on the printer’s self-test slip: hold the feed button while switching it on. Leave both empty to print from the browser instead.</p>
      </div>
      <div className="grid md:grid-cols-2 gap-6">
        {printer('kitchen', 'Kitchen printer', 'Kitchen tickets and void slips.')}
        {printer('bill', 'Bill printer', 'Bills, receipts and reports. Empty: they go to the kitchen printer.')}
      </div>
      <label className="flex items-center gap-2 text-sm cursor-pointer"><input type="checkbox" className="w-4 h-4 accent-[#2E7D4F]" checked={form.autoKitchen} onChange={() => setForm({ ...form, autoKitchen: !form.autoKitchen })} />Print a kitchen ticket as soon as an order comes in</label>
      <label className="flex items-center gap-2 text-sm cursor-pointer"><input type="checkbox" className="w-4 h-4 accent-[#2E7D4F]" checked={form.autoReceipt} onChange={() => setForm({ ...form, autoReceipt: !form.autoReceipt })} />Print a receipt each time a table pays</label>
      <button className="btn-gold self-start py-2">Save</button>
    </form>
  );
}
