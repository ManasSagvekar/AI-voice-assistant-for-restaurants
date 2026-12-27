// Claude as the assistant's ear: it turns loose speech (Hindi, Marathi, Hinglish, mishearings) into the
// same tool calls the built-in pattern matcher makes. The calls go through validateCall() and the usual
// code exactly like the matcher's, so Claude never sets a price or writes to the database.
//
// The Anthropic key is never on this computer. Requests go to the Admin app's /api/assistant, signed with
// the restaurant's own session. Without ADMIN_URL, a session, or an answer within a few seconds, intents()
// returns null and the pattern matcher takes over, so guests are never left waiting on the internet.
import { allowedMods } from '../shared/engine.js';

const TIMEOUT_MS = 9000;
const PAUSE_AFTER_FAIL_MS = 60e3;      // after a failure, use the matcher for a minute before trying again
const PAUSE_NOT_SET_UP_MS = 10 * 60e3; // the Admin app has no Anthropic key yet

export function createBrain({ adminUrl, accessToken, enabled = true, fetchImpl = fetch, log = console } = {}) {
  const url = adminUrl ? `${adminUrl.replace(/\/+$/, '')}/api/assistant` : '';
  let pausedUntil = 0;
  let lastNote = '';
  const note = (msg) => { if (msg !== lastNote) log.warn(`[assistant] ${msg}`); lastNote = msg; };

  const on = () => !!(enabled && url);

  // The menu as Claude needs it: ids, names in every language the restaurant entered, sizes and the
  // preparation requests each dish takes. No prices: those stay here.
  const menuFor = (menu) => menu.filter((m) => m.available).map((m) => ({
    id: m.id,
    name: [m.name, m.nameHi, m.nameMr].filter(Boolean).join(' / '),
    category: m.category,
    ...(m.diet === 'veg' || m.diet === 'nonveg' ? { veg: m.diet === 'veg' } : {}),
    sizes: (m.sizes || []).map((s) => ({ id: s.id, label: s.label })),
    mods: allowedMods(m),
  }));

  // Claude's calls in the matcher's shape. A null size means "not said", which the matcher leaves out.
  function toCalls(list) {
    if (!Array.isArray(list)) return null;
    const calls = [];
    for (const c of list.slice(0, 10)) {
      if (!c || typeof c.tool !== 'string' || !c.args || typeof c.args !== 'object' || Array.isArray(c.args)) continue;
      const args = { ...c.args };
      if (c.tool === 'add_to_cart' && args.size == null) delete args.size;
      calls.push({ tool: c.tool, args });
    }
    return calls.length ? calls : null;
  }

  // Tool calls for what the guest said, or null to use the pattern matcher.
  async function intents({ text, menu, cart }) {
    if (!on() || Date.now() < pausedUntil) return null;
    const token = await accessToken();
    if (!token) return null;
    const items = menuFor(menu);
    if (!items.length) return null;
    try {
      const r = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ text, menu: items, cart: cart.map((l) => ({ item_id: l.itemId, qty: l.qty })) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (r.status === 503) { pausedUntil = Date.now() + PAUSE_NOT_SET_UP_MS; note('Claude is not set up in the Admin app (no ANTHROPIC_API_KEY). Using the built-in matcher.'); return null; }
      if (!r.ok) { pausedUntil = Date.now() + PAUSE_AFTER_FAIL_MS; note(`Claude unavailable (${r.status}). Using the built-in matcher for a minute.`); return null; }
      const body = await r.json();
      lastNote = '';
      return toCalls(body.calls);
    } catch (e) {
      pausedUntil = Date.now() + PAUSE_AFTER_FAIL_MS;
      note(`Claude unreachable (${e.name === 'TimeoutError' ? 'timed out' : e.message}). Using the built-in matcher for a minute.`);
      return null;
    }
  }

  return { intents, on, status: () => (!on() ? 'off' : Date.now() < pausedUntil ? 'fallback' : 'on') };
}
