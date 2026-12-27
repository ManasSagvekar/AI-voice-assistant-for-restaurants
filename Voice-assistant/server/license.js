// Restaurant licence: links this server to its restaurant account in Supabase (managed from the
// admin app) and decides whether tablets and the staff dashboard may be used right now.
//
// The device signs in once as the restaurant (username + password); only the refresh token is kept,
// in the settings table. Access is re-checked every 10 seconds and on every voice request, which is
// also counted against the restaurant's rate limit. Only request counts leave this server: orders,
// bills and totals stay in the local database.
//
// A paid restaurant is never stopped mid-service by its own internet: while Supabase can't be
// reached, the last answer stands until the plan's end date. Going over the voice limit slows voice
// down (see `usage`) instead of closing the restaurant; only a manual suspension, an unpaid or
// expired plan, or an abuse flag closes it.
//
// Staff can sign this computer out of its restaurant (signOut), after which another restaurant can
// connect. onRestaurant(id) is told which restaurant's data to use (null when signed out).
//
// Without SUPABASE_URL and SUPABASE_ANON_KEY it runs standalone, always active, with the local STAFF_PIN.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { createSupabase, SupabaseError } from './supabase.js';

const POLL_MS = 10000;
const OFFLINE_AFTER_MS = 45000;
const HEARTBEAT_MS = 2 * 60e3; // no answer for this long counts as offline (shown to staff only)

export function createLicense(store, { url, anonKey, name = 'Restaurant', adminUrl = '', version = '', dashboardUrl = () => null, onBlock = () => {}, onRestaurant = () => {} }) {
  if (!url || !anonKey) {
    const standalone = { state: 'standalone', active: true, linked: true, name, offline: false, usage: 'ok' };
    return { licensed: false, status: () => standalone, start() {}, useVoice: async () => ({ ok: true, status: standalone }), accessToken: async () => null, beatSoon() {} };
  }

  const sb = createSupabase(url, anonKey);
  let session = null; // { token, expiresAt }
  let refreshing = null;
  let access = (() => { try { return JSON.parse(store.setting('license_access') || 'null'); } catch { return null; } })();
  let wasActive = null;
  let lastError = '';

  const linked = () => !!store.setting('license_refresh_token');

  // The latest time this computer has seen, kept on disk, so winding the clock back can't revive an
  // expired plan. A fresh answer from Supabase resets it, in case the clock had been set too far ahead.
  let latest = Number(store.setting('license_clock')) || 0;
  let savedAt = 0;
  function clock() {
    const now = Date.now();
    if (now > latest) latest = now;
    if (now - savedAt > 60000 || now < savedAt) { savedAt = now; store.setting('license_clock', String(latest)); }
    return latest;
  }

  function saveSession(s) {
    session = { token: s.access_token, expiresAt: Date.now() + s.expires_in * 1000 };
    store.setting('license_refresh_token', s.refresh_token); // Supabase rotates it on every refresh
  }
  async function token() {
    if (session && session.expiresAt - 60e3 > Date.now()) return session.token;
    refreshing ||= (async () => {
      try { saveSession(await sb.refresh(store.setting('license_refresh_token'))); }
      catch (e) { if (e.status === 400 || e.status === 401) unlink('the restaurant account signed this device out'); throw e; }
    })().finally(() => { refreshing = null; });
    await refreshing;
    return session.token;
  }

  function status() {
    if (!linked()) return { state: 'unlinked', active: false, linked: false, name, offline: false, usage: 'ok' };
    if (!access) return { state: 'offline', active: false, linked: true, name, offline: true, usage: 'ok' };
    // The last answer stands while Supabase can't be reached; the plan's end date is still enforced here.
    const now = clock();
    const offline = now - access.checkedAt > OFFLINE_AFTER_MS;
    const expired = !access.subscription_expires_at || Date.parse(access.subscription_expires_at) <= now;
    const active = !!access.allowed && !expired;
    const state = active ? 'active' : expired ? 'expired' : access.reason || 'suspended';
    // 'warn' from 80% of the voice limit, 'throttled' at the limit, for the rest of the window.
    // Databases without the soft-limit migration don't send these, and simply report 'ok'.
    const usage = access.throttled ? 'throttled' : access.warn ? 'warn' : 'ok';
    return { state, active, linked: true, name: access.name, offline, usage, until: access.subscription_expires_at };
  }
  function notify() {
    const s = status();
    if (wasActive && !s.active) onBlock(s);
    wasActive = s.active;
  }
  function setAccess(a) {
    if (a) { latest = Date.now(); savedAt = 0; }
    access = a ? { ...a, checkedAt: Date.now() } : null;
    store.setting('license_access', JSON.stringify(access));
    notify();
    onRestaurant(access ? access.restaurant_id || null : null);
  }
  function unlink(why) {
    console.log(`[license] Device unlinked: ${why}.`);
    store.setting('license_refresh_token', '');
    store.setting('staff_pin_cache', '');
    session = null;
    setAccess(null);
  }
  function logError(e) {
    if (e.message !== lastError) console.error('[license]', e.message);
    lastError = e.message;
  }

  // Tells the Admin dashboard this computer is on, every two minutes, with the remote dashboard's address
  // when it has one. Databases without the heartbeat migration answer 404; this then tries again only once an
  // hour. One without the remote-dashboard migration gets the heartbeat without the address.
  const startedAt = new Date().toISOString();
  let nextBeat = 0;
  let sendUrl = true;
  async function heartbeat(tok) {
    if (Date.now() < nextBeat) return;
    nextBeat = Date.now() + HEARTBEAT_MS;
    const beat = { p_version: String(version).slice(0, 40), p_started_at: startedAt };
    const url = dashboardUrl();
    try {
      if (url && sendUrl) {
        try { return await sb.rpc('device_heartbeat', { ...beat, p_dashboard_url: url }, tok); }
        catch (e) { if (e.status !== 404) throw e; sendUrl = false; }
      }
      await sb.rpc('device_heartbeat', beat, tok);
    } catch (e) { if (e.status === 404) nextBeat = Date.now() + 3600e3; }
  }
  // A new remote address goes to the portal at the next check (within 10 seconds), not in two minutes.
  const beatSoon = () => { nextBeat = 0; sendUrl = true; };

  async function check() {
    try {
      const tok = await token();
      const a = await sb.rpc('restaurant_access', {}, tok);
      lastError = '';
      if (a) { setAccess(a); heartbeat(tok); } else unlink('the restaurant account no longer exists');
    } catch (e) {
      if (linked()) logError(e);
      notify(); // the plan may have just reached its end date
    }
  }

  // Errors marked userFacing are about the credentials; anything else is configuration or network.
  const refuse = (status, message) => Object.assign(new SupabaseError(status, message), { userFacing: true });
  // A session for this username and password, or null. With ADMIN_URL the Admin app does the lookup, so
  // an owner's email is never handed to whoever asks for a username.
  async function signInAs(username, password) {
    if (adminUrl) {
      const r = await fetch(`${adminUrl.replace(/\/+$/, '')}/api/restaurant-session`, {
        method: 'POST', body: JSON.stringify({ username, password }), headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15000),
      });
      if (r.status === 401) return null;
      if (r.status === 429) throw refuse(429, 'Too many attempts. Wait a minute and try again.');
      if (!r.ok) throw new SupabaseError(r.status, `admin app ${r.status}`);
      return r.json();
    }
    const email = await sb.rpc('login_email', { p_username: username });
    if (!email) return null;
    try { return await sb.signIn(email, password); } catch (e) { if (e.status === 400) return null; throw e; }
  }
  async function link(username, password) {
    const s = await signInAs(username, password);
    if (!s) throw refuse(401, 'That username or password is not correct.');
    const a = await sb.rpc('restaurant_access', {}, s.access_token);
    if (!a) throw refuse(403, 'That account is not a restaurant account.');
    saveSession(s);
    setAccess(a);
    console.log(`[license] Linked to ${a.name}.`);
    return status();
  }

  // Whether these are the username and password of the restaurant this computer is signed in to.
  async function isOwner(username, password) {
    const s = await signInAs(username, password);
    if (!s) return false;
    const a = await sb.rpc('restaurant_access', {}, s.access_token);
    sb.signOut(s.access_token).catch(() => {}); // this check needs no session of its own
    return !!a && !!access && a.restaurant_id === access.restaurant_id;
  }

  // Ends this computer's restaurant session, here and (when reachable) in Supabase.
  async function signOut() {
    const s = session;
    unlink('signed out from the staff dashboard');
    if (s) await sb.signOut(s.token).catch(() => {});
  }

  // The PIN is checked by Supabase. Each PIN it accepts is remembered here as a salted scrypt hash, so
  // staff can still sign in while the internet is down: for up to PIN_OFFLINE_MS since that PIN was
  // last accepted online, and only while the plan is still active. A PIN changed in the admin app
  // replaces it at the next online sign-in.
  const PIN_OFFLINE_MS = 14 * 864e5;
  const pinHash = (pin, salt) => scryptSync(pin, Buffer.from(salt, 'hex'), 32).toString('hex');
  function rememberPin(pin) {
    const salt = randomBytes(16).toString('hex');
    store.setting('staff_pin_cache', JSON.stringify({ salt, hash: pinHash(pin, salt), at: Date.now() }));
  }
  // The remembered PIN, while it may still be used offline.
  function cachedPin() {
    let c = null;
    try { c = JSON.parse(store.setting('staff_pin_cache') || 'null'); } catch { /* none */ }
    return c && c.salt && c.hash && clock() - c.at <= PIN_OFFLINE_MS && status().active ? c : null;
  }
  function cachedPinOk(pin) {
    const c = cachedPin();
    return !!c && timingSafeEqual(Buffer.from(pinHash(pin, c.salt), 'hex'), Buffer.from(c.hash, 'hex'));
  }
  async function verifyPin(pin) {
    if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) return false;
    let ok;
    try { ok = (await sb.rpc('verify_staff_pin', { p_pin: pin }, await token())) === true; } catch (e) {
      // Supabase can't be reached (status 0) or is failing (5xx): fall back to the remembered PIN.
      if ((!(e instanceof SupabaseError) || e.status === 0 || e.status >= 500) && cachedPin()) {
        const offline = cachedPinOk(pin);
        if (offline) console.log('[license] Staff signed in offline with the remembered PIN.');
        return offline;
      }
      throw e;
    }
    if (ok) rememberPin(pin);
    else {
      if (cachedPinOk(pin)) store.setting('staff_pin_cache', ''); // the PIN was changed in the admin app
      check(); // a refusal can also mean the service was just suspended
    }
    return ok;
  }

  // Counts one voice request. Returns ok: false when the restaurant is (or has just become) blocked,
  // and capped: true (with the service still active) when voice is paused for the rest of the window.
  async function useVoice(kind) {
    if (!status().active) return { ok: false, status: status() };
    // Three times the limit in one window flags the restaurant for abuse and revokes access, and the
    // tablets are open to anyone on the network. So this server stops counting at twice the limit and
    // pauses voice until the window resets: guests can never get their own restaurant locked out.
    // (Only with the soft-limit migration, which reports usage per window.)
    if (access && 'throttled' in access && access.limit > 0 && access.usage >= access.limit * 2) return { ok: false, capped: true, status: status() };
    try {
      setAccess(await sb.rpc('increment_usage', { p_restaurant_id: access.restaurant_id, p_kind: kind }, await token()));
      lastError = '';
    } catch (e) {
      logError(e);
      if (e instanceof SupabaseError && e.status >= 400 && e.status < 500) await check();
      // Otherwise Supabase is unreachable: serve on the last known status.
    }
    const s = status();
    return { ok: s.active, status: s };
  }

  function start() {
    if (linked() && access && access.restaurant_id) onRestaurant(access.restaurant_id);
    wasActive = status().active;
    if (linked()) check();
    setInterval(() => linked() && check(), POLL_MS).unref();
  }

  // The restaurant's session token, for the Admin app's assistant route; null when not signed in or offline.
  const accessToken = async () => { if (!linked() || !status().active) return null; try { return await token(); } catch { return null; } };

  return { licensed: true, status, start, link, isOwner, signOut, verifyPin, useVoice, accessToken, beatSoon };
}
