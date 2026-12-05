// Guest preferences (language, larger text, slower voice) and the example phrases shown to guests.
import { CURRENCIES, currency } from '../../shared/engine.js';
import { LANGS, ui, dishName } from '../../shared/i18n.js';
import { useState, useEffect, useRef, createContext, Icon, useContext } from '../../client/ui.jsx';

// Example requests built from tonight's menu, so they always name real dishes and the right currency.
export function samplePhrases(menu, lang) {
  const dishes = menu.filter((m) => m.available);
  const [a, b, c] = dishes;
  const asked = dishes.find((m) => m.allergensChecked) || dishes[3] || a;
  const name = (m) => dishName(m, lang);
  const prices = dishes.map((m) => m.price).sort((x, y) => x - y);
  const limit = prices.length ? Math.max(5, Math.ceil(prices[Math.floor(prices.length / 2)] / 5) * 5) : 30;
  const sym = CURRENCIES[currency()].trim();
  const under = sym.length > 1 ? `${sym} ${limit}` : sym + limit;
  const phrases = {
    en: ['Show me something spicy and vegetarian', a && `Add ${name(a)}`, b && c && `Two ${name(b)} and a ${name(c)}`,
      asked && `Does the ${name(asked)} have nuts?`, `Something gluten-free under ${under}`, 'Call a server please', 'Request the bill, split three ways'],
    hi: ['मसालेदार शाकाहारी क्या है?', b && c && `दो ${name(b)} और एक ${name(c)}`, asked && `क्या ${name(asked)} में मेवे हैं?`, 'बिल ले आइए, तीन हिस्सों में'],
    mr: ['तिखट शाकाहारी काय आहे?', b && c && `दोन ${name(b)} आणि एक ${name(c)}`, asked && `${name(asked)}मध्ये सुकामेवा आहे का?`, 'बिल आणा, तीन भागांत'],
  };
  return (phrases[lang] || []).filter(Boolean);
}

// What one guest chose for this session: language, larger text, a slower voice, more time to speak.
// Everything goes back to the defaults when the session ends, ready for the next guests.
export const DEFAULT_PREFS = { lang: 'en', large: false, slow: false, patient: false };
export const PrefsContext = createContext({ prefs: DEFAULT_PREFS, setPrefs: () => {} });
export const usePrefs = () => useContext(PrefsContext);
export const useT = () => ui(usePrefs().prefs.lang);

export function timeGreeting(lang) {
  const h = new Date().getHours();
  const greetings = { en: ['Good morning', 'Good afternoon', 'Good evening'], hi: ['सुप्रभात', 'नमस्कार', 'शुभ संध्या'], mr: ['सुप्रभात', 'नमस्कार', 'शुभ संध्याकाळ'] };
  const g = greetings[lang] || greetings.en;
  return g[h < 12 ? 0 : h < 17 ? 1 : 2];
}

export function LanguagePicker({ compact }) {
  const { prefs, setPrefs } = usePrefs();
  return (
    <div className="flex items-center">
      {!compact && <Icon name="globe" className="w-4 h-4 text-gold-dark mx-1.5" />}
      <select aria-label={ui(prefs.lang).language} value={prefs.lang} onClick={(e) => e.stopPropagation()}
        onChange={(e) => setPrefs((p) => ({ ...p, lang: e.target.value }))}
        className={'max-w-[min(13rem,45vw)] rounded-full border border-line bg-cream text-ink focus:outline-none focus:ring-2 focus:ring-gold/50 ' + (compact ? 'px-2 py-1 text-xs' : 'px-3 py-2 text-sm')}>
        {LANGS.map((l) => <option key={l.id} value={l.id} lang={l.id}>{l.label}</option>)}
      </select>
    </div>
  );
}

// Larger text, a slower voice and more time to speak, for whoever is at the table.
export function DisplaySettings() {
  const { prefs, setPrefs } = usePrefs();
  const t = ui(prefs.lang);
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return;
    const close = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  const opt = (key, label) => (
    <label className="flex items-center justify-between gap-4 py-2 cursor-pointer">
      <span className="text-sm">{label}</span>
      <input type="checkbox" checked={prefs[key]} onChange={() => setPrefs((p) => ({ ...p, [key]: !p[key] }))} className="w-5 h-5 accent-[#B8862F]" />
    </label>
  );
  return (
    <div className="relative" ref={box}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={t.settings} title={t.settings}
        className={'w-9 h-9 rounded-full border flex items-center justify-center ' + (prefs.large || prefs.slow || prefs.patient ? 'border-gold bg-gold-wash text-ink' : 'border-line bg-cream text-ink')}>
        <Icon name="text" className="w-5 h-5" />
      </button>
      {open && (
        <div className="absolute right-0 mt-2 w-72 glass-strong rounded-2xl shadow-2xl p-4 z-[60]">
          <p className="label mb-1">{t.settings}</p>
          {opt('large', t.largeText)}
          {opt('slow', t.slowVoice)}
          {opt('patient', t.patient)}
          <div className="mt-2 pt-3 border-t border-line"><p className="label mb-2">{t.language}</p><LanguagePicker /></div>
        </div>
      )}
    </div>
  );
}
