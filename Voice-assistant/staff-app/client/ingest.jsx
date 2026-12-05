// Import Menu: reads a PDF, photo or text menu in the browser and lets staff check it before publishing.
import { CATEGORIES, CURRENCIES, currency, SAMPLE_EXTRACTION } from '../../shared/engine.js';
import { parseMenu, parseMenuText, linesFromPdf, pageFromOcr } from '../../shared/menuparse.js';
import { useState, useRef, Icon, DietMark } from '../../client/ui.jsx';
import { SizeRows, sizesReady, cleanSizes } from './menu.jsx';

// PDF.js is large, so it loads only when a PDF is dropped; its worker reads the file off the main thread.
export let pdfjs = null;
export async function readPdf(file, onProgress) {
  if (!pdfjs) {
    const url = '/assets/vendor/pdfjs/pdf.min.mjs';
    pdfjs = await import(url);
    pdfjs.GlobalWorkerOptions.workerSrc = '/assets/vendor/pdfjs/pdf.worker.min.mjs';
  }
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
  const pages = [];
  const scans = []; // pages with no text layer: scans, which are read like photos
  for (let n = 1; n <= Math.min(doc.numPages, 30); n++) {
    const page = await doc.getPage(n);
    const text = await page.getTextContent();
    const items = text.items.filter((it) => 'str' in it && it.str.trim()).map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5], h: it.height || Math.abs(it.transform[3]), w: it.width }));
    if (items.length >= 4) { pages.push({ width: page.getViewport({ scale: 1 }).width, items }); continue; }
    const viewport = page.getViewport({ scale: Math.min(3, MAX_SIDE / Math.max(page.view[2], page.view[3])) });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width; canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    scans.push(canvas);
  }
  if (scans.length) pages.push(...await readPictures(scans, onProgress));
  return { pages, fromPicture: scans.length > 0 };
}

// Photos and scans are read on this computer by Tesseract, from files served by this server: nothing
// is uploaded. English only. It loads only when needed, because it is large.
export const MAX_SIDE = 3000;
export const MIN_SIDE = 1800;
export const loadScript = (src) => new Promise((resolve, reject) => {
  const s = document.createElement('script');
  s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('Could not load ' + src));
  document.head.appendChild(s);
});
// A photo as a grey canvas of a size the reader handles well, the right way up (from its EXIF data).
export async function photoCanvas(file) {
  const bitmap = await createImageBitmap(file);
  const side = Math.max(bitmap.width, bitmap.height);
  const scale = side > MAX_SIDE ? MAX_SIDE / side : side < MIN_SIDE ? MIN_SIDE / side : 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.filter = 'grayscale(1)';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}
export async function readPictures(canvases, onProgress) {
  if (!window.Tesseract) await loadScript('/assets/vendor/tesseract/tesseract.min.js');
  let current = 0;
  const say = (pct) => onProgress(`Reading ${canvases.length > 1 ? `page ${current + 1} of ${canvases.length}` : 'the picture'}: ${pct}%`);
  say(0);
  const worker = await window.Tesseract.createWorker('eng', 1, {
    workerPath: '/assets/vendor/tesseract/worker.min.js', corePath: '/assets/vendor/tesseract', langPath: '/assets/vendor/tesseract',
    workerBlobURL: false, cacheMethod: 'none', logger: (m) => { if (m.status === 'recognizing text') say(Math.round(m.progress * 100)); },
  });
  try {
    const pages = [];
    for (; current < canvases.length; current++) {
      const canvas = canvases[current];
      const { data } = await worker.recognize(canvas, { rotateAuto: true }, { blocks: true });
      const lines = (data.blocks || []).flatMap((b) => b.paragraphs).flatMap((p) => p.lines);
      pages.push(pageFromOcr(lines, canvas.width, canvas.height));
    }
    return pages;
  } finally {
    await worker.terminate();
  }
}
export const isPicture = (f) => /\.(png|jpe?g|webp|bmp|heic|heif)$/i.test(f.name) || /^image\//.test(f.type);

export const NO_DISHES = "No dishes with prices could be found in this file. For a photo: hold the camera straight above the menu in good light, with the whole page in view and in focus. Menus in other languages or very decorative lettering may not be readable. You can also type the menu as a .txt list: one dish per line with its price, and each section's name on its own line.";
export const HEIC = "This browser can't open iPhone HEIC photos. Save the photo as JPG (or set the camera to Most Compatible) and try again.";
export const symbol = (code) => CURRENCIES[code].trim();
// The built-in sample dishes a new restaurant starts with; an imported menu replaces them by default.
export const isSampleMenu = (menu) => menu.length > 0 && menu.every((m) => !m.id.startsWith('dish-'));

export function Ingestor({ dispatch, toast, menu, onDone }) {
  const [file, setFile] = useState(null);
  const [reading, setReading] = useState(''); // what is happening while a file is read
  const [found, setFound] = useState(null); // { title, sections }
  const [rows, setRows] = useState(null);
  const [cur, setCur] = useState(currency());
  const [replace, setReplace] = useState(null);
  const [photos, setPhotos] = useState(null); // 'web' | 'none', asked every time
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState('');
  const [checked, setChecked] = useState(false); // staff compared a picture's dishes with the menu
  const inputRef = useRef(null);

  const reset = () => { setRows(null); setFound(null); setFile(null); setError(''); setPhotos(null); setReplace(null); };
  const show = (f, result, fromPicture = false) => {
    if (!result.rows.length) { setError(NO_DISHES); setRows(null); return; }
    setFound({ title: result.title, sections: result.sections, fromPicture, hardToRead: result.hardToRead });
    setChecked(false);
    setCur(result.currency && CURRENCIES[result.currency] ? result.currency : currency());
    setReplace(isSampleMenu(menu) ? true : null);
    setPhotos(null);
    setRows(result.rows.map((r) => ({ key: Math.random(), ...r })));
  };
  // One PDF or text file, or several photos of the pages of one menu.
  const handle = async (list) => {
    const files = [...(list || [])];
    const f = files[0];
    if (!f) return;
    const pictures = files.filter(isPicture);
    const isText = /\.(txt|csv|md)$/i.test(f.name) || /^text\//.test(f.type);
    const isPdf = /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
    if (!pictures.length && !isText && !isPdf) { toast('Upload a PDF, a photo, or a .txt/.csv menu.', 'danger'); return; }
    if (files.some((x) => x.size > 20 * 1024 * 1024)) { toast('That file is over 20 MB.', 'danger'); return; }
    setFile(pictures.length > 1 ? { name: `${pictures.length} photos` } : f); setRows(null); setError(''); setReading('Reading the menu…');
    try {
      if (pictures.length) {
        if (pictures.some((x) => /\.hei[cf]$/i.test(x.name))) { setError(HEIC); return; }
        if (pictures.length > 10) { setError('Please choose up to 10 photos at a time.'); return; }
        const canvases = [];
        for (const p of pictures) canvases.push(await photoCanvas(p));
        show(f, parseMenu(linesFromPdf(await readPictures(canvases, setReading))), true);
      } else if (isText) {
        show(f, parseMenuText(await f.text()));
      } else {
        const { pages, fromPicture } = await readPdf(f, setReading);
        show(f, parseMenu(linesFromPdf(pages)), fromPicture);
      }
    } catch (e) {
      console.error(e);
      setError(pictures.length ? "This picture couldn't be read. Please try a JPG or PNG." : "This PDF couldn't be read. If it's password-protected, save an unprotected copy and try again.");
    } finally {
      setReading('');
    }
  };
  const upd = (key, patch) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const renameSection = (id, label) => setFound((f) => ({ ...f, sections: f.sections.map((s) => (s.id === id ? { ...s, label } : s)) }));
  const onMenu = (r) => !replace && menu.some((m) => m.name.toLowerCase() === r.name.trim().toLowerCase());
  const invalid = (r) => !r.name.trim() || (r.sizes ? !sizesReady(r.sizes) : !(r.price >= 0.5 && r.price <= 100000)) || onMenu(r);
  const used = found ? found.sections.filter((s) => rows && rows.some((r) => r.category === s.id)) : [];
  const categoryOptions = [...used, ...CATEGORIES.filter((c) => !['all', 'specials'].includes(c.id))];
  const [publishing, setPublishing] = useState(false);
  const undecided = rows ? rows.filter((r) => r.priceRange && !r.rangeDone).length : 0;
  const blocked = publishing || !rows || !rows.length || undecided > 0 || (found && found.fromPicture && !checked) || rows.some(invalid) || rows.some((r) => !r.meals.length) || replace === null || !photos || used.some((s) => !s.label.trim());
  const publish = async () => {
    const items = rows.map((r) => ({
      name: r.name.trim(), desc: r.desc, category: r.category, price: Math.round(r.price * 100) / 100, aliases: r.aliases || [], ...(r.sizes ? { sizes: cleanSizes(r.sizes) } : {}),
      diet: r.diet, vegan: r.vegan, gf: r.gf, spicy: r.spicy, meals: r.meals, allergens: r.allergens,
    }));
    setPublishing(true);
    const res = await dispatch({ type: 'PUBLISH_ITEMS', body: { items, sections: used.map((s) => ({ id: s.id, label: s.label.trim() })), currency: cur, replace, photos } });
    setPublishing(false);
    if (!res) return;
    toast(`Published ${res.added} dishes to every table tablet.${photos === 'web' ? ' Photos are being added; they appear as each one is found.' : ''}`);
    reset();
    onDone();
  };

  return (
    <div className="grid lg:grid-cols-[320px_minmax(0,1fr)] gap-5 items-start">
      <div className="flex flex-col gap-4">
        <div onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={(e) => { e.preventDefault(); setDrag(false); handle(e.dataTransfer.files); }}
          onClick={() => inputRef.current && inputRef.current.click()} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && inputRef.current.click()}
          className={'rounded-2xl border-2 border-dashed p-6 text-center cursor-pointer transition ' + (drag ? 'border-gold bg-gold-wash' : 'border-line bg-white hover:border-gold')}>
          <div className="mx-auto w-12 h-12 rounded-full bg-gold-wash text-gold-dark flex items-center justify-center"><Icon name="upload" className="w-6 h-6" /></div>
          <p className="font-serif text-lg mt-3">Drop your menu here</p>
          <p className="text-[12.5px] text-muted mt-1">A PDF, photos of the menu's pages, or a .txt/.csv price list, up to 20 MB each</p>
          <input ref={inputRef} id="menu-file" type="file" multiple accept=".pdf,.txt,.csv,.md,.png,.jpg,.jpeg,.webp,.heic,application/pdf,text/plain,image/*" className="hidden" onChange={(e) => { handle(e.target.files); e.target.value = ''; }} />
        </div>
        <button onClick={() => { setFile({ name: 'Sample menu' }); setError(''); show(null, { title: null, currency: null, sections: [], rows: SAMPLE_EXTRACTION }); }} className="btn-outline justify-center">Try a sample menu</button>
        <p className="text-[11.5px] text-muted leading-relaxed">The menu is read on this computer. Its sections become the tablet's categories, in the menu's order; prices keep the menu's currency. Diet tags, spice and allergens are suggestions to check. Photos and scans are read in English, and need checking against the menu.</p>
        {file && (reading || error) && (
          <div className="glass rounded-2xl p-4" role={error ? 'alert' : 'status'}>
            <p className="label mb-2">{file.name}</p>
            {reading ? <p className="text-sm flex items-center gap-2"><span className="w-4 h-4 rounded-full border-2 border-gold border-t-transparent animate-spin" />{reading}</p>
              : <p className="text-sm text-[#8A2E1C]">{error}</p>}
          </div>
        )}
      </div>

      <div className="min-w-0">
        {!rows ? (
          <div className="glass rounded-2xl p-8 text-center">
            <p className="font-serif text-xl">{reading ? 'Reading your menu…' : 'Dishes from your menu will appear here'}</p>
            {reading && <p className="text-sm text-muted mt-1">A photo can take a minute. This all happens on this computer.</p>}
            <p className="text-sm text-muted mt-1 max-w-md mx-auto">Sections, dish names, descriptions and prices are pulled into an editable table for you to check before publishing.</p>
          </div>
        ) : (
          <div className="glass rounded-2xl">
            <div className="p-4 flex flex-wrap items-start justify-between gap-3 border-b border-line">
              <div>
                <p className="font-serif text-xl">{rows.length} dishes{used.length ? ` in ${used.length} section${used.length === 1 ? '' : 's'}` : ''}{found.title ? ` · ${found.title}` : ''}</p>
                <p className="text-[12.5px] text-muted">Check each row, answer the questions below, then publish. Highlighted rows need a look.</p>
                {found.fromPicture && found.hardToRead && <p className="text-sm font-semibold text-[#8A2E1C] mt-1">This picture was hard to read, so many dishes may be wrong. A sharper photo will save you time: hold the camera straight above the menu, in good light.</p>}
                {found.fromPicture && (
                  <label className="flex items-start gap-2 text-[13px] text-[#7A4B06] mt-1.5 cursor-pointer">
                    <input type="checkbox" className="mt-0.5 w-4 h-4 accent-[#2E7D4F]" checked={checked} onChange={() => setChecked(!checked)} />
                    <span><strong>I've checked every name and price against the menu.</strong> This was read from a picture, and a misread price would be charged to guests.</span>
                  </label>
                )}
                {undecided > 0 && <p className="text-[12.5px] font-semibold text-[#7A4B06] mt-1">{undecided} price {undecided === 1 ? 'range needs' : 'ranges need'} a decision before you can publish.</p>}
              </div>
              <div className="flex gap-2">
                <button onClick={reset} className="btn-outline py-2">Discard</button>
                <button onClick={publish} disabled={blocked} className="btn-gold py-2 disabled:bg-[#CFC6B8] disabled:cursor-not-allowed">{publishing ? 'Publishing…' : 'Approve & Publish to Tablets'}</button>
              </div>
            </div>

            <div className="p-4 grid md:grid-cols-2 gap-4 border-b border-line">
              <fieldset className="flex flex-col gap-1.5">
                <legend className="label mb-1.5">Dish photos</legend>
                <p className="text-[12.5px] text-muted">This menu has no photo for each dish. Do you want photos on the tablets?</p>
                {[['web', 'Yes, add a photo of each dish from the internet', 'Free-licensed photos from Wikipedia, matched to each dish name and saved on this computer. You can change or remove any of them in Menu Control.'],
                  ['none', 'No photos', 'Dishes show their name on a plain plate instead.']].map(([v, label, hint]) => (
                  <label key={v} className="flex items-start gap-2 text-sm cursor-pointer">
                    <input type="radio" name="photos" className="mt-1 accent-[#B07A2A]" checked={photos === v} onChange={() => setPhotos(v)} />
                    <span>{label}<span className="block text-[12px] text-muted">{hint}</span></span>
                  </label>
                ))}
              </fieldset>
              <div className="flex flex-col gap-3">
                <fieldset className="flex flex-col gap-1.5">
                  <legend className="label mb-1.5">Your current menu ({menu.length} dishes)</legend>
                  {[[true, 'Replace it with this menu', isSampleMenu(menu) ? 'Recommended: the current menu is the sample menu.' : 'Every current dish is removed and carts are emptied. Orders already sent are kept.'],
                    [false, 'Add these dishes to it', 'Dishes already on the menu are skipped.']].map(([v, label, hint]) => (
                    <label key={String(v)} className="flex items-start gap-2 text-sm cursor-pointer">
                      <input type="radio" name="replace" className="mt-1 accent-[#B07A2A]" checked={replace === v} onChange={() => setReplace(v)} />
                      <span>{label}<span className="block text-[12px] text-muted">{hint}</span></span>
                    </label>
                  ))}
                </fieldset>
                <label className="flex items-center gap-2 text-sm">
                  <span className="label">Currency</span>
                  <select value={cur} onChange={(e) => setCur(e.target.value)} className="bg-sand rounded-lg px-2 py-1.5">
                    {Object.keys(CURRENCIES).map((c) => <option key={c} value={c}>{c} ({symbol(c)})</option>)}
                  </select>
                  {cur !== currency() && <span className="text-[12px] text-muted">All prices will show in {cur}.</span>}
                </label>
              </div>
              {used.length > 0 && (
                <div className="md:col-span-2">
                  <p className="label mb-1.5">Sections (the tablet's categories, in this order)</p>
                  <div className="flex flex-wrap gap-2">
                    {used.map((s) => <input key={s.id} aria-label="Section name" value={s.label} onChange={(e) => renameSection(s.id, e.target.value.slice(0, 48))} className="bg-sand rounded-lg px-2.5 py-1.5 text-sm w-[220px] focus:outline-none focus:ring-2 focus:ring-gold/50" />)}
                  </div>
                </div>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[980px]">
                <thead><tr className="text-left text-muted text-[11.5px] uppercase tracking-wider">
                  <th className="font-medium px-3 py-2.5">Dish & description</th><th className="font-medium px-2">Price</th><th className="font-medium px-2">Section</th><th className="font-medium px-2">Diet & spice</th><th className="font-medium px-2">Allergens</th><th className="font-medium px-2">Meals</th><th className="font-medium px-2">Conf.</th><th className="px-2" />
                </tr></thead>
                <tbody className="divide-y divide-line align-top">
                  {rows.map((r) => (
                    <tr key={r.key} className={invalid(r) ? 'bg-[#FDF1EE]' : r.conf < 0.8 ? 'bg-[#FFF8EC]' : ''}>
                      <td className="px-3 py-2.5 min-w-[260px]">
                        <input aria-label="Dish name" value={r.name} onChange={(e) => upd(r.key, { name: e.target.value })} className="cell font-medium" />
                        <textarea aria-label="Description" value={r.desc} rows={2} placeholder="No description on the menu" onChange={(e) => upd(r.key, { desc: e.target.value })} className="cell text-[12.5px] text-muted mt-1 resize-none" />
                        {(r.priceNote || r.lowConf) && <p className="text-[11.5px] text-[#7A4B06] mt-1">{r.priceNote || r.lowConf}</p>}
                        {r.priceRange && !r.rangeDone && (
                          <div className="flex gap-2 mt-1.5">
                            <button type="button" className="btn-outline py-1 px-2.5 text-[12px]" onClick={() => upd(r.key, { rangeDone: true, priceNote: '', sizes: [{ label: 'Half', price: r.priceRange[0] }, { label: 'Full', price: r.priceRange[1] }] })}>These are sizes</button>
                            <button type="button" className="btn-outline py-1 px-2.5 text-[12px]" onClick={() => upd(r.key, { rangeDone: true, priceNote: '' })}>One price</button>
                          </div>
                        )}
                        {r.sizes && <div className="mt-1.5"><SizeRows sizes={r.sizes} onChange={(sizes) => upd(r.key, sizes.length ? { sizes, priceNote: '' } : { sizes: null, priceNote: '' })} /></div>}
                        {onMenu(r) && <p className="text-[11.5px] text-[#B5462E] mt-1">Already on the menu</p>}
                      </td>
                      <td className="px-2 py-2.5">{r.sizes ? <span className="text-[12px] text-muted whitespace-nowrap">By size</span> : <div className="flex items-center bg-sand rounded-lg pl-2 w-[104px]"><span className="text-muted text-[12px]">{symbol(cur)}</span><input aria-label="Price" value={r.price} inputMode="decimal" onChange={(e) => upd(r.key, { price: parseFloat(e.target.value.replace(/[^0-9.]/g, '')) || 0, ...(r.priceRange ? {} : { priceNote: '' }) })} className="w-full bg-transparent px-1 py-1.5 tabular-nums focus:outline-none" /></div>}</td>
                      <td className="px-2 py-2.5"><select aria-label="Section" value={r.category} onChange={(e) => upd(r.key, { category: e.target.value })} className="bg-sand rounded-lg px-2 py-1.5 max-w-[190px]">{categoryOptions.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></td>
                      <td className="px-2 py-2.5">
                        <div className="flex flex-wrap gap-1 w-[180px]">
                          <button onClick={() => upd(r.key, { diet: r.diet === 'veg' ? 'nonveg' : 'veg', vegan: false })} className="mini-chip mini-chip-on"><DietMark diet={r.diet} />{r.diet === 'veg' ? 'Veg' : 'Non-Veg'}</button>
                          <button onClick={() => upd(r.key, { vegan: !r.vegan, diet: 'veg' })} aria-pressed={r.vegan} className={'mini-chip ' + (r.vegan ? 'mini-chip-on' : '')}>Vegan</button>
                          <button onClick={() => upd(r.key, { gf: !r.gf })} aria-pressed={r.gf} className={'mini-chip ' + (r.gf ? 'mini-chip-on' : '')}>GF</button>
                          <select aria-label="Spice level" value={r.spicy} onChange={(e) => upd(r.key, { spicy: +e.target.value })} className="mini-chip bg-white">{[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n ? `Spicy ${n}` : 'Not spicy'}</option>)}</select>
                        </div>
                      </td>
                      <td className="px-2 py-2.5"><input aria-label="Allergens" value={r.allergens.join(', ')} onChange={(e) => upd(r.key, { allergens: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} placeholder="none" className="cell w-[120px]" /></td>
                      <td className="px-2 py-2.5">
                        <div className="flex gap-1">{['breakfast', 'lunch', 'dinner'].map((ml) => <button key={ml} onClick={() => upd(r.key, { meals: r.meals.includes(ml) ? r.meals.filter((x) => x !== ml) : [...r.meals, ml] })} aria-pressed={r.meals.includes(ml)} title={ml} className={'mini-chip capitalize ' + (r.meals.includes(ml) ? 'mini-chip-on' : '')}>{ml[0].toUpperCase()}</button>)}</div>
                      </td>
                      <td className="px-2 py-2.5 tabular-nums"><span className={r.conf < 0.8 ? 'text-[#7A4B06] font-semibold' : 'text-veg'}>{Math.round(r.conf * 100)}%</span></td>
                      <td className="px-2 py-2.5"><button onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} className="text-muted hover:text-[#B5462E]" aria-label={`Remove ${r.name}`}><Icon name="x" className="w-4 h-4" /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
