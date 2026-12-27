// Browsing the menu: filters, categories, dish cards and the dish customizer.
import { fmt, hasSizes, CATEGORIES, menuCategories, MODIFIERS, ALLERGENS, allowedMods, modPrice, priceLine, EMPTY_FILTERS } from '../../shared/engine.js';
import { ui, labels, dishName, allergenName } from '../../shared/i18n.js';
import { useState, useRef, Icon, Chili, DietMark, DishImage } from '../../client/ui.jsx';
import { usePrefs } from './prefs.jsx';

export function Preferences({ filters, setFilters }) {
  const { prefs } = usePrefs();
  const t = ui(prefs.lang);
  const L = labels(prefs.lang);
  const toggles = [
    ['veg', filters.diet === 'veg' && !filters.vegan && !filters.jain, () => setFilters((f) => ({ ...f, diet: f.diet === 'veg' && !f.vegan && !f.jain ? null : 'veg', vegan: false, jain: false }))],
    ['nonveg', filters.diet === 'nonveg', () => setFilters((f) => ({ ...f, diet: f.diet === 'nonveg' ? null : 'nonveg', vegan: false, jain: false }))],
    ['vegan', filters.vegan, () => setFilters((f) => ({ ...f, vegan: !f.vegan, diet: !f.vegan ? 'veg' : f.diet }))],
    ['jain', filters.jain, () => setFilters((f) => ({ ...f, jain: !f.jain, diet: !f.jain ? 'veg' : f.diet }))],
    ['halal', filters.halal, () => setFilters((f) => ({ ...f, halal: !f.halal }))],
    ['gf', filters.gf, () => setFilters((f) => ({ ...f, gf: !f.gf }))],
    ['spicy', filters.spice === 'spicy', () => setFilters((f) => ({ ...f, spice: f.spice === 'spicy' ? null : 'spicy' }))],
  ];
  const meals = ['breakfast', 'lunch', 'dinner'];
  const mealIdx = useRef(0);
  if (filters.meal) mealIdx.current = meals.indexOf(filters.meal);
  const extra = [
    filters.spice === 'mild' && [L.chips.mild, () => setFilters((f) => ({ ...f, spice: null }))],
    filters.maxPrice && [L.chips.under(fmt(filters.maxPrice).replace('.00', '')), () => setFilters((f) => ({ ...f, maxPrice: null }))],
    ...(filters.avoid || []).map((a) => [L.chips.without(allergenName(prefs.lang, a, ALLERGENS[a].label)), () => setFilters((f) => ({ ...f, avoid: f.avoid.filter((x) => x !== a) }))]),
  ].filter(Boolean);
  const anyOn = JSON.stringify(filters) !== JSON.stringify(EMPTY_FILTERS);
  return (
    <div className="glass rounded-2xl p-3 sm:p-4 flex flex-wrap items-center gap-x-5 gap-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="label">{t.dietary}</span>
        {toggles.map(([key, on, fn]) => (
          <button key={key} onClick={fn} aria-pressed={on} className={'chip ' + (on ? 'chip-on' : '')}>
            {key === 'veg' && <DietMark diet="veg" />}{key === 'nonveg' && <DietMark diet="nonveg" />}{key === 'spicy' && <Chili on />}{L.chips[key]}
          </button>
        ))}
        {extra.map(([label, fn]) => <button key={label} onClick={fn} className="chip chip-on">{label} <Icon name="x" className="w-3 h-3" /></button>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="label">{t.meal}</span>
        <div className="relative grid grid-cols-3 bg-sand rounded-full p-0.5">
          {/* One pill slides between options; when no meal is picked it fades out where it last was. */}
          <span aria-hidden="true" className="absolute top-0.5 bottom-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-full bg-white shadow transition-[transform,opacity] duration-300 ease-[cubic-bezier(.2,.8,.2,1)]"
            style={{ transform: `translateX(${mealIdx.current * 100}%) scale(${filters.meal ? 1 : 0.85})`, opacity: filters.meal ? 1 : 0 }} />
          {meals.map((m) => (
            <button key={m} onClick={() => setFilters((f) => ({ ...f, meal: f.meal === m ? null : m }))} aria-pressed={filters.meal === m}
              className={'relative px-3 py-1 rounded-full text-[13px] transition-colors duration-300 ' + (filters.meal === m ? 'text-ink' : 'text-muted hover:text-ink')}>{L.meals[m]}</button>
          ))}
        </div>
      </div>
      {anyOn && <button onClick={() => setFilters(EMPTY_FILTERS)} className="text-sm text-gold-dark hover:underline ml-auto">{t.clearAll}</button>}
    </div>
  );
}

// Built-in categories have their own icons; an imported menu's sections share the plate icon.
export const CATEGORY_ICONS = CATEGORIES.map((c) => c.id);
export function CategoryRail({ filters, setFilters, menu }) {
  const L = labels(usePrefs().prefs.lang);
  return (
    <div className="glass rounded-2xl mt-5 px-2 pt-3 pb-2">
      <div className="overflow-x-auto no-scrollbar">
        <div className="flex gap-4 sm:gap-6 px-1 pb-1 min-w-max">
          {menuCategories(menu).map((c) => {
            const on = filters.category === c.id;
            const count = c.id === 'all' ? menu.length : c.id === 'specials' ? menu.filter((m) => m.chefSpecial).length : menu.filter((m) => m.category === c.id).length;
            return (
              <button key={c.id} onClick={() => setFilters((f) => ({ ...f, category: c.id }))} aria-pressed={on} className="group flex flex-col items-center gap-2 w-[76px]">
                <span className={'w-[66px] h-[66px] rounded-full flex items-center justify-center border transition ' + (on ? 'bg-ink border-ink text-gold shadow-lg' : 'glass-chip text-ink group-hover:border-gold')}>
                  <Icon name={CATEGORY_ICONS.includes(c.id) ? c.id : 'mains'} className="w-7 h-7" />
                </span>
                <span className={'text-[12.5px] text-center leading-tight ' + (on ? 'text-ink font-semibold' : 'text-muted')}>{L.cats[c.id] || c.label}</span>
                <span className="text-[10.5px] text-muted/80 -mt-1.5 tabular-nums">{count}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function Stars({ rating }) {
  return (
    <span className="inline-flex items-center gap-1 text-[12.5px] text-ink">
      <Icon name="star" className="w-3.5 h-3.5 fill-gold text-gold" />
      <span className="font-semibold tabular-nums">{rating.toFixed(1)}</span>
    </span>
  );
}

export function ProductCard({ item, onAdd, onVoice }) {
  const { prefs } = usePrefs();
  const t = ui(prefs.lang);
  const L = labels(prefs.lang);
  const name = dishName(item, prefs.lang);
  const off = !item.available;
  return (
    <article className={'group glass-strong rounded-2xl overflow-hidden flex flex-col transition ' + (off ? 'opacity-60' : 'hover:shadow-[0_18px_40px_-20px_rgba(60,40,10,0.35)] hover:-translate-y-0.5')}>
      <div className={'relative aspect-[4/3] max-w-full overflow-hidden bg-sand ' + (off ? 'grayscale' : '')}>
        <DishImage item={item} className="transition duration-500 group-hover:scale-[1.03]" />
        <div className="absolute top-3 left-3 flex flex-wrap gap-1.5">
          {item.chefSpecial && <span className="tag bg-ink text-gold">{t.chefSpecial}</span>}
          {item.isNew && <span className="tag bg-gold text-ink">{t.isNew}</span>}
        </div>
        {off && <div className="absolute inset-0 flex items-center justify-center"><span className="bg-white/95 text-ink text-xs tracking-[0.2em] uppercase px-3 py-1.5 rounded-full border border-line">{t.unavailable}</span></div>}
      </div>
      <div className="p-4 flex flex-col flex-1 gap-2">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-serif text-[19px] leading-snug text-ink">{name}</h3>
            {name !== item.name && <p className="text-[12px] text-muted">{item.name}</p>}
          </div>
          <DietMark diet={item.diet} />
        </div>
        <p className="text-[13px] text-muted leading-relaxed line-clamp-2">{item.desc}</p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 mt-0.5">
          {item.rating ? <span className="flex items-center gap-1"><Stars rating={item.rating} /><span className="text-[11.5px] text-muted tabular-nums">({item.reviews})</span></span> : <span className="text-[12px] text-gold-dark">{t.newDish}</span>}
          {item.spicy > 0 && <span className="flex" title={`Spice level ${item.spicy} of 3`}>{[1, 2, 3].map((n) => <Chili key={n} on={n <= item.spicy} />)}</span>}
          {item.vegan && <span className="mini-tag">{L.chips.vegan}</span>}
          {item.jain && <span className="mini-tag">{L.chips.jain}</span>}
          {item.halal && <span className="mini-tag">{L.chips.halal}</span>}
          {item.gf && <span className="mini-tag">GF</span>}
        </div>
        <div className="mt-auto pt-3 flex items-center justify-between gap-2">
          <span className="font-serif text-xl text-ink tabular-nums">{hasSizes(item) ? t.fromPrice(fmt(item.price)) : fmt(item.price)}</span>
          <div className="flex items-center gap-1.5">
            <button onClick={onVoice} disabled={off} title={`Say "Add ${item.name}"`} aria-label={`Order ${item.name} by voice`} className="w-9 h-9 rounded-full border border-line flex items-center justify-center text-gold-dark hover:border-gold disabled:opacity-40 disabled:cursor-not-allowed">
              <Icon name="mic" className="w-4 h-4" />
            </button>
            <button onClick={onAdd} disabled={off} className="btn-gold py-2 px-4 text-sm disabled:bg-line-dark disabled:cursor-not-allowed">{t.add}</button>
          </div>
        </div>
      </div>
    </article>
  );
}

export function Customizer({ item, onClose, onAdd, onAsk }) {
  const { prefs } = usePrefs();
  const t = ui(prefs.lang);
  const [qty, setQty] = useState(1);
  const [mods, setMods] = useState([]);
  const [size, setSize] = useState(hasSizes(item) ? item.sizes[0].id : null);
  const [asked, setAsked] = useState(false);
  const allowed = allowedMods(item);
  const exclusive = ['medium_rare', 'medium', 'well_done'];
  const toggle = (k) => setMods((m) => (m.includes(k) ? m.filter((x) => x !== k) : [...m.filter((x) => !(exclusive.includes(k) && exclusive.includes(x)) && !(k === 'mild' && x === 'extra_spicy') && !(k === 'extra_spicy' && x === 'mild')), k]));
  const line = priceLine([item], { itemId: item.id, qty, mods, size });
  const allergens = item.allergens.map((a) => allergenName(prefs.lang, a, ALLERGENS[a] ? ALLERGENS[a].label : a)).join(', ');
  return (
    <div className="fixed inset-0 z-[55] bg-ink/40 flex items-end sm:items-center justify-center sm:gutter" onClick={onClose}>
      <div className="glass-strong w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl overflow-hidden shadow-2xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`Customize ${item.name}`}>
        <div className="h-40 relative"><DishImage item={item} /><button onClick={onClose} className="absolute top-3 right-3 w-9 h-9 rounded-full bg-white/90 flex items-center justify-center" aria-label="Close"><Icon name="x" className="w-4 h-4" /></button>
          {item.imgCredit && <span className="absolute bottom-1.5 right-2 text-[10px] text-white/90 bg-black/35 rounded px-1.5">Photo: Wikimedia Commons</span>}
        </div>
        <div className="p-5" style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 20px)' }}>
          <h3 className="font-serif text-2xl">{dishName(item, prefs.lang)}</h3>
          <p className="text-sm text-muted mt-1">{item.desc}</p>
          {item.allergensChecked ? (
            <p className="text-xs text-ink mt-2 flex items-start gap-1.5"><Icon name="shield" className="w-4 h-4 text-veg shrink-0" />{allergens ? t.contains(allergens) : t.noAllergens}</p>
          ) : (
            <div className="mt-2 rounded-xl bg-amber-wash border border-amber-line px-3 py-2 text-xs text-amber-dark flex flex-wrap items-center justify-between gap-2">
              <span>{t.allergensUnchecked}</span>
              <button type="button" disabled={asked} onClick={() => { setAsked(true); onAsk(); }} className="font-semibold underline disabled:no-underline disabled:opacity-60">{asked ? t.serverOnWay : t.askAllergens}</button>
            </div>
          )}
          {hasSizes(item) && (
            <>
              <p className="label mt-4 mb-2">{t.chooseSize}</p>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t.chooseSize}>
                {item.sizes.map((s) => (
                  <button key={s.id} role="radio" aria-checked={size === s.id} onClick={() => setSize(s.id)} className={'chip ' + (size === s.id ? 'chip-on' : '')}>
                    {s.label} <span className="opacity-70 tabular-nums">{fmt(s.price)}</span>
                  </button>
                ))}
              </div>
            </>
          )}
          {allowed.length > 0 && <p className="label mt-4 mb-2">{t.makeItYours}</p>}
          <div className="flex flex-wrap gap-2">
            {allowed.map((k) => (
              <button key={k} onClick={() => toggle(k)} aria-pressed={mods.includes(k)} className={'chip ' + (mods.includes(k) ? 'chip-on' : '')}>
                {MODIFIERS[k].label}{modPrice(k) ? <span className="opacity-70 tabular-nums">+{fmt(modPrice(k))}</span> : null}
              </button>
            ))}
          </div>
          <div className="mt-5 flex items-center gap-3">
            <div className="flex items-center border border-line rounded-full">
              <button className="w-10 h-10 text-lg" onClick={() => setQty((q) => Math.max(1, q - 1))} aria-label="Decrease quantity">{'−'}</button>
              <span className="w-6 text-center tabular-nums font-medium">{qty}</span>
              <button className="w-10 h-10 text-lg" onClick={() => setQty((q) => Math.min(10, q + 1))} aria-label="Increase quantity">+</button>
            </div>
            <button className="btn-gold flex-1 justify-between" onClick={() => onAdd(qty, mods, size)}><span>{t.addToOrder}</span><span className="tabular-nums">{fmt(line.total)}</span></button>
          </div>
        </div>
      </div>
    </div>
  );
}
