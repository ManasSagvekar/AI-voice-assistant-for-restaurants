// Menu Control: prices, sizes, tags, allergens and photos for each dish.
import { fmt, CURRENCIES, currency, hasSizes, menuCategories, catLabel, ALLERGENS, ALLERGEN_KEYS } from '../../shared/engine.js';
import { useState, useEffect, Icon, DishImage, Switch } from '../../client/ui.jsx';

export function PriceInput({ item, dispatch, toast }) {
  const [v, setV] = useState(item.price.toFixed(2));
  useEffect(() => setV(item.price.toFixed(2)), [item.price]);
  if (hasSizes(item)) return <span className="text-[13px] text-muted whitespace-nowrap" title="Change these in Details">{item.sizes.length} sizes, from {fmt(item.price)}</span>;
  const commit = () => {
    const n = Math.round(parseFloat(v) * 100) / 100;
    if (!isFinite(n) || n < 0.5 || n > 100000) { toast(`Enter a price between ${fmt(0.5)} and ${fmt(100000)}.`, 'danger'); setV(item.price.toFixed(2)); return; }
    if (n !== item.price) dispatch({ type: 'UPDATE_ITEM', id: item.id, patch: { price: n } }).then((ok) => ok ? toast(`${item.name} now ${fmt(n)} on all tablets.`) : setV(item.price.toFixed(2)));
  };
  return (
    <div className="flex items-center bg-sand rounded-lg pl-2 w-[92px]">
      <span className="text-muted text-[12px]">{CURRENCIES[currency()].trim()}</span>
      <input id={`price-${item.id}`} aria-label={`Price of ${item.name}`} value={v} onChange={(e) => setV(e.target.value.replace(/[^0-9.]/g, ''))} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        className="w-full bg-transparent px-1 py-1.5 text-sm tabular-nums" inputMode="decimal" />
    </div>
  );
}

export function TagEditor({ item, dispatch }) {
  const set = (patch) => dispatch({ type: 'UPDATE_ITEM', id: item.id, patch });
  const tg = (on, label, fn) => <button onClick={fn} aria-pressed={on} className={'mini-chip ' + (on ? 'mini-chip-on' : '')}>{label}</button>;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {tg(item.diet === 'veg', 'Veg', () => set({ diet: 'veg' }))}
      {tg(item.diet === 'nonveg', 'Non-Veg', () => set({ diet: 'nonveg', vegan: false }))}
      {tg(item.vegan, 'Vegan', () => set({ vegan: !item.vegan, diet: 'veg' }))}
      {tg(!!item.jain, 'Jain', () => set({ jain: !item.jain }))}
      {tg(!!item.halal, 'Halal', () => set({ halal: !item.halal }))}
      {tg(item.gf, 'GF', () => set({ gf: !item.gf }))}
      {tg(!!item.chefSpecial, 'Chef Special', () => set({ chefSpecial: !item.chefSpecial }))}
      <label className="sr-only" htmlFor={`spice-${item.id}`}>Spice level</label>
      <select id={`spice-${item.id}`} value={item.spicy} onChange={(e) => set({ spicy: +e.target.value })} className="mini-chip pr-1 bg-white">
        {[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n ? `Spicy ${n}` : 'Not spicy'}</option>)}
      </select>
    </div>
  );
}

// Allergens (and the kitchen's confirmation), the dish to suggest alongside, and Hindi/Marathi names.
export function DishDetails({ item, menu, dispatch, toast }) {
  const set = (patch, msg) => dispatch({ type: 'UPDATE_ITEM', id: item.id, patch }).then((ok) => ok && msg && toast(msg));
  const [names, setNames] = useState({ nameHi: item.nameHi || '', nameMr: item.nameMr || '' });
  useEffect(() => setNames({ nameHi: item.nameHi || '', nameMr: item.nameMr || '' }), [item.nameHi, item.nameMr]);
  const toggle = (a) => set({ allergens: item.allergens.includes(a) ? item.allergens.filter((x) => x !== a) : [...item.allergens, a], allergensChecked: false });
  return (
    <div className="grid lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-5 py-3">
      <div>
        <p className="label mb-2">Allergens in {item.name}</p>
        <div className="flex flex-wrap gap-1.5">
          {ALLERGEN_KEYS.map((a) => <button key={a} onClick={() => toggle(a)} aria-pressed={item.allergens.includes(a)} className={'mini-chip ' + (item.allergens.includes(a) ? 'mini-chip-on' : '')}>{ALLERGENS[a].label}</button>)}
        </div>
        <label className="mt-3 flex items-start gap-2.5 text-sm cursor-pointer">
          <input type="checkbox" className="mt-0.5 w-4 h-4 accent-veg" checked={!!item.allergensChecked}
            onChange={() => set({ allergensChecked: !item.allergensChecked }, item.allergensChecked ? `${item.name}: allergy questions now go to staff.` : `${item.name}: the assistant can now answer allergy questions from this list.`)} />
          <span><strong>The kitchen has checked this list.</strong> <span className="text-muted">Until it's ticked, the assistant won't answer allergy questions about this dish and calls a server instead. Changing the list clears the tick.</span></span>
        </label>
      </div>
      <div className="flex flex-col gap-3">
        <DishPhoto item={item} dispatch={dispatch} toast={toast} />
        <DishSizes item={item} dispatch={dispatch} toast={toast} />
        <label className="block">
          <span className="label block mb-1">Suggest with this dish</span>
          <select value={item.pairWith || ''} onChange={(e) => set({ pairWith: e.target.value || null }, e.target.value ? 'The assistant will suggest it once per order.' : 'No pairing suggested.')} className="w-full bg-sand rounded-lg px-2 py-1.5 text-sm">
            <option value="">No suggestion</option>
            {menu.filter((m) => m.id !== item.id).map((m) => <option key={m.id} value={m.id}>{m.name} · {fmt(m.price)}</option>)}
          </select>
        </label>
        {[['nameHi', 'Name in Hindi'], ['nameMr', 'Name in Marathi']].map(([k, label]) => (
          <label key={k} className="block">
            <span className="label block mb-1">{label}</span>
            <input value={names[k]} onChange={(e) => setNames((n) => ({ ...n, [k]: e.target.value.slice(0, 80) }))} onBlur={() => names[k] !== (item[k] || '') && set({ [k]: names[k] }, 'Saved.')}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} placeholder={item.name} lang={k === 'nameHi' ? 'hi' : 'mr'} className="w-full bg-sand rounded-lg px-2 py-1.5 text-sm focus:ring-2 focus:ring-gold/50" />
          </label>
        ))}
      </div>
    </div>
  );
}

// Rows of size name and price, for the menu editor and the menu import.
export function SizeRows({ sizes, onChange }) {
  const sym = CURRENCIES[currency()].trim();
  const set = (i, patch) => onChange(sizes.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <div className="flex flex-col gap-1.5">
      {sizes.map((s, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <input aria-label="Size name" value={s.label} maxLength={24} placeholder="Half" onChange={(e) => set(i, { label: e.target.value })} className="cell w-[110px] bg-sand rounded-lg px-2 py-1 text-sm" />
          <span className="text-[12px] text-muted">{sym}</span>
          <input aria-label={`Price of ${s.label || 'this size'}`} value={s.price} inputMode="decimal" onChange={(e) => set(i, { price: e.target.value.replace(/[^0-9.]/g, '') })} className="cell w-[72px] bg-sand rounded-lg px-2 py-1 text-sm tabular-nums" />
          <button type="button" aria-label={`Remove ${s.label || 'this size'}`} onClick={() => onChange(sizes.filter((_, j) => j !== i))} className="text-muted hover:text-danger"><Icon name="x" className="w-3.5 h-3.5" /></button>
        </div>
      ))}
      {sizes.length < 6 && <button type="button" onClick={() => onChange([...sizes, { label: '', price: '' }])} className="text-[13px] text-gold-dark hover:underline self-start">Add a size</button>}
    </div>
  );
}
export const sizesReady = (sizes) => sizes.length >= 2 && sizes.every((s) => s.label.trim() && Number(s.price) >= 0.5 && Number(s.price) <= 100000)
  && new Set(sizes.map((s) => s.label.trim().toLowerCase())).size === sizes.length;
export const cleanSizes = (sizes) => sizes.map((s) => ({ label: s.label.trim(), price: Number(s.price) }));

// Half and Full, Small and Large: a dish with sizes asks the guest which one.
export function DishSizes({ item, dispatch, toast }) {
  const saved = item.sizes || [];
  const [sizes, setSizes] = useState(saved);
  useEffect(() => setSizes(item.sizes || []), [JSON.stringify(item.sizes || [])]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = JSON.stringify(cleanSizes(sizes)) !== JSON.stringify(cleanSizes(saved));
  const save = async () => {
    const body = sizes.length ? cleanSizes(sizes) : null;
    if (await dispatch({ type: 'UPDATE_ITEM', id: item.id, patch: { sizes: body } })) toast(body ? `${item.name} now comes in ${body.length} sizes.` : `${item.name} now has one price.`);
  };
  return (
    <div>
      <span className="label block mb-1">Sizes</span>
      {!sizes.length && <p className="text-[12px] text-muted mb-1">One price. Add sizes if this dish comes as Half and Full, Small and Large, and so on.</p>}
      <SizeRows sizes={sizes.length ? sizes : []} onChange={setSizes} />
      {dirty && (
        <div className="flex items-center gap-2 mt-1.5">
          <button type="button" disabled={sizes.length > 0 && !sizesReady(sizes)} onClick={save} className="btn-gold py-1 px-3 text-[13px] disabled:bg-line-dark">Save sizes</button>
          {sizes.length > 0 && !sizesReady(sizes) && <span className="text-[12px] text-muted">Needs at least 2, each with its own name and price.</span>}
        </div>
      )}
    </div>
  );
}

// The dish's photo: find one on Wikipedia (or a different one), or remove it.
export function DishPhoto({ item, dispatch, toast }) {
  const [busy, setBusy] = useState(false);
  const act = async (action) => {
    setBusy(true);
    const ok = await dispatch({ type: 'DISH_PHOTO', id: item.id, action });
    setBusy(false);
    if (ok) toast(action === 'remove' ? `${item.name} now shows without a photo.` : `New photo for ${item.name}.`);
  };
  return (
    <div>
      <span className="label block mb-1">Photo</span>
      <div className="flex items-center gap-3">
        <div className="w-16 h-12 rounded-lg overflow-hidden shrink-0"><DishImage item={item} /></div>
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[13px]">
          <button disabled={busy} onClick={() => act('find')} className="text-gold-dark hover:underline disabled:opacity-50">{busy ? 'Searching…' : item.img ? 'Find another photo' : 'Find a photo'}</button>
          {item.img && <button disabled={busy} onClick={() => act('remove')} className="text-muted hover:text-danger">Remove photo</button>}
          {item.imgCredit && <a href={item.imgCredit} target="_blank" rel="noopener noreferrer" className="text-muted hover:underline">Photo credit and licence</a>}
        </div>
      </div>
    </div>
  );
}

export function MenuControl({ menu, photosPending, dispatch, toast }) {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('all');
  const [open, setOpen] = useState(null);
  const list = menu.filter((m) => (cat === 'all' || m.category === cat) && m.name.toLowerCase().includes(q.toLowerCase()));
  const unchecked = menu.filter((m) => !m.allergensChecked).length;
  return (
    <div className="glass rounded-2xl">
      <div className="p-3 sm:p-4 flex flex-wrap gap-2 items-center border-b border-line">
        <input id="menu-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search dishes" aria-label="Search dishes" className="bg-sand rounded-full px-4 py-2 text-sm flex-1 min-w-[160px] focus:ring-2 focus:ring-gold/50" />
        <select id="menu-cat" value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Category" className="bg-sand rounded-full px-3 py-2 text-sm">
          {menuCategories(menu).filter((c) => c.id !== 'specials').map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
        {photosPending > 0 && <p className="text-[12.5px] text-muted flex items-center gap-2"><span className="w-3.5 h-3.5 rounded-full border-2 border-gold border-t-transparent animate-spin" />Finding dish photos: {photosPending} to go</p>}
        {unchecked > 0 && <p className="basis-full text-[12.5px] text-amber-dark">{unchecked} dish{unchecked === 1 ? '' : 'es'} still need the kitchen to confirm allergens. Open <strong>Details</strong> on each one.</p>}
      </div>
      {/* relative: the table's hidden labels are placed inside this scroll box, or they widen the page on phones. */}
      <div className="relative overflow-x-auto">
        <table className="w-full text-sm min-w-[980px]">
          <thead>
            <tr className="text-left text-muted text-[11.5px] uppercase tracking-wider">
              <th className="font-medium px-4 py-2.5">Dish</th><th className="font-medium px-2 py-2.5">Category</th><th className="font-medium px-2 py-2.5">Price</th><th className="font-medium px-2 py-2.5">Tags</th><th className="font-medium px-2 py-2.5">Allergens</th><th className="font-medium px-4 py-2.5 text-right">In stock</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {list.map((m) => (
              <React.Fragment key={m.id}>
              <tr className={m.available ? '' : 'bg-sand/60'}>
                <td className="px-4 py-2.5">
                  <div className="flex items-center gap-3">
                    <div className={'w-11 h-11 rounded-lg overflow-hidden shrink-0 ' + (m.available ? '' : 'grayscale opacity-60')}><DishImage item={m} /></div>
                    <div className="min-w-0"><p className={'font-medium ' + (m.available ? '' : 'text-muted line-through')}>{m.name}</p><p className="text-[12px] text-muted truncate max-w-[260px]">{m.desc}</p></div>
                  </div>
                </td>
                <td className="px-2 py-2.5 text-muted whitespace-nowrap">{catLabel(m.category)}</td>
                <td className="px-2 py-2.5"><PriceInput item={m} dispatch={dispatch} toast={toast} /></td>
                <td className="px-2 py-2.5"><TagEditor item={m} dispatch={dispatch} /></td>
                <td className="px-2 py-2.5">
                  <button onClick={() => setOpen(open === m.id ? null : m.id)} aria-expanded={open === m.id} className={'mini-chip whitespace-nowrap ' + (m.allergensChecked ? '' : 'border-amber-line text-amber-dark')}>
                    {m.allergensChecked ? <Icon name="shield" className="w-3.5 h-3.5 text-veg" /> : '!'} {m.allergensChecked ? 'Checked' : 'Not checked'} · Details
                  </button>
                </td>
                <td className="px-4 py-2.5">
                  <div className="flex items-center justify-end gap-2">
                    <span className={'text-[12px] ' + (m.available ? 'text-veg' : 'text-danger font-semibold')}>{m.available ? 'Available' : '86’d'}</span>
                    <Switch id={`stock-${m.id}`} on={m.available} label={`${m.name} in stock`} onChange={async () => { if (await dispatch({ type: 'TOGGLE_86', id: m.id, available: m.available })) toast(m.available ? `${m.name} 86’d on all tablets.` : `${m.name} is back on the menu.`, m.available ? 'warn' : undefined); }} />
                  </div>
                </td>
              </tr>
              {open === m.id && <tr className="bg-white/50"><td colSpan={6} className="px-4"><DishDetails item={m} menu={menu} dispatch={dispatch} toast={toast} /></td></tr>}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
