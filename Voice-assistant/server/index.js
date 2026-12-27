// Shared backend for the two Crisp apps: the customer tablet app (customer-app/, served at /table/:n)
// and the staff dashboard (staff-app/, served at /restaurant). One process, one SQLite database, with live
// updates pushed to both over Server-Sent Events.
import http from 'node:http';
import https from 'node:https';
import { readFile, mkdir } from 'node:fs/promises';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.js';
import { createAssistant } from './assistant.js';
import { createBrain } from './brain.js';
import { createWhisper } from './whisper.js';
import { createVoicebox } from './voicebox.js';
import { createLicense } from './license.js';
import { createBackups } from './backup.js';
import { createRemote } from './remote.js';
import { validateCall, CATEGORIES, ALLERGEN_KEYS, MODIFIERS, UNDO_MS, RATE_LIMIT, CURRENCIES, setMenuMeta, fmt, hasSizes, sizeId, modifierSettings, describeSplit } from '../shared/engine.js';
import { createPhotos } from './photos.js';
import { createPrinters } from './printer.js';
import { healthChecks } from './health.js';
import { createTls, networkAddresses } from './tls.js';
import { isLang } from '../shared/i18n.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Shown on the Admin dashboard: the package version and, in a git checkout, the commit.
const APP_VERSION = (() => {
  let v = '';
  try { v = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch { /* unreadable */ }
  try { v += '+' + execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).toString().trim(); } catch { /* not a git checkout */ }
  return v;
})();
try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* no .env file; use the real environment */ }
const PORT = Number(process.env.PORT) || 3000;
// Where people reach this server, if that differs from PORT (e.g. behind the root `npm run dev` proxy).
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
// data/crisp.db, or data/flavoria.db on computers set up before the app was named Crisp.
const DB_FILE = process.env.DB_FILE || [path.join(ROOT, 'data', 'crisp.db'), path.join(ROOT, 'data', 'flavoria.db')].find(existsSync) || path.join(ROOT, 'data', 'crisp.db');
const SESSION_TTL = 12 * 3600e3;

await mkdir(path.dirname(DB_FILE), { recursive: true });
// Orders, certificate keys and the licence token live in this folder. Folders under C:\ are open to
// every account on a Windows computer by default, so this one is limited to this account and administrators.
function lockFolder(dir) {
  try {
    if (process.platform !== 'win32') return chmodSync(dir, 0o700);
    // Full paths: a different program with the same name can come first on the PATH (Git has its own whoami).
    const tool = (name) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name);
    const acl = spawnSync(tool('icacls.exe'), [dir], { encoding: 'utf8' }).stdout || '';
    if (!/Authenticated Users|BUILTIN\\Users|Everyone/i.test(acl)) return;
    // The account's id, not its name: a name can match the computer's own name and lock this account out.
    const sid = /S-1-[\d-]+/.exec(spawnSync(tool('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).stdout || '')?.[0];
    if (!sid) return console.error('[security] Could not restrict the data folder: this account could not be identified.');
    const done = spawnSync(tool('icacls.exe'), [dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', '/Q'], { encoding: 'utf8' });
    if (done.status !== 0) console.error('[security] Could not restrict the data folder:', (done.stderr || done.stdout).trim());
  } catch (e) { console.error('[security] Could not restrict the data folder:', e.message); }
}
lockFolder(path.dirname(DB_FILE));
// DB_FILE holds this computer's link to its restaurant account (and, standalone, everything else).
// Each linked restaurant keeps its menu, orders and tables in its own file under data/restaurants/,
// so signing out of one restaurant and connecting another never mixes their data. `store` always
// points at the restaurant in use.
const deviceStore = createStore(DB_FILE);
const RESTAURANT_DIR = path.join(path.dirname(DB_FILE), 'restaurants');
// Dish photos found for imported menus, served at /media/.
const MEDIA_DIR = path.join(path.dirname(DB_FILE), 'media');
const photos = createPhotos(MEDIA_DIR);
let current = deviceStore;
let currentRestaurant = null;
const store = new Proxy({}, { get: (_, key) => current[key] });
const assistant = createAssistant(store);
const whisper = createWhisper(ROOT);
const voicebox = createVoicebox();
const transcribeStamps = new Map(); // table -> timestamps, caps GPU work per tablet
const TRANSCRIBE_LIMIT = 12;
const speakStamps = new Map(); // table -> timestamps for spoken replies
const SPEAK_LIMIT = 30;
// Over the restaurant's voice limit, each table gets one voice turn every SLOW_MS instead of being
// cut off; ordering by touch and the staff dashboard are never limited.
const SLOW_MS = 20000;
const slowStamps = new Map(); // table -> last voice turn allowed while throttled
const slowTickets = new Map(); // table -> a transcribed turn whose assistant call may follow
function slowLane(table, { ticket = false } = {}) {
  if (license.status().usage !== 'throttled') return 0;
  if (ticket && Date.now() - (slowTickets.get(table) || 0) < 30000) { slowTickets.delete(table); return 0; }
  const wait = (slowStamps.get(table) || 0) + SLOW_MS - Date.now();
  if (wait > 0) return Math.ceil(wait / 1000);
  slowStamps.set(table, Date.now());
  return 0;
}
const tableList = (count) => Array.from({ length: count }, (_, i) => 'T' + (i + 1));
const envTableCount = Number(process.env.TABLE_COUNT);
let TABLE_COUNT, TABLES;
// The restaurant's table count, currency and menu sections, read again whenever the restaurant changes.
function loadRestaurantSettings() {
  setMenuMeta(store.menuMeta());
  const saved = Number(store.setting('table_count'));
  TABLE_COUNT = Number.isInteger(saved) && saved >= 1 && saved <= 99
    ? saved
    : Number.isInteger(envTableCount) && envTableCount >= 1 && envTableCount <= 99 ? envTableCount : 8;
  TABLES = tableList(TABLE_COUNT);
  store.setting('table_count', String(TABLE_COUNT));
}
loadRestaurantSettings();

// Opens the data of the restaurant this computer is signed in to (none: the device database).
function useRestaurantData(id) {
  if (id === currentRestaurant) return;
  const previous = current;
  if (id) {
    if (!/^[\w-]{1,64}$/.test(id)) throw new Error('Unexpected restaurant id.');
    mkdirSync(RESTAURANT_DIR, { recursive: true });
    const file = path.join(RESTAURANT_DIR, `${id}.db`);
    // The first restaurant linked before data was kept per restaurant takes the existing data with it.
    if (!existsSync(file) && !deviceStore.setting('restaurant_data_moved')) {
      deviceStore.backupTo(file);
      deviceStore.setting('restaurant_data_moved', id);
    }
    current = createStore(file);
    current.setting('license_refresh_token', ''); // the link lives in the device database only
    current.setting('license_access', '');
  } else current = deviceStore;
  currentRestaurant = id;
  // Requests already running may still be using the previous file, so it closes once they've had
  // time to finish (no request lasts longer than the server's 15-second limit).
  if (previous !== deviceStore) setTimeout(() => previous.db.close(), 30000).unref();
  loadRestaurantSettings();
  assistant.reset();
  for (const map of [transcribeStamps, speakStamps, slowStamps, slowTickets]) map.clear();
  for (const c of clients) c.res.end();
  clients.clear();
  if (id) console.log(`[license] Restaurant data: ${path.join(RESTAURANT_DIR, `${id}.db`)}`);
}

// ---------- restaurant licence (admin app) ----------
// Suspending, flagging or an unpaid plan closes every staff session and live screen at once.
const license = createLicense(deviceStore, {
  url: process.env.SUPABASE_URL, anonKey: process.env.SUPABASE_ANON_KEY, name: process.env.RESTAURANT_NAME || 'Restaurant', adminUrl: process.env.ADMIN_URL, version: APP_VERSION,
  dashboardUrl: () => remote.url(), // the remote dashboard's address, for the Admin portal's link
  onRestaurant: (id) => useRestaurantData(id),
  onBlock: (s) => {
    store.dropAllSessions();
    for (const c of clients) c.res.end();
    clients.clear();
    console.log(`[license] Service ${s.state}: staff sessions and live screens closed.`);
  },
});
// Claude understands guests' speech when the Admin app is set up for it (ADMIN_URL and an Anthropic key
// there); otherwise, or when it is slow or offline, the built-in pattern matcher does. ASSISTANT_AI=off
// keeps everything on this computer.
const brain = createBrain({ adminUrl: process.env.ADMIN_URL, accessToken: () => license.accessToken(), enabled: process.env.ASSISTANT_AI !== 'off' && license.licensed });
const suspended = (res, s) => send(res, 403, { error: 'service_suspended', state: s.state });

// ---------- staff PIN ----------
// Licensed: the 6-digit PIN set in the admin app, checked by Supabase. Standalone: STAFF_PIN, or a
// random PIN made on first start and shown once. There is no default PIN.
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
function standalonePin() {
  if (process.env.STAFF_PIN) return sha(process.env.STAFF_PIN);
  const saved = deviceStore.setting('staff_pin_hash');
  if (saved && saved !== sha('1801')) return saved; // 1801 was the old built-in default
  const pin = String(randomInt(100000, 1000000));
  console.log(`\n  New staff PIN: ${pin}  (shown once. To choose your own, set STAFF_PIN)\n`);
  return sha(pin);
}
const pinHash = license.licensed ? sha(randomBytes(32)) : standalonePin();
if (!license.licensed) deviceStore.setting('staff_pin_hash', pinHash);
const pinOk = (pin) => timingSafeEqual(Buffer.from(sha(pin), 'hex'), Buffer.from(pinHash, 'hex'));

// ---------- staff and roles ----------
// The restaurant PIN (above) signs in as the owner. Everyone else has a personal 6-digit PIN, made
// in the dashboard's Staff tab and kept per restaurant as a keyed hash. Roles decide what each may do;
// a waiter can still give a discount, void or refund when a manager types their PIN to approve it.
const OWNER = { id: 'owner', name: 'Owner', role: 'owner' };
const ROLES = ['owner', 'manager', 'waiter', 'kitchen'];
const CAN = {
  owner: ['orders', 'tables', 'menu', 'items86', 'discount', 'void', 'refund', 'settings', 'staff', 'reports', 'security'],
  manager: ['orders', 'tables', 'menu', 'items86', 'discount', 'void', 'refund', 'settings', 'reports', 'security'],
  waiter: ['orders', 'tables', 'items86'],
  kitchen: ['orders', 'items86'],
};
const can = (who, perm) => !!who && (CAN[who.role] || []).includes(perm);
const STAFF_PIN = /^\d{6}$/;
function pinKey(pin) {
  let secret = store.setting('staff_pin_secret');
  if (!secret) { secret = randomBytes(32).toString('hex'); store.setting('staff_pin_secret', secret); }
  return createHmac('sha256', secret).update(pin).digest('hex');
}
const isOwnerPin = async (pin) => (license.licensed ? await license.verifyPin(pin) : pinOk(pin));
// Who a PIN belongs to, or null.
async function staffFor(pin) {
  if (typeof pin !== 'string' || !pin || pin.length > 32) return null;
  if (STAFF_PIN.test(pin)) { const m = store.staffByPinKey(pinKey(pin)); if (m) return m; }
  return (await isOwnerPin(pin)) ? OWNER : null;
}
const staffOf = (req) => { const t = cookies(req).flv_staff; return t ? store.sessionOf(sha(t)) : null; };
// The client's address. Behind the root `npm run dev` proxy every request arrives from 127.0.0.1, so
// X-Forwarded-For is believed only from a loopback peer (anyone else could forge it).
const LOOPBACK = /^(127\.|::1$|::ffff:127\.)/;
// Through the remote entrance (server/remote.js), Cloudflare names the visitor, and nobody counts as this computer.
const clientIp = (req) => {
  if (req.remote) return 'remote:' + (String(req.headers['cf-connecting-ip'] || '').trim().slice(0, 64) || 'unknown');
  const peer = req.socket.remoteAddress || '';
  const forwarded = LOOPBACK.test(peer) && req.headers['x-forwarded-for'];
  return forwarded ? String(forwarded).split(',').pop().trim() : peer;
};
const isThisComputer = (req) => !req.remote && LOOPBACK.test(clientIp(req));
// At most `max` events per key per window; returns the seconds to wait, or 0. Old keys are dropped so
// the map can't grow forever.
function limiter(max, windowMs = 60000) {
  const seen = new Map();
  return {
    allow(key) {
      const now = Date.now();
      if (seen.size > 5000) for (const [k, v] of seen) if (now - v[v.length - 1] > windowMs) seen.delete(k);
      const recent = (seen.get(key) || []).filter((t) => now - t < windowMs);
      if (recent.length >= max) { seen.set(key, recent); return Math.ceil((recent[0] + windowMs - now) / 1000); }
      recent.push(now); seen.set(key, recent);
      return 0;
    },
    clear: (key) => seen.delete(key),
  };
}
function perAddress(max, windowMs) {
  const l = limiter(max, windowMs);
  return { allow: (req) => l.allow(clientIp(req)), clear: (req) => l.clear(clientIp(req)) };
}
const loginAttempts = perAddress(5);
// Wrong guesses from every address together, for an attacker who keeps changing address.
const wrongGuesses = [];
const MAX_WRONG_GUESSES = 30;
const noteWrongGuess = () => { wrongGuesses.push(Date.now()); };
function tooManyWrongGuesses() {
  const cutoff = Date.now() - 60000;
  while (wrongGuesses.length && wrongGuesses[0] < cutoff) wrongGuesses.shift();
  return wrongGuesses.length >= MAX_WRONG_GUESSES;
}
const allowAttempt = (req) => !tooManyWrongGuesses() && !loginAttempts.allow(req);
// What one table may do: a guest in normal use stays far below these.
const tableWrites = limiter(180);
const tableOrders = limiter(6);
const tableCalls = limiter(10);
const tooFast = (res, wait, message) => send(res, 429, { error: message, retryAfter: wait }, { 'Retry-After': String(wait) });
// Counted voice requests per device, so one device (or one person on the network) can't spend the
// restaurant's voice allowance. A tablet in normal use stays far below this.
const voiceBudget = perAddress(40);
// A device on the network can take one new table every ten minutes, so nobody can quietly hold them
// all. This computer is exempt: it is where the restaurant tries things out.
const claimBudget = perAddress(1, 10 * 60e3);

// ---------- HTTPS ----------
// Browsers only allow the microphone on secure pages. Plain HTTP stays for this computer (and for the
// tablet setup page); everyone else is sent to HTTPS. HTTPS=off turns all of this off.
const HTTPS_PORT = Number(process.env.HTTPS_PORT) || 3443;
const tls = process.env.HTTPS === 'off' ? null : createTls(path.join(path.dirname(DB_FILE), 'tls'));
let httpsUp = false;
const PUBLIC_PORT = new URL(PUBLIC_URL).port || '80';
const secureUrl = (host, rest = '') => `https://${host}${HTTPS_PORT === 443 ? '' : `:${HTTPS_PORT}`}${rest}`;
const tabletAddresses = () => networkAddresses().map((ip) => ({ secure: secureUrl(ip), setup: `http://${ip}${PUBLIC_PORT === '80' ? '' : `:${PUBLIC_PORT}`}/tablet-setup` }));

// ---------- backups ----------
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(path.dirname(DB_FILE), 'backups');
const BACKUP_COPY_DIR = process.env.BACKUP_COPY_DIR || '';
const perRestaurant = (dir) => () => (dir && currentRestaurant ? path.join(dir, currentRestaurant) : dir);
const backups = createBackups(store, {
  dir: perRestaurant(BACKUP_DIR),
  copyDir: perRestaurant(BACKUP_COPY_DIR), keep: Number(process.env.BACKUP_KEEP) || 14,
  hour: /^\d{1,2}$/.test(process.env.BACKUP_HOUR || '') ? Number(process.env.BACKUP_HOUR) : 3,
});

// ---------- tablet settings (staff dashboard) ----------
// vad: 'normal', or 'noisy' for stricter speech detection and hold-to-talk in a loud room.
// voicePrivacy: 'standard', or 'offline' to keep all speech on this computer (no Google voices and
// no browser speech recognition).
const tabletSettings = () => ({
  vad: store.setting('tablet_vad') === 'noisy' ? 'noisy' : 'normal',
  voicePrivacy: store.setting('voice_privacy') === 'offline' ? 'offline' : 'standard',
});

// ---------- receipt printers ----------
const NO_PRINTERS = { kitchen: null, bill: null, autoKitchen: true, autoReceipt: false };
const printerConfig = () => { try { return { ...NO_PRINTERS, ...JSON.parse(store.setting('printers') || '{}') }; } catch { return NO_PRINTERS; } };
const printers = createPrinters({ config: printerConfig, onChange: () => broadcast() });
const orderById = (orderId) => store.recentOrders().find((o) => o.id === orderId);

// ---------- live updates (SSE) ----------
const clients = new Set();
// Snapshots without the menu: it is the largest part and rarely changes, so each screen is sent it
// on connecting and again only when it changes (see broadcast).
const menuPart = () => ({ menu: store.menu(), meta: { ...store.menuMeta(), modifierList: modifierSettings() } });
const tableSnapshot = (t) => ({ table: t, cart: store.cart(t), note: store.note(t), orders: store.tableOrders(t), requests: store.requests(t), usage: assistant.usage(t), now: Date.now() });
const adminSnapshot = () => ({
  tables: TABLES, photosPending, claims: store.claims(), orders: store.recentOrders(), requests: store.requests(), security: store.security(),
  payments: store.payments(), cancelled: store.cancelledOrders(), unpaid: store.unpaidTotals(), discounts: store.discounts(),
  printers: printers.state(), printerSettings: printerConfig(),
  occupancy: store.tableStatuses(TABLES), settings: tabletSettings(),
  allergenLog: store.allergenLog(), undoMs: UNDO_MS,
  carts: Object.fromEntries(TABLES.map((t) => [t, store.cart(t).reduce((s, l) => s + l.qty, 0)])), now: Date.now(),
});
let pending = null;
function broadcast() {
  if (pending) return;
  pending = setTimeout(() => {
    pending = null;
    let admin = null;
    const perTable = new Map();
    const menuJson = JSON.stringify(menuPart());
    for (const c of clients) {
      if (c.role === 'table' && !TABLES.includes(c.table)) {
        c.res.end();
        clients.delete(c);
        continue;
      }
      let data;
      if (c.role === 'table') {
        if (!perTable.has(c.table)) perTable.set(c.table, JSON.stringify(tableSnapshot(c.table)));
        data = perTable.get(c.table);
      } else data = admin || (admin = JSON.stringify(adminSnapshot()));
      // The menu goes along only to screens that don't have this version of it yet.
      if (c.menuJson !== menuJson) { data = `${data.slice(0, -1)},${menuJson.slice(1)}`; c.menuJson = menuJson; }
      c.res.write(`event: snapshot\ndata: ${data}\n\n`);
    }
  }, 40);
}
// Live connections are limited per device and overall, so nobody can exhaust the server with them.
const streamsFrom = new Map();
const MAX_STREAMS_PER_DEVICE = 8;
const MAX_STREAMS = 400;
function openStream(req, res, client) {
  const ip = clientIp(req);
  const open = streamsFrom.get(ip) || 0;
  if (clients.size >= MAX_STREAMS || (open >= MAX_STREAMS_PER_DEVICE && !isThisComputer(req))) return send(res, 429, { error: 'Too many live connections.' }, { 'Retry-After': '30' });
  streamsFrom.set(ip, open + 1);
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const menuJson = JSON.stringify(menuPart());
  res.write(`retry: 2000\nevent: snapshot\ndata: ${JSON.stringify({ ...(client.role === 'table' ? tableSnapshot(client.table) : adminSnapshot()), ...JSON.parse(menuJson) })}\n\n`);
  const c = { res, ...client, menuJson };
  clients.add(c);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(ping); clients.delete(c);
    const left = (streamsFrom.get(ip) || 1) - 1;
    if (left > 0) streamsFrom.set(ip, left); else streamsFrom.delete(ip);
  });
}
setInterval(() => clients.size && broadcast(), 30000); // keeps "x min ago" labels and rate-limit counters fresh

// ---------- http helpers ----------
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data: https://images.unsplash.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'none'",
};
const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...headers });
  res.end(JSON.stringify(body));
};
const redirect = (res, status, location) => { res.writeHead(status, { Location: location, 'Cache-Control': 'no-store', ...SECURITY_HEADERS }); res.end(); };
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (msg) => { throw new HttpError(400, msg); };

async function readJson(req) {
  if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Send JSON.');
  let size = 0; const chunks = [];
  for await (const ch of req) { size += ch.length; if (size > 256 * 1024) throw new HttpError(413, 'Request too large.'); chunks.push(ch); }
  let body;
  try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { throw new HttpError(400, 'Invalid JSON.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Send a JSON object.');
  return body;
}
async function readAudio(req, maxBytes) {
  if (!/^application\/octet-stream\b/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Send 16 kHz mono 16-bit PCM.');
  let size = 0; const chunks = [];
  for await (const ch of req) { size += ch.length; if (size > maxBytes) throw new HttpError(413, 'Recording too long.'); chunks.push(ch); }
  if (!size || size % 2) throw new HttpError(400, 'Empty or malformed recording.');
  return Buffer.concat(chunks);
}
const decoded = (v) => { try { return decodeURIComponent(v); } catch { return ''; } };
const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decoded(v.join('='))]));
const isStaff = (req) => !!staffOf(req);
const isSecure = (req) => !!req.remote || !!req.socket.encrypted || (LOOPBACK.test(req.socket.remoteAddress || '') && req.headers['x-forwarded-proto'] === 'https');
const secureCookie = (req) => (isSecure(req) ? '; Secure' : '');
// Which table this device holds. Staff may open any table's screen without holding it.
const TABLE_TOKEN_TTL = 365 * 864e5;
const deviceToken = (req) => { const t = cookies(req).flv_table; return t ? sha(t) : null; };
function holdsTable(req, table) {
  const claim = store.claimOf(table);
  const token = deviceToken(req);
  return !!claim && !!token && claim.tokenHash === token;
}
const mayUseTable = (req, table) => {
  if (isStaff(req)) return true;
  if (!holdsTable(req, table)) return false;
  store.touchClaim(table);
  return true;
};
// Only addresses this server is really reached by. A website pointing its own name at this computer
// (DNS rebinding) sends that name as the Host, and is refused here.
const OWN_HOSTS = new Set(['localhost', '::1', os.hostname().toLowerCase(), new URL(PUBLIC_URL).hostname.toLowerCase(), ...(process.env.ALLOWED_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)]);
const PRIVATE_IP = /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)(\d{1,3}\.)*\d{1,3}$/;
function hostAllowed(req) {
  if (req.remote) return !!remote.host() && String(req.headers.host || '').toLowerCase() === remote.host();
  const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return OWN_HOSTS.has(host) || PRIVATE_IP.test(host) || host.endsWith('.local');
}
const sameOrigin = (req) => { try { return !req.headers.origin || new URL(req.headers.origin).host === req.headers.host; } catch { return false; } };

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.avif': 'image/avif', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.crt': 'application/x-x509-ca-cert',
  '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.onnx': 'application/octet-stream' };
// The customer and staff apps each keep their own HTML + client source; only the built
// JS/CSS bundle output and the backend below are shared between them.
const CUSTOMER_PUBLIC = path.join(ROOT, 'customer-app', 'public');
const STAFF_PUBLIC = path.join(ROOT, 'staff-app', 'public');
const ASSETS = path.join(ROOT, 'public', 'assets');
async function serveFile(res, base, rel, cache = 'no-cache') {
  const file = path.join(base, rel);
  if (!file.startsWith(base + path.sep) || rel.includes(':')) return send(res, 404, { error: 'Not found' }); // ':' opens Windows file streams
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': cache, ...SECURITY_HEADERS });
    res.end(body);
  } catch { send(res, 404, { error: 'Not found' }); }
}

// ---------- validation for staff edits ----------
const CAT_IDS = CATEGORIES.map((c) => c.id).filter((c) => c !== 'all' && c !== 'specials');
const MEALS = ['breakfast', 'lunch', 'dinner'];
const str = (v, max, field) => (typeof v === 'string' && v.trim().length > 0 && v.length <= max ? v.trim() : bad(`${field} must be 1-${max} characters.`));
const money = (v) => (typeof v === 'number' && isFinite(v) && v >= 0.5 && v <= 100000 ? Math.round(v * 100) / 100 : bad('Price must be between 0.50 and 100,000.'));
// Sizes as sent by staff, or null for a dish with one price. Two to six, with different names.
function sizeList(v) {
  if (v === null || (Array.isArray(v) && !v.length)) return null;
  if (!Array.isArray(v) || v.length < 2 || v.length > 6) bad('A dish needs 2 to 6 sizes, or none.');
  const sizes = v.map((sz) => ({ id: sizeId(str(sz && sz.label, 24, 'Size name')), label: str(sz.label, 24, 'Size name'), price: money(sz.price) }));
  if (sizes.some((sz) => !sz.id) || new Set(sizes.map((sz) => sz.id)).size !== sizes.length) bad('Each size needs its own name.');
  return sizes;
}
const percent = (v, label) => (typeof v === 'number' && isFinite(v) && v >= 0 && v <= 50 ? Math.round(v * 1000) / 1000 : bad(`${label} must be between 0 and 50 percent.`));
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
function billingDetails(body) {
  return {
    taxRate: percent(body.taxRate, 'Tax'), serviceRate: percent(body.serviceRate, 'Service charge'), taxIncluded: body.taxIncluded === true,
    taxLabel: text(body.taxLabel, 16) || 'Tax', address: text(body.address, 200), taxId: text(body.taxId, 40), footer: text(body.footer, 120),
    // GST: show the tax as equal central and state halves (CGST and SGST), with the SAC code.
    taxSplit: body.taxSplit === true, sac: text(body.sac, 10).replace(/[^0-9]/g, ''),
    invoicePrefix: text(body.invoicePrefix, 6).toUpperCase().replace(/[^A-Z0-9-]/g, ''),
  };
}
// How a table paid. The method is required by the dashboard; older screens that don't send one record 'other'.
const PAY_METHODS = ['cash', 'card', 'upi', 'other'];
function paymentDetails(body) {
  const method = body.method === undefined ? 'other' : PAY_METHODS.includes(body.method) ? body.method : bad('Unknown payment method.');
  const tip = body.tip === undefined || body.tip === null || body.tip === 0 ? 0
    : typeof body.tip === 'number' && isFinite(body.tip) && body.tip > 0 && body.tip <= 100000 ? Math.round(body.tip * 100) / 100 : bad('Tip must be between 0 and 100,000.');
  return { method, tip };
}
// Receipt printers: a private network address (printers sit on the restaurant's own network), the
// port (9100 on nearly all of them) and the paper width in characters.
const PRINTER_HOST = /^((10|127)\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|[a-z0-9-]{1,63}(\.local)?)$/i;
function printerDetails(body) {
  const one = (v, label) => {
    if (!v || !v.host) return null;
    const host = String(v.host).trim();
    if (!PRINTER_HOST.test(host)) bad(`${label}: use the printer's address on this network, like 192.168.1.50.`);
    const port = v.port === undefined || v.port === '' ? 9100 : Number(v.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) bad(`${label}: the port is a number, usually 9100.`);
    const width = [32, 42, 48].includes(Number(v.width)) ? Number(v.width) : 48;
    return { host, port, width };
  };
  return { kitchen: one(body.kitchen, 'Kitchen printer'), bill: one(body.bill, 'Bill printer'), autoKitchen: body.autoKitchen !== false, autoReceipt: body.autoReceipt === true };
}
// An amount of money typed by staff: 0 to 10,000,000, rounded to cents.
const cash = (v, label) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && isFinite(n) && n >= 0 && n <= 1e7 ? Math.round(n * 100) / 100 : bad(`${label} must be an amount from 0 to 10,000,000.`);
};
const tableName = (t) => `Table ${t.slice(1)}`;
function discountDetails(body) {
  const kind = ['percent', 'amount'].includes(body.kind) ? body.kind : bad('Choose a percentage or an amount.');
  const value = kind === 'percent'
    ? (typeof body.value === 'number' && body.value > 0 && body.value <= 100 ? Math.round(body.value * 100) / 100 : bad('A discount is from 0.01 to 100 percent.'))
    : cash(body.value, 'Discount');
  if (!value) bad('Enter the discount.');
  return { kind, value, reason: text(body.reason, 120) || bad('Give a reason for the discount.') };
}
// A staff member's name, role and (optionally) the 6-digit PIN typed for them. A PIN must belong to
// nobody else, including the owner's restaurant PIN.
async function staffDetails(body, before) {
  const name = body.name === undefined && before ? before.name : str(body.name, 40, 'Name');
  const role = body.role === undefined && before ? before.role : ROLES.includes(body.role) ? body.role : bad('Choose a role.');
  let pin = null;
  if (typeof body.pin === 'string' && body.pin) {
    pin = STAFF_PIN.test(body.pin) ? body.pin : bad('A PIN is 6 digits.');
    if (store.pinKeyTaken(pinKey(pin), before ? before.id : '') || (await isOwnerPin(pin))) bad('That PIN is already in use. Choose another.');
  }
  return { name, role, pin };
}
async function freshPin() {
  for (let i = 0; i < 50; i++) {
    const pin = String(randomInt(100000, 1000000));
    if (!store.pinKeyTaken(pinKey(pin)) && !(await isOwnerPin(pin).catch(() => false))) return pin;
  }
  throw new HttpError(500, 'Could not make a new PIN. Try again.');
}

// The owner's modifier settings: { key: { on, price } } for any of the built-in modifiers.
function modifierPatch(body) {
  if (!body.modifiers || typeof body.modifiers !== 'object' || Array.isArray(body.modifiers)) bad('Send the modifier settings.');
  const saved = { ...(store.menuMeta().modifiers || {}) };
  for (const [key, v] of Object.entries(body.modifiers)) {
    if (!Object.hasOwn(MODIFIERS, key) || !v || typeof v !== 'object') bad('Unknown modifier.');
    const price = MODIFIERS[key].price > 0 ? (typeof v.price === 'number' && isFinite(v.price) && v.price >= 0 && v.price <= 100000 ? Math.round(v.price * 100) / 100 : bad('Price must be between 0 and 100,000.')) : 0;
    saved[key] = { on: v.on === true, price };
  }
  return saved;
}
function itemPatch(body, itemId) {
  const p = {};
  if ('sizes' in body) {
    p.sizes = sizeList(body.sizes);
    if (p.sizes) p.price = Math.min(...p.sizes.map((sz) => sz.price));
  } else if ('price' in body) {
    if (hasSizes(store.item(itemId))) bad('This dish has sizes. Change the price of each size in Details.');
    p.price = money(body.price);
  }
  if ('available' in body) p.available = body.available === true;
  if ('diet' in body) p.diet = ['veg', 'nonveg'].includes(body.diet) ? body.diet : bad('Diet must be veg or nonveg.');
  for (const k of ['vegan', 'gf', 'chefSpecial', 'jain', 'halal', 'allergensChecked']) if (k in body) p[k] = body[k] === true;
  if ('spicy' in body) p.spicy = [0, 1, 2, 3].includes(body.spicy) ? body.spicy : bad('Spice level must be 0-3.');
  if ('allergens' in body) {
    p.allergens = Array.isArray(body.allergens) && body.allergens.every((a) => ALLERGEN_KEYS.includes(a)) ? [...new Set(body.allergens)] : bad('Unknown allergen.');
  }
  // The dish the assistant suggests once alongside this one, chosen by the owner.
  if ('pairWith' in body) {
    p.pairWith = body.pairWith === null ? null
      : typeof body.pairWith === 'string' && body.pairWith !== itemId && store.item(body.pairWith) ? body.pairWith : bad('Pick another dish from the menu.');
  }
  for (const [k, label] of [['nameHi', 'Hindi name'], ['nameMr', 'Marathi name']]) {
    if (k in body) p[k] = typeof body[k] === 'string' && body[k].length <= 80 ? body[k].trim() : bad(`${label} must be up to 80 characters.`);
  }
  if (!Object.keys(p).length) bad('Nothing to update.');
  return p;
}
function newItem(r, categories) {
  const sizes = sizeList(r.sizes ?? null);
  return {
    name: str(r.name, 80, 'Name'), desc: typeof r.desc === 'string' ? r.desc.slice(0, 200) : '',
    price: sizes ? Math.min(...sizes.map((sz) => sz.price)) : money(r.price), ...(sizes ? { sizes } : {}),
    category: categories.has(r.category) ? r.category : bad('Unknown category.'),
    // Other names guests may use for the dish ("chapati" for "Tandoori Roti / Chapati").
    aliases: Array.isArray(r.aliases) ? r.aliases.filter((a) => typeof a === 'string' && a.length >= 2 && a.length <= 60).slice(0, 6) : [],
    diet: r.diet === 'nonveg' ? 'nonveg' : 'veg', vegan: r.vegan === true && r.diet !== 'nonveg', gf: r.gf === true,
    spicy: [0, 1, 2, 3].includes(r.spicy) ? r.spicy : 0,
    meals: Array.isArray(r.meals) && r.meals.length && r.meals.every((m) => MEALS.includes(m)) ? [...new Set(r.meals)] : bad('Pick at least one meal time.'),
    // Inferred from the menu text, so the kitchen still has to confirm them in Menu Control.
    allergens: Array.isArray(r.allergens) ? [...new Set(r.allergens.filter((a) => ALLERGEN_KEYS.includes(a)))] : [], allergensChecked: false,
  };
}

// Photos for newly published dishes are found one at a time after publishing (see server/photos.js);
// each appears on the tablets as it arrives. A photo only lands on the restaurant that asked for it.
let photoQueue = Promise.resolve();
let photosPending = 0;
function addPhotos(dishes) {
  const restaurant = currentRestaurant;
  photosPending += dishes.length;
  photoQueue = photoQueue.then(() => photos.findAll(dishes, (dish, photo) => {
    photosPending--;
    if (photo && currentRestaurant === restaurant && store.item(dish.id)) {
      store.updateItem(dish.id, { img: photo.img, imgCredit: photo.credit, imgSource: photo.source });
    }
    broadcast();
  })).catch((e) => console.error('[photos]', e.message));
}

// Counts one voice request against the restaurant's allowance, or answers the request itself and
// returns false: 429 when this device or the restaurant is over its voice budget (the tablet then
// waits and uses touch), 403 when the restaurant has been blocked.
async function countVoice(req, res, kind) {
  const wait = voiceBudget.allow(req);
  if (wait) { send(res, 429, { error: 'voice_busy', retryAfter: wait }, { 'Retry-After': String(wait) }); return false; }
  const gate = await license.useVoice(kind);
  if (gate.capped) { send(res, 429, { error: 'voice_busy', retryAfter: 60 }, { 'Retry-After': '60' }); return false; }
  if (!gate.ok) { suspended(res, gate.status); return false; }
  return true;
}

// What the remote entrance (server/remote.js) serves: the staff dashboard and its API, and a table's screen
// only to signed-in staff. Guests' tables, tablet setup, and connecting or disconnecting the restaurant stay
// on the restaurant's own network.
function remoteRoute(req, p, method) {
  if (method === 'GET' && p === '/') return 'home';
  if (p === '/api/admin/connect' || p === '/api/admin/disconnect') return 'local';
  if (/^\/(restaurant|kitchen|floor|admin)\/?$/.test(p) || p.startsWith('/assets/') || p.startsWith('/media/')) return 'ok';
  if (p === '/api/config' || p === '/api/voice' || p.startsWith('/api/admin/')) return 'ok';
  if ((/^\/table\/\d{1,2}\/?$/.test(p) || p.startsWith('/api/tables/')) && isStaff(req)) return 'ok';
  return 'no';
}

// ---------- routes ----------
async function route(req, res) {
  const url = new URL(req.url, 'http://local');
  const p = url.pathname;
  const method = req.method;
  let r;

  if (req.remote) {
    const where = remoteRoute(req, p, method);
    if (where === 'home') return redirect(res, 302, '/restaurant');
    if (where === 'local') return send(res, 403, { error: 'Connect or disconnect the restaurant on the restaurant computer itself.' });
    if (where === 'no') return send(res, 404, { error: 'Not found' });
  }

  // Everything except the setup page, which a tablet needs before it trusts the certificate.
  const setupPage = p === '/tablet-setup' || p === '/tablet-ca.crt';
  if (tls && !isSecure(req) && !isThisComputer(req) && !setupPage) {
    // Even while the secure port is down, nothing that could carry a PIN goes over plain HTTP.
    if (method !== 'GET' && method !== 'HEAD') return send(res, 426, { error: 'Please use the secure address of this restaurant.' });
    const host = (req.headers.host || '').replace(/:\d+$/, '');
    if (httpsUp && /^[\w.-]+$/.test(host)) return redirect(res, 302, secureUrl(host, req.url));
  }

  // pages
  if (method === 'GET' && p === '/tablet-setup') return serveFile(res, CUSTOMER_PUBLIC, 'tablet-setup.html');
  if (method === 'GET' && p === '/tablet-ca.crt') {
    if (!tls || !tls.caCert) return send(res, 404, { error: 'This restaurant uses its own certificate, so there is nothing to install.' });
    res.writeHead(200, { 'Content-Type': 'application/x-x509-ca-cert', 'Content-Disposition': 'attachment; filename="tablet-ca.crt"', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
    return res.end(tls.caCert);
  }
  if (method === 'GET' && p === '/') return serveFile(res, CUSTOMER_PUBLIC, 'index.html');
  if (method === 'GET' && (r = p.match(/^\/table\/(\d{1,2})\/?$/))) {
    const table = 'T' + Number(r[1]);
    if (!TABLES.includes(table)) return serveFile(res, CUSTOMER_PUBLIC, 'index.html');
    // Guests pick a table on the landing page, so one that is occupied or held by another device sends
    // them back. The device holding the table, and staff, can always open it.
    if (!holdsTable(req, table) && !isStaff(req) && (store.claimOf(table) || store.tableStatuses([table])[table])) {
      return redirect(res, 303, '/');
    }
    return serveFile(res, CUSTOMER_PUBLIC, 'table.html');
  }
  // One staff app, three views: the dashboard, a kitchen screen and a phone view for the floor.
  if (method === 'GET' && /^\/(restaurant|kitchen|floor)\/?$/.test(p)) return serveFile(res, STAFF_PUBLIC, 'admin.html');
  // The dashboard used to live at /admin; that name now belongs to the super-admin app.
  if (method === 'GET' && (p === '/admin' || p === '/admin/')) return redirect(res, 302, '/restaurant');
  // Vendored runtimes (React, ONNX wasm, the VAD model) only change on upgrade, so tablets may keep them a day.
  if (method === 'GET' && p.startsWith('/media/')) return serveFile(res, MEDIA_DIR, p.slice('/media/'.length), 'public, max-age=604800');
  if (method === 'GET' && p.startsWith('/assets/')) return serveFile(res, ASSETS, p.slice('/assets/'.length), p.startsWith('/assets/vendor/') ? 'public, max-age=86400' : 'public, max-age=300');
  if (method === 'GET' && p === '/api/config') {
    const s = license.status();
    const occupancy = store.tableStatuses(TABLES);
    const mine = deviceToken(req) ? store.claimedBy(deviceToken(req)) : [];
    return send(res, 200, {
      tables: TABLES, busy: s.active ? TABLES.filter((t) => occupancy[t]) : [], mine,
      held: s.active ? TABLES.filter((t) => store.claimOf(t) && !mine.includes(t)) : [],
      restaurant: s.name, service: { state: s.state, active: s.active, linked: s.linked, offline: s.offline, usage: s.usage },
    });
  }
  if (method === 'GET' && p === '/api/voice') {
    const w = whisper.status();
    const set = tabletSettings();
    const vb = voicebox.status();
    const tts = vb ? { tts: 'voicebox', voice: vb.voice, rate: vb.rate } :w && w.voice ? { tts: 'piper', voice: w.voice } : { tts: 'browser' };
    // ai: the words (never audio) go to Claude through the Admin app; never with the offline privacy setting.
    const common = { vad: set.vad, offlineOnly: set.voicePrivacy === 'offline', ai: set.voicePrivacy !== 'offline' && brain.status() === 'on', ...tts };
    return send(res, 200, w
      ? { engine: 'whisper', model: w.model, device: w.device, languages: w.languages || ['en'], ...common }
      : { engine: 'browser', languages: ['en'], ...common });
  }

  if (method !== 'GET' && !sameOrigin(req)) return send(res, 403, { error: 'Cross-site request refused.' });

  // Connect this server to its restaurant account, once, with the credentials from the welcome email.
  if (p === '/api/admin/connect' && method === 'POST') {
    if (!license.licensed || license.status().linked) return send(res, 409, { error: 'This system is already connected.' });
    if (!allowAttempt(req)) return send(res, 429, { error: 'Too many attempts. Wait a minute and try again.' });
    const body = await readJson(req);
    if (typeof body.username !== 'string' || typeof body.password !== 'string' || !body.username || !body.password) bad('Enter the restaurant username and password.');
    try {
      const s = await license.link(body.username.slice(0, 64), body.password.slice(0, 200));
      loginAttempts.clear(req);
      return send(res, 200, { service: { state: s.state, active: s.active, linked: s.linked }, restaurant: s.name });
    } catch (e) {
      if (e.status === 401) noteWrongGuess();
      if (e.userFacing) return send(res, e.status, { error: e.message });
      console.error('[license]', e.message);
      return send(res, 503, { error: e.status
        ? 'The licence server refused this system. Check SUPABASE_URL and SUPABASE_ANON_KEY in its .env.'
        : "Can't reach the licence server. Check the internet connection and try again." });
    }
  }

  // Sign this computer out of its restaurant, so another restaurant can connect. It always takes this
  // restaurant's username and password: a staff PIN alone can't take the restaurant off this computer.
  if (p === '/api/admin/disconnect' && method === 'POST') {
    if (!license.licensed || !license.status().linked) return send(res, 409, { error: 'This system is not connected to a restaurant.' });
    if (!allowAttempt(req)) return send(res, 429, { error: 'Too many attempts. Wait a minute and try again.' });
    const body = await readJson(req);
    if (typeof body.username !== 'string' || typeof body.password !== 'string' || !body.username || !body.password) bad("Enter this restaurant's username and password.");
    try {
      if (!(await license.isOwner(body.username.slice(0, 64), body.password.slice(0, 200)))) {
        noteWrongGuess();
        return send(res, 401, { error: `That is not the username and password for ${license.status().name}.` });
      }
    } catch (e) {
      if (e.userFacing) return send(res, e.status, { error: e.message });
      console.error('[license]', e.message);
      return send(res, 503, { error: "Can't reach the licence server. Check the internet connection and try again." });
    }
    loginAttempts.clear(req);
    await license.signOut();
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'flv_staff=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
  }

  const service = license.status();
  if (!service.active && (p.startsWith('/api/tables/') || p.startsWith('/api/admin/'))) return suspended(res, service);

  // ----- customer (table) API -----
  if ((r = p.match(/^\/api\/tables\/(T\d{1,2})(\/.*)?$/))) {
    const table = r[1];
    if (!TABLES.includes(table)) return send(res, 404, { error: 'Unknown table.' });
    const sub = r[2] || '';
    if (sub === '/claim') {
      const staff = isStaff(req);
      if (method === 'GET') return send(res, 200, { mine: holdsTable(req, table), held: !!store.claimOf(table), staff });
      if (method !== 'POST') return send(res, 404, { error: 'Not found' });
      if (staff || holdsTable(req, table)) return send(res, 200, { ok: true, staff });
      if (store.claimOf(table)) return send(res, 423, { error: 'table_held' });
      // A tablet belongs to one table, except on this computer, where the restaurant tries things out.
      const token = deviceToken(req);
      const local = isThisComputer(req);
      const own = !local && token ? store.claimedBy(token).filter((t) => TABLES.includes(t)) : [];
      if (own.length) return send(res, 423, { error: 'device_has_table', table: own[0] });
      if (!local) {
        const wait = claimBudget.allow(req);
        if (wait) return send(res, 429, { error: 'claim_limit', retryAfter: wait }, { 'Retry-After': String(wait) });
      }
      const fresh = token ? null : randomBytes(32).toString('base64url');
      if (!store.claimTable(table, fresh ? sha(fresh) : token)) return send(res, 423, { error: 'table_held' });
      broadcast();
      return send(res, 200, { ok: true }, fresh ? { 'Set-Cookie': `flv_table=${fresh}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${TABLE_TOKEN_TTL / 1000}${secureCookie(req)}` } : {});
    }
    if (!mayUseTable(req, table)) return send(res, 423, { error: 'table_held' });
    if (method !== 'GET') {
      const wait = tableWrites.allow(table);
      if (wait) return tooFast(res, wait, 'Too many requests from this table. Please wait a moment.');
    }
    if (method === 'GET' && sub === '/events') return openStream(req, res, { role: 'table', table });
    if (method === 'GET' && sub === '') return send(res, 200, { ...tableSnapshot(table), ...menuPart() });
    if (method === 'POST' && sub === '/transcribe') {
      const now = Date.now();
      const recent = (transcribeStamps.get(table) || []).filter((t) => now - t < 60000);
      if (recent.length >= TRANSCRIBE_LIMIT) {
        const retryAfter = Math.ceil((recent[0] + 60000 - now) / 1000);
        return send(res, 429, { error: 'rate_limited', retryAfter }, { 'Retry-After': String(retryAfter) });
      }
      const pcm = await readAudio(req, 20 * 16000 * 2); // 20 s cap; the tablet stops at 12 s (18 s when the guest takes their time)
      if (!whisper.status()) return send(res, 503, { error: 'Voice transcription is offline.' });
      const lang = url.searchParams.get('lang') || 'en';
      if (!isLang(lang)) bad('Unknown language.');
      const wait = slowLane(table);
      if (wait) return send(res, 429, { error: 'voice_busy', retryAfter: wait }, { 'Retry-After': String(wait) });
      if (!(await countVoice(req, res, 'transcribe'))) return;
      recent.push(now); transcribeStamps.set(table, recent);
      // Dish names steer Whisper toward the menu's spelling ("burrata", "arrabbiata", "tiramisu").
      const prompt = 'Restaurant order. Menu: ' + store.menu().filter((m) => m.available).map((m) => m.name).join(', ') + '.';
      try {
        const out = await whisper.transcribe(pcm, prompt, lang);
        if (license.status().usage === 'throttled') slowTickets.set(table, Date.now());
        return send(res, 200, { text: out.text, ms: out.ms });
      } catch (e) {
        if (e.code === 'english_only') return send(res, 409, { error: 'language_unavailable' });
        console.error('[whisper]', e.message);
        return send(res, 503, { error: 'Voice transcription is offline.' });
      }
    }
    const body = method === 'DELETE' ? {} : await readJson(req);

    if (method === 'POST' && sub === '/cart') {
      const v = validateCall({ tool: 'add_to_cart', args: { item_id: body.itemId, qty: body.qty, modifiers: body.mods, ...(body.size ? { size: body.size } : {}) } }, store.menu());
      if (!v.ok || v.stripped.length) bad(v.errors[0] || 'That option is not available for this dish.');
      const dish = store.item(v.args.item_id);
      if (!dish.available) return send(res, 409, { error: 'That dish is unavailable tonight.' });
      if (hasSizes(dish) && !v.args.size) bad('Choose a size for this dish.');
      store.addToCart(table, v.args.item_id, v.args.qty, v.args.modifiers, v.args.size || null);
    } else if (method === 'PATCH' && (r = sub.match(/^\/cart\/([\w-]+)$/))) {
      if (![-1, 1].includes(body.delta)) bad('delta must be 1 or -1.');
      if (!store.changeQty(table, r[1], body.delta)) return send(res, 404, { error: 'Line not found.' });
    } else if (method === 'DELETE' && (r = sub.match(/^\/cart\/([\w-]+)$/))) {
      store.removeLine(table, r[1]);
    } else if (method === 'PUT' && sub === '/note') {
      store.setNote(table, typeof body.note === 'string' ? body.note.slice(0, 200) : '');
    } else if (method === 'POST' && sub === '/reset') {
      store.resetTable(table);
      assistant.forget(table);
    } else if (method === 'POST' && sub === '/orders') {
      const wait = tableOrders.allow(table);
      if (wait) return tooFast(res, wait, 'Too many orders from this table. Please wait a moment or ask your server.');
      const orderId = store.placeOrder(table);
      if (!orderId) return send(res, 409, { error: 'Your order is empty.' });
      printers.kitchen(orderById(orderId));
      assistant.forget(table);
      broadcast();
      return send(res, 201, { orderId, undoUntil: Date.now() + UNDO_MS });
    } else if (method === 'POST' && (r = sub.match(/^\/orders\/([\w-]+)\/cancel$/))) {
      const out = store.cancelOrder(table, r[1], UNDO_MS);
      if (!out.ok) return send(res, 409, { error: out.reason === 'too_late' ? 'The kitchen has already started this order. Please ask your server.' : 'Order not found.' });
    } else if (method === 'POST' && sub === '/requests') {
      const wait = tableCalls.allow(table);
      if (wait) return tooFast(res, wait, 'Your server has been called. Please wait a moment before calling again.');
      if (body.type === 'server') store.addRequest(table, 'server', typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 120) : 'Call Server button');
      else if (body.type === 'bill') {
        const split = Number.isInteger(body.split) && body.split >= 1 && body.split <= 12 ? body.split : bad('Split must be 1-12.');
        const total = store.tableOrders(table).reduce((s, o) => s + o.total, 0);
        if (!total) return send(res, 409, { error: 'Send your order to the kitchen first, then request the bill.' });
        store.addRequest(table, 'bill', `Bill ${fmt(total)}${split > 1 ? ` · split ${split} ways (${describeSplit(total, split, { each: true })})` : ''}`, split);
      } else bad('Unknown request type.');
    } else if (method === 'POST' && sub === '/speak') {
      // The assistant's voice, made on this computer: Voicebox when it runs, else Piper. The tablet plays the WAV.
      const text = typeof body.text === 'string' ? body.text.trim().slice(0, 400) : '';
      if (!text) bad('Nothing to say.');
      const w = whisper.status();
      const vb = voicebox.status();
      const piper = !!(w && w.voice);
      // The local voices speak English only; over the voice limit the tablet uses its own voice.
      if ((!vb && !piper) || (body.lang && body.lang !== 'en') || license.status().usage === 'throttled') return send(res, 503, { error: 'The assistant voice is offline.' });
      const now = Date.now();
      const recent = (speakStamps.get(table) || []).filter((t) => now - t < 60000);
      if (recent.length >= SPEAK_LIMIT) return send(res, 429, { error: 'rate_limited' });
      if (!(await countVoice(req, res, 'speak'))) return;
      recent.push(now); speakStamps.set(table, recent);
      const rate = body.rate === 'slow' ? 'slow' : 'normal';
      let wav = null;
      if (vb) {
        try { wav = await voicebox.speak(text); } catch (e) { console.error('[voicebox]', e.message); }
      }
      if (!wav && piper) {
        try { wav = await whisper.speak(text, rate); } catch (e) { console.error('[piper]', e.message); }
      }
      if (!wav) return send(res, 503, { error: 'The assistant voice is offline.' });
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wav.length, 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
      return res.end(wav);
    } else if (method === 'POST' && sub === '/assistant') {
      const lang = isLang(body.lang) ? body.lang : 'en';
      const wait = slowLane(table, { ticket: true });
      if (wait) return send(res, 429, { error: 'voice_busy', retryAfter: wait }, { 'Retry-After': String(wait) });
      // A table already over the assistant's own per-minute limit is refused below without being counted.
      if (assistant.usage(table).used < RATE_LIMIT && !(await countVoice(req, res, 'assistant'))) return;
      // The tablets' "offline only" privacy setting keeps guests' words on this computer too.
      const out = await assistant.ask(table, typeof body.text === 'string' ? body.text.slice(0, 1000) : '', lang, tabletSettings().voicePrivacy === 'offline' ? null : brain);
      if (out.body.effects && out.body.effects.orderPlaced) printers.kitchen(orderById(out.body.effects.orderPlaced.id));
      broadcast();
      return send(res, out.status, out.body, out.status === 429 ? { 'Retry-After': String(out.body.retryAfter) } : {});
    } else return send(res, 404, { error: 'Not found' });
    broadcast();
    return send(res, 200, { ok: true });
  }

  // For the supervisor's nightly update (scripts/supervise.mjs): is any table mid-meal? Only a yes or no,
  // and only to this computer itself.
  if (p === '/api/local/busy' && method === 'GET') {
    if (!isThisComputer(req)) return send(res, 404, { error: 'Not found' });
    return send(res, 200, { busy: TABLES.some((t) => store.cart(t).length > 0 || store.tableOrders(t).length > 0) });
  }

  // ----- staff (admin) API -----
  if (p === '/api/admin/login' && method === 'POST') {
    if (!allowAttempt(req)) return send(res, 429, { error: 'Too many attempts. Wait a minute and try again.' });
    const body = await readJson(req);
    let who;
    try { who = await staffFor(body.pin); } catch (e) {
      console.error('[license]', e.message);
      return send(res, 503, { error: "Can't reach the licence server. Check the internet connection and try again." });
    }
    if (!who) { noteWrongGuess(); return send(res, 401, { error: 'That PIN is not correct.' }); }
    loginAttempts.clear(req);
    const token = randomBytes(32).toString('base64url');
    store.addSession(sha(token), SESSION_TTL, who);
    store.logActivity(who, 'sign_in', who.role);
    return send(res, 200, { ok: true, staff: who, can: CAN[who.role] }, { 'Set-Cookie': `flv_staff=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL / 1000}${secureCookie(req)}` });
  }
  if (p.startsWith('/api/admin/')) {
    const who = staffOf(req);
    if (!who) return send(res, 401, { error: 'Staff login required.' });
    const sub = p.slice('/api/admin'.length);
    const need = (perm) => { if (!can(who, perm)) throw new HttpError(403, "Your role can't do that. Ask a manager."); };
    // A discount, void or refund by someone whose role can't: allowed when a manager or the owner
    // types their PIN on the same screen. Returns the person responsible.
    const approved = async (perm, body) => {
      if (can(who, perm)) return { ...who, note: '' };
      if (typeof body.approverPin !== 'string' || !body.approverPin) throw new HttpError(403, "This needs a manager's PIN.");
      if (!allowAttempt(req)) throw new HttpError(429, 'Too many attempts. Wait a minute and try again.');
      const boss = await staffFor(body.approverPin);
      if (!boss || !can(boss, perm)) { noteWrongGuess(); throw new HttpError(403, "That PIN can't approve this."); }
      return { ...boss, note: ` (asked by ${who.name})` };
    };
    if (method === 'GET' && sub === '/me') return send(res, 200, { ok: true, staff: who, can: CAN[who.role] });
    if (method === 'GET' && sub === '/health') { need('security'); return send(res, 200, healthChecks({ now: Date.now(), licence: license.status(), licensed: license.licensed, brain: brain.status() })); }
    if (method === 'GET' && sub === '/events') return openStream(req, res, { role: 'admin' });
    if (method === 'POST' && sub === '/logout') {
      store.logActivity(who, 'sign_out');
      store.dropSession(sha(cookies(req).flv_staff));
      return send(res, 200, { ok: true }, { 'Set-Cookie': 'flv_staff=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
    }
    // ----- staff, reports and the activity record -----
    if (method === 'GET' && sub === '/staff') { need('staff'); return send(res, 200, { staff: store.staffList() }); }
    if (method === 'GET' && sub === '/activity') { need('reports'); return send(res, 200, { activity: store.activity() }); }
    if (method === 'GET' && sub === '/report') { need('reports'); return send(res, 200, { report: store.report({ float: cash(new URL(req.url, 'http://x').searchParams.get('float') || 0, 'Opening cash') }), closes: store.dayCloses() }); }
    if (method === 'GET' && (r = sub.match(/^\/bills\/([\w%-]{1,60})$/))) {
      need('tables');
      const b = store.bill(decodeURIComponent(r[1]));
      return b ? send(res, 200, { ...b, reprint: true }) : send(res, 404, { error: 'Bill not found.' });
    }
    const body = method === 'GET' ? {} : await readJson(req);
    if (method === 'POST' && sub === '/staff') {
      need('staff');
      const m = await staffDetails(body, null);
      const pin = m.pin || await freshPin();
      const added = store.addStaff({ name: m.name, role: m.role, pinKey: pinKey(pin) });
      store.logActivity(who, 'staff_added', `${added.name} (${added.role})`);
      broadcast();
      return send(res, 201, { staff: added, pin });
    }
    if (method === 'PATCH' && (r = sub.match(/^\/staff\/(STF-[A-F0-9]{8})$/))) {
      need('staff');
      const before = store.staffMember(r[1]);
      if (!before) return send(res, 404, { error: 'Staff member not found.' });
      const m = await staffDetails(body, before);
      const pin = body.newPin === true ? await freshPin() : m.pin || null;
      const after = store.updateStaff(r[1], { name: m.name, role: m.role, pinKey: pin ? pinKey(pin) : null, active: body.active === false ? false : undefined });
      store.logActivity(who, body.active === false ? 'staff_off' : pin ? 'staff_new_pin' : 'staff_changed', `${after.name} (${after.role})`);
      return send(res, 200, { staff: after, pin });
    }
    if (method === 'POST' && sub === '/printers/test') {
      need('settings');
      if (!['kitchen', 'bill'].includes(body.which)) bad('Choose a printer.');
      if (!printers.test(body.which)) bad('Set that printer up first.');
      return send(res, 202, { ok: true });
    }
    if (method === 'POST' && (r = sub.match(/^\/printers\/failed\/(P\d{1,8})\/dismiss$/))) { printers.dismiss(r[1]); return send(res, 200, { ok: true }); }
    if (method === 'POST' && (r = sub.match(/^\/orders\/([\w-]+)\/ticket$/))) {
      need('orders');
      const o = orderById(r[1]);
      if (!o) return send(res, 404, { error: 'Order not found.' });
      if (!printers.kitchen(o, { reprint: true, force: true })) bad('No kitchen printer is set up. Use Print here instead.');
      return send(res, 202, { ok: true });
    }
    if (method === 'POST' && (r = sub.match(/^\/bills\/([\w%-]{1,60})\/print$/))) {
      need('tables');
      const b = store.bill(decodeURIComponent(r[1]));
      if (!b) return send(res, 404, { error: 'Bill not found.' });
      if (!printers.bill({ ...b, reprint: true })) bad('No printer is set up. Use Print here instead.');
      return send(res, 202, { ok: true });
    }
    if (method === 'POST' && sub === '/report/print') {
      need('reports');
      const close = body.close ? store.dayCloses().find((c) => c.id === body.close) : null;
      const rep = close ? close.report : store.report({ float: cash(body.float || 0, 'Opening cash') });
      if (!printers.report(rep, { restaurant: license.status().name, closed: close })) bad('No printer is set up. Use Print here instead.');
      return send(res, 202, { ok: true });
    }
    if (method === 'POST' && sub === '/report/close') {
      need('reports');
      const counted = body.countedCash === null || body.countedCash === undefined ? null : cash(body.countedCash, 'Counted cash');
      const close = store.closeDay({ countedCash: counted, float: cash(body.float || 0, 'Opening cash') }, who);
      store.logActivity(who, 'day_closed', `${fmt(close.report.takings)} taken${counted === null ? '' : `, cash ${close.difference === 0 ? 'matches' : `off by ${fmt(close.difference)}`}`}`);
      return send(res, 200, { close });
    }
    if (method === 'POST' && (r = sub.match(/^\/tables\/(T\d{1,2})\/discount$/))) {
      if (!TABLES.includes(r[1])) return send(res, 404, { error: 'Unknown table.' });
      const by = await approved('discount', body);
      const d = body.kind === null ? null : discountDetails(body);
      store.setDiscount(r[1], d, by);
      store.logActivity(by, d ? 'discount' : 'discount_removed', `${tableName(r[1])}${d ? `: ${d.kind === 'percent' ? `${d.value}%` : fmt(d.value)}, ${d.reason}` : ''}${by.note}`);
      broadcast();
      return send(res, 200, { discount: d, total: store.unpaidTotals()[r[1]] || 0 });
    }
    if (method === 'POST' && (r = sub.match(/^\/orders\/([\w-]+)\/void$/))) {
      const by = await approved('void', body);
      if (!Number.isInteger(body.line) || body.line < 0 || body.line > 200) bad('Choose the dish to void.');
      if (!Number.isInteger(body.qty) || body.qty < 1 || body.qty > 10) bad('Choose how many to void.');
      const reason = text(body.reason, 120) || bad('Give a reason.');
      const v = store.voidLine(r[1], body.line, body.qty, reason, by);
      if (!v.ok) return send(res, 404, { error: 'That dish is no longer on an unpaid order.' });
      store.logActivity(by, 'void', `${tableName(v.table)}, ${r[1]}: ${v.qty} × ${v.item} (${fmt(v.amount)}), ${reason}${by.note}`);
      printers.voided({ order: r[1], table: v.table, item: v.item, qty: v.qty, reason, by: by.name });
      broadcast();
      return send(res, 200, v);
    }
    if (method === 'POST' && (r = sub.match(/^\/payments\/(PAY-[A-F0-9]{8})\/refund$/))) {
      const by = await approved('refund', body);
      const amount = cash(body.amount, 'Refund');
      if (amount <= 0) bad('Enter the amount to refund.');
      const method_ = PAY_METHODS.includes(body.method) ? body.method : bad('Choose how the money goes back.');
      const reason = text(body.reason, 120) || bad('Give a reason.');
      const out = store.refund(r[1], { amount, method: method_, reason }, by);
      if (!out.ok) return out.reason === 'not_found' ? send(res, 404, { error: 'Payment not found.' }) : send(res, 400, { error: `At most ${fmt(out.left)} can still be refunded on this payment.` });
      store.logActivity(by, 'refund', `${tableName(out.refund.table)}, ${out.refund.invoice || out.refund.payment}: ${fmt(amount)} by ${method_}, ${reason}${by.note}`);
      broadcast();
      return send(res, 200, out);
    }
    if (method === 'PATCH' && sub.startsWith('/settings/')) {
      need('settings');
      store.logActivity(who, 'settings', sub.slice('/settings/'.length));
    }
    if (method === 'PATCH' && (r = sub.match(/^\/menu\/([\w-]+)$/))) {
      // Taking a dish off (86) or back on is for everyone on shift; other menu edits are for managers.
      const only86 = Object.keys(body).length === 1 && 'available' in body;
      need(only86 ? 'items86' : 'menu');
      const dish = store.updateItem(r[1], itemPatch(body, r[1]));
      if (!dish) return send(res, 404, { error: 'Dish not found.' });
      store.logActivity(who, only86 ? (body.available ? 'dish_on' : 'dish_off') : 'dish_changed', dish.name);
    } else if (method === 'POST' && sub === '/menu') {
      need('menu');
      store.logActivity(who, 'menu_import', `${Array.isArray(body.items) ? body.items.length : 0} dishes${body.replace === true ? ', replacing the menu' : ''}`);
      if (!Array.isArray(body.items) || !body.items.length || body.items.length > 200) bad('Send 1-200 dishes.');
      // An imported menu brings its own sections and currency, and may replace the whole menu.
      const sections = body.sections === undefined ? [] : Array.isArray(body.sections) && body.sections.length <= 40
        ? body.sections.map((sec) => ({ id: sec && /^sec-[a-z0-9-]{1,40}$/.test(sec.id) ? sec.id : bad('Unknown menu section.'), label: str(sec.label, 48, 'Section name') }))
        : bad('A menu can have up to 40 sections.');
      if (body.currency !== undefined && !(typeof body.currency === 'string' && Object.hasOwn(CURRENCIES, body.currency))) bad('Unknown currency.');
      if (body.photos !== undefined && !['web', 'none'].includes(body.photos)) bad('Choose whether to add dish photos.');
      const replace = body.replace === true;
      const kept = replace ? [] : store.menuMeta().sections.filter((sec) => !sections.some((n) => n.id === sec.id));
      const allSections = [...kept, ...sections];
      const items = body.items.map((it) => newItem(it, new Set([...CAT_IDS, ...allSections.map((sec) => sec.id)])));
      const added = replace ? store.replaceMenu(items) : store.publishItems(items);
      store.setMenuMeta({ currency: body.currency, sections: allSections });
      setMenuMeta(store.menuMeta());
      if (replace) for (const t of TABLES) assistant.forget(t);
      if (body.photos === 'web' && added.length) addPhotos(added);
      broadcast();
      return send(res, 201, { added: added.length });
    } else if (method === 'POST' && (r = sub.match(/^\/menu\/([\w-]+)\/photo$/))) {
      need('menu');
      const dish = store.item(r[1]);
      if (!dish) return send(res, 404, { error: 'Dish not found.' });
      if (body.action === 'remove') store.updateItem(dish.id, { img: null, imgCredit: null, imgSource: null });
      else if (body.action === 'find') {
        let photo;
        try { photo = await photos.find(dish.name, { skip: dish.imgSource ? [dish.imgSource] : [] }); } catch (e) {
          console.error('[photos]', e.message);
          return send(res, 503, { error: "Couldn't reach Wikipedia. Check the internet connection and try again." });
        }
        if (!photo) return send(res, 404, { error: `No ${dish.img ? 'other ' : ''}photo of this dish was found on Wikipedia.` });
        store.updateItem(dish.id, { img: photo.img, imgCredit: photo.credit, imgSource: photo.source });
      } else bad('Unknown photo action.');
    } else if (method === 'PATCH' && (r = sub.match(/^\/tables\/(T\d{1,2})\/occupancy$/))) {
      need('tables');
      if (!TABLES.includes(r[1])) return send(res, 404, { error: 'Unknown table.' });
      if (typeof body.occupied !== 'boolean') bad('occupied must be a boolean.');
      store.setTableOccupied(r[1], body.occupied);
    } else if (method === 'POST' && (r = sub.match(/^\/tables\/(T\d{1,2})\/release$/))) {
      need('tables');
      store.logActivity(who, 'table_released', tableName(r[1]));
      if (!TABLES.includes(r[1])) return send(res, 404, { error: 'Unknown table.' });
      store.releaseTable(r[1]);
      for (const c of clients) if (c.role === 'table' && c.table === r[1]) { c.res.end(); clients.delete(c); }
    } else if (method === 'POST' && (r = sub.match(/^\/tables\/(T\d{1,2})\/bill$/))) {
      need('tables');
      if (!TABLES.includes(r[1])) return send(res, 404, { error: 'Unknown table.' });
      const bill = store.createBill(r[1], { restaurant: license.status().name });
      if (!bill) return send(res, 404, { error: 'This table has no orders to bill yet.' });
      if (body.print === true) printers.bill(bill);
      broadcast();
      return send(res, 200, bill);
    } else if (method === 'POST' && (r = sub.match(/^\/tables\/(T\d{1,2})\/settle$/))) {
      // Paid, with or without a bill request from the tablet.
      need('tables');
      if (!TABLES.includes(r[1])) return send(res, 404, { error: 'Unknown table.' });
      const payment = store.settleTable(r[1], { ...paymentDetails(body), restaurant: license.status().name, who });
      if (payment) store.logActivity(who, 'payment', `${tableName(r[1])}, ${payment.invoice}: ${fmt(payment.amount)} by ${payment.method}${payment.tip ? `, tip ${fmt(payment.tip)}` : ''}`);
      if (payment && (body.printReceipt === true || (body.printReceipt === undefined && printerConfig().autoReceipt))) printers.bill(store.bill(payment.invoice));
      assistant.forget(r[1]);
      broadcast();
      return send(res, 200, { payment });
    } else if (method === 'PATCH' && sub === '/settings/modifiers') {
      store.setMenuMeta({ modifiers: modifierPatch(body) });
      setMenuMeta(store.menuMeta());
    } else if (method === 'PATCH' && sub === '/settings/billing') {
      store.setMenuMeta({ billing: billingDetails(body) });
      setMenuMeta(store.menuMeta());
    } else if (method === 'PATCH' && sub === '/settings/printers') {
      store.setting('printers', JSON.stringify(printerDetails(body)));
    } else if (method === 'PATCH' && sub === '/settings/tablets') {
      if ('vad' in body) store.setting('tablet_vad', ['normal', 'noisy'].includes(body.vad) ? body.vad : bad('Unknown microphone setting.'));
      if ('voicePrivacy' in body) store.setting('voice_privacy', ['standard', 'offline'].includes(body.voicePrivacy) ? body.voicePrivacy : bad('Unknown voice setting.'));
    } else if (method === 'PATCH' && sub === '/settings/table-count') {
      if (!Number.isInteger(body.count) || body.count < 1 || body.count > 99) bad('Table count must be an integer from 1 to 99.');
      // Tables that would disappear must be empty first, or their unpaid orders couldn't be billed.
      const busy = store.busyTables(TABLES.slice(body.count));
      if (busy.length) return send(res, 409, { error: `Settle and release ${busy.map((t) => 'Table ' + t.slice(1)).join(', ')} before removing ${busy.length > 1 ? 'them' : 'it'}.`, busy });
      TABLE_COUNT = body.count;
      TABLES = tableList(TABLE_COUNT);
      store.setting('table_count', String(TABLE_COUNT));
      broadcast();
      return send(res, 200, { tables: TABLES });
    } else if (method === 'POST' && (r = sub.match(/^\/orders\/([\w-]+)\/advance$/))) {
      need('orders');
      const from = body.from === undefined ? null : ['received', 'kitchen'].includes(body.from) ? body.from : bad('Unknown order status.');
      if (!store.advanceOrder(r[1], from)) return send(res, 404, { error: 'Order not found.' });
    } else if (method === 'POST' && (r = sub.match(/^\/requests\/([\w-]+)$/))) {
      need('tables');
      if (!['acknowledged', 'done'].includes(body.status)) bad('Unknown status.');
      if (!store.setRequestStatus(r[1], body.status, { ...paymentDetails(body), restaurant: license.status().name, who })) return send(res, 404, { error: 'Request not found.' });
    } else return send(res, 404, { error: 'Not found' });
    broadcast();
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: 'Not found' });
}

const handler = async (req, res) => {
  if (!hostAllowed(req)) return send(res, 403, { error: 'Unknown address.' });
  // Browsers ignore HSTS on IP addresses; it applies when this restaurant has its own domain certificate.
  if (req.socket.encrypted && tls && !tls.caCert) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  try { await route(req, res); } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: 'Something went wrong. Please try again.' });
  }
};
// Slow connections are dropped, so a few idle sockets can't tie the server up. Live updates are unaffected.
const LIMITS = { headersTimeout: 10000, requestTimeout: 15000, keepAliveTimeout: 5000, connectionsCheckingInterval: 3000 };
export const server = http.createServer(LIMITS, handler);
server.maxConnections = 2000;
// The staff dashboard away from the restaurant, through a Cloudflare tunnel (REMOTE_ACCESS=on).
const remote = createRemote({ handler, limits: LIMITS, onUrl: () => license.beatSoon() });
// Tablets on the network come in here. It listens on every interface even when HOST keeps plain HTTP
// on this computer, and carries on without HTTPS if the port is taken.
function startHttps() {
  if (!tls) return;
  const secure = https.createServer({ key: tls.key, cert: tls.cert, ...LIMITS }, handler);
  secure.maxConnections = 2000;
  secure.on('error', (e) => console.error(`  HTTPS:             not available on port ${HTTPS_PORT} (${e.code || e.message}). Tablets on the network can't use the microphone.`));
  secure.listen(HTTPS_PORT, () => {
    httpsUp = true;
    broadcast();
    for (const a of tabletAddresses()) console.log(`  Tablets:           ${a.secure}/table/1   (set up each tablet once: ${a.setup})`);
  });
  // A changed network address needs a new certificate; tablets keep trusting the same authority.
  setInterval(() => { const next = tls.refresh(); if (next) { secure.setSecureContext(next); broadcast(); console.log('[https] Network address changed: certificate renewed.'); } }, 5 * 60e3).unref();
}
// HOST limits which network interface serves the app (all of them by default, for the tablets).
server.listen(PORT, process.env.HOST || undefined, () => {
  license.start(); // opens the signed-in restaurant's data first, so the lines below describe it
  console.log('Crisp is running');
  console.log(`  Customer tablets:  ${PUBLIC_URL}/table/1 ... /table/${TABLE_COUNT}`);
  console.log(`  Restaurant staff:  ${PUBLIC_URL}/restaurant`);
  console.log(`  Database:          ${DB_FILE}`);
  console.log(`  Licence:           ${license.licensed ? license.status().state : 'standalone (no SUPABASE_URL)'}`);
  console.log(`  Backups:           ${backups.status().dir}${process.env.BACKUP_COPY_DIR ? ' + ' + process.env.BACKUP_COPY_DIR : ''}`);
  startHttps();
  remote.start();
  backups.start();
  whisper.start();
  voicebox.start();
});
