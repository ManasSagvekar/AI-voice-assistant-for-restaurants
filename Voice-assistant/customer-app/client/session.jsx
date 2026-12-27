// The welcome screen and the idle timer that resets a table between guests.
import { IDLE_LIMIT, WARN_AT } from '../../shared/engine.js';
import { tableName, Icon, useContext, RestaurantContext } from '../../client/ui.jsx';
import { samplePhrases, usePrefs, useT, timeGreeting, LanguagePicker } from './prefs.jsx';
import { primeMic } from './voice.jsx';

export function SessionRing({ remaining }) {
  const radius = 22;
  const circumference = 2 * Math.PI * radius;
  const warning = remaining <= WARN_AT;
  const color = warning ? '#B5462E' : '#C89547';

  return (
    <svg width="56" height="56" viewBox="0 0 56 56" role="img" aria-label={`${remaining} seconds until session reset`}>
      <circle cx="28" cy="28" r={radius} fill="none" stroke="#EFE8DC" strokeWidth="4" />
      <circle cx="28" cy="28" r={radius} fill="none" stroke={color} strokeWidth="4" strokeLinecap="round"
        strokeDasharray={circumference} strokeDashoffset={circumference * (1 - remaining / IDLE_LIMIT)} transform="rotate(-90 28 28)"
        style={{ transition: 'stroke-dashoffset .25s linear' }} />
      <text x="28" y="33" textAnchor="middle" className="tabular-nums" fontSize="15" fontWeight="600" fill={color}>{remaining}</text>
    </svg>
  );
}

export function Standby({ table, menu, onStart, t }) {
  const { restaurant } = useContext(RestaurantContext);
  const { prefs } = usePrefs();
  const dish = menu.find((m) => m.available);
  const examples = { en: [['“Something spicy and vegetarian”', 'Filters the menu to match'], ...(dish ? [[`“${dish.name}, please”`, 'Adds it to your order']] : []), ['“Split the bill four ways”', 'Lets your server know']] }[prefs.lang]
    || samplePhrases(menu, prefs.lang).slice(0, 3).map((q) => [`“${q}”`, '']);
  return (
    <section className="max-w-[1400px] mx-auto mt-3 cursor-pointer" onClick={() => onStart(false)}>
      <div className="glass relative overflow-hidden rounded-[28px] px-6 py-14 sm:py-20 text-center">
        <div className="standby-rings" aria-hidden="true"><span /><span /><span /></div>
        <p className="relative text-[11px] tracking-[0.4em] text-gold-dark uppercase">{tableName(table)} · {t.welcomeTo(restaurant)}</p>
        <h1 className="relative font-serif text-4xl sm:text-6xl text-ink mt-4 leading-[1.08] text-balance">{timeGreeting(prefs.lang)}.<br /><em className="text-gold-dark">{t.tableReady}</em></h1>
        <p className="relative text-muted mt-5 max-w-md mx-auto">{t.standbyText}</p>
        <div className="relative mt-7 flex justify-center"><LanguagePicker /></div>
        <div className="relative mt-6 flex flex-col sm:flex-row items-center justify-center gap-3">
          <button onClick={(e) => { e.stopPropagation(); primeMic(); onStart(true); }} className="btn-gold text-base px-7 py-3.5">
            <Icon name="mic" className="w-5 h-5" /> {t.activate}
          </button>
          <span className="text-sm text-muted">{t.tapAnywhere}</span>
        </div>
        <div className="relative mt-12 grid grid-cols-1 sm:grid-cols-3 gap-4 max-w-2xl mx-auto text-left">
          {examples.map(([q, a]) => (
            <div key={q} className="glass-chip rounded-xl border px-4 py-3">
              <p className="font-serif italic text-ink indent-[-0.4em]">{q}</p>
              {a && <p className="text-xs text-muted mt-1">{a}</p>}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function StillThere({ remaining, onStay }) {
  const t = useT();
  return (
    <div className="fixed inset-0 z-[60] bg-ink/40 backdrop-blur-[2px] flex items-center justify-center gutter" onClick={onStay}>
      <div className="glass-strong rounded-3xl shadow-2xl max-w-sm w-full p-7 text-center" role="alertdialog" aria-labelledby="still-title">
        <div className="mx-auto w-16 h-16 rounded-full bg-danger-wash text-danger flex items-center justify-center font-serif text-3xl tabular-nums">{remaining}</div>
        <h2 id="still-title" className="font-serif text-2xl mt-4">{t.stillThere}</h2>
        <p className="text-muted text-sm mt-2">{t.resetting(remaining)}</p>
        <button className="btn-gold mt-5 w-full justify-center" onClick={onStay}>{t.stillHere}</button>
      </div>
    </div>
  );
}
