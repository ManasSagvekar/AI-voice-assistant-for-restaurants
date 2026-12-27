// Simulates a busy evening: many table tablets ordering at once, with staff screens open, and reports
// how fast the server answered and whether anything failed.
//
//   npm run loadtest                      20 tablets, 3 staff screens, 2 minutes, on a throwaway server
//   npm run loadtest -- --tablets 40 --minutes 5
//   npm run loadtest -- --assistant       also send typed requests to the assistant (no Claude: own server)
//   npm run loadtest -- --url http://127.0.0.1:3000 --pin 123456 --yes
//                                         against a running server (its database gets the test orders!)
//
// By default it starts its own server on port 3990 with a temporary database and removes it afterwards,
// so a restaurant's real data is never touched. Each simulated tablet uses its own network address
// (sent as X-Forwarded-For, which the server believes only from this computer), so the per-device
// limits apply to each tablet as they would on the restaurant floor.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback; };
const flag = (name) => process.argv.includes(`--${name}`);
const TABLETS = Number(arg('tablets', 20));
const STAFF = Number(arg('staff', 3));
const MINUTES = Number(arg('minutes', 2));
const ASSISTANT = flag('assistant');
let URL_BASE = arg('url', '');
let PIN = arg('pin', '');
if (!(TABLETS >= 1 && TABLETS <= 95) || !(MINUTES > 0)) { console.error('--tablets must be 1-95 and --minutes above 0.'); process.exit(1); }
if (URL_BASE && !flag('yes')) { console.error('Against a running server the test orders go into its database. Add --yes if that is what you want (better: leave out --url).'); process.exit(1); }

// ---------- measurements ----------
const timings = new Map(); // label -> ms[]
const failures = new Map(); // "label status" -> count
const note = (label, ms) => { if (!timings.has(label)) timings.set(label, []); timings.get(label).push(ms); };
const fail = (label, status) => failures.set(`${label} → ${status}`, (failures.get(`${label} → ${status}`) || 0) + 1);
let events = 0, streamsOpen = 0, streamDrops = 0;

async function call(who, label, method, p, body) {
  const t0 = performance.now();
  try {
    const r = await fetch(URL_BASE + p, {
      method,
      headers: { 'X-Forwarded-For': who.ip, Cookie: who.cookie || '', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    const ms = performance.now() - t0;
    const set = r.headers.get('set-cookie');
    if (set) who.cookie = set.split(';')[0];
    const data = await r.json().catch(() => null);
    note(label, ms);
    if (!r.ok) fail(label, r.status);
    return { status: r.status, data };
  } catch (e) {
    fail(label, e.name === 'TimeoutError' ? 'timeout' : 'network');
    return { status: 0, data: null };
  }
}

// A live screen: counts the updates it receives, keeping the latest snapshot, until told to stop.
function stream(who, p, onSnapshot = () => {}) {
  const ctrl = new AbortController();
  (async () => {
    try {
      const r = await fetch(URL_BASE + p, { headers: { 'X-Forwarded-For': who.ip, Cookie: who.cookie || '' }, signal: ctrl.signal });
      if (!r.ok) { fail('live screen', r.status); return; }
      streamsOpen++;
      const reader = r.body.getReader();
      const text = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) { if (!ctrl.signal.aborted) streamDrops++; break; }
        buffer += text.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop();
        for (const part of parts) {
          if (!/^event: /m.test(part)) continue;
          events++;
          const data = part.match(/^data: (.*)$/m);
          if (data) { try { onSnapshot(JSON.parse(data[1])); } catch { /* not JSON */ } }
        }
      }
    } catch (e) { if (!ctrl.signal.aborted) { streamDrops++; fail('live screen', 'dropped'); } }
  })();
  return () => ctrl.abort();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const SAYINGS = ['add a tiramisu', 'show me vegan dishes', 'two margherita please', 'what is in the risotto', 'is the tiramisu gluten free'];

// One table's guests for the length of the test: browse, add dishes, send an order now and then,
// sometimes ask the assistant or call a server, and finally ask for the bill.
async function guests(i, until) {
  const table = `T${i + 1}`;
  const me = { ip: `192.168.77.${10 + i}` };
  const claim = await call(me, 'claim table', 'POST', `/api/tables/${table}/claim`, {});
  if (claim.status !== 200) return;
  const menu = (await call(me, 'refresh table', 'GET', `/api/tables/${table}`)).data?.menu || [];
  const stop = stream(me, `/api/tables/${table}/events`);
  const dishes = menu.filter((m) => m.available && !(m.sizes && m.sizes.length));
  while (Date.now() < until) {
    await sleep(1500 + Math.random() * 3500); // guests think between taps
    const roll = Math.random();
    if (roll < 0.45) await call(me, 'add to cart', 'POST', `/api/tables/${table}/cart`, { itemId: pick(dishes).id, qty: 1 + Math.floor(Math.random() * 2), mods: [] });
    else if (roll < 0.6) await call(me, 'refresh table', 'GET', `/api/tables/${table}`);
    else if (roll < 0.72) {
      const s = await call(me, 'refresh table', 'GET', `/api/tables/${table}`);
      if (s.data && s.data.cart && s.data.cart.length) await call(me, 'send order', 'POST', `/api/tables/${table}/orders`, {});
    } else if (roll < 0.8 && ASSISTANT) await call(me, 'assistant', 'POST', `/api/tables/${table}/assistant`, { text: pick(SAYINGS), lang: 'en' });
    else if (roll < 0.83) await call(me, 'call server', 'POST', `/api/tables/${table}/requests`, { type: 'server' });
  }
  const s = await call(me, 'refresh table', 'GET', `/api/tables/${table}`);
  if (s.data && s.data.orders && s.data.orders.length) await call(me, 'ask for bill', 'POST', `/api/tables/${table}/requests`, { type: 'bill', split: 1 });
  stop();
}

// Staff: a dashboard, the kitchen screen and a floor phone, each a live screen, moving orders along.
async function staffScreen(i, until, staff) {
  const me = { ip: `192.168.78.${10 + i}`, cookie: staff.cookie };
  let latest = null;
  const stop = stream(me, '/api/admin/events', (snap) => { if (snap.orders) latest = snap; });
  while (Date.now() < until) {
    await sleep(4000 + Math.random() * 4000);
    const next = latest && latest.orders.find((o) => o.status !== 'served');
    if (next) await call(me, 'advance order', 'POST', `/api/admin/orders/${next.id}/advance`, {});
  }
  stop();
}

function pct(list, p) { const s = [...list].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; }

async function main() {
  let server = null, dir = null;
  if (!URL_BASE) {
    dir = mkdtempSync(path.join(tmpdir(), 'crisp-loadtest-'));
    PIN = '531790';
    URL_BASE = 'http://127.0.0.1:3990';
    server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
      cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      env: { ...process.env, PORT: '3990', HOST: '127.0.0.1', HTTPS: 'off', VOICEBOX: 'off', DB_FILE: path.join(dir, 'crisp.db'), BACKUP_DIR: path.join(dir, 'backups'), STAFF_PIN: PIN, SUPABASE_URL: '', SUPABASE_ANON_KEY: '', ADMIN_URL: '' },
    });
    server.stderr.on('data', () => {});
    server.stdout.on('data', () => {});
    for (let t = 0; t < 60; t++) { try { if ((await fetch(URL_BASE + '/api/voice')).ok) break; } catch { /* starting */ } await sleep(500); }
  }
  console.log(`Load test: ${TABLETS} tablets, ${STAFF} staff screens, ${MINUTES} min, against ${URL_BASE}${server ? ' (throwaway server)' : ''}`);

  const staff = { ip: '192.168.78.2' };
  const login = await call(staff, 'staff sign-in', 'POST', '/api/admin/login', { pin: PIN });
  if (login.status !== 200) throw new Error(`Staff sign-in failed (${login.status}). Check --pin.`);
  const tables = await call(staff, 'set table count', 'PATCH', '/api/admin/settings/table-count', { count: Math.max(TABLETS, 12) });
  if (tables.status !== 200) throw new Error(`Could not set the table count (${tables.status}): ${tables.data && tables.data.error}`);

  const until = Date.now() + MINUTES * 60e3;
  const ticker = setInterval(() => process.stdout.write(`  ${Math.max(0, Math.round((until - Date.now()) / 1000))}s left, ${streamsOpen} live screens, ${events} updates received\r`), 5000);
  await Promise.all([
    ...Array.from({ length: TABLETS }, (_, i) => sleep(i * 150).then(() => guests(i, until))),
    ...Array.from({ length: STAFF }, (_, i) => staffScreen(i, until, staff)),
  ]);
  clearInterval(ticker);
  await sleep(500);

  console.log('\n\nRequest                count   median   95th %    slowest');
  for (const [label, list] of [...timings].sort()) {
    console.log(`${label.padEnd(20)} ${String(list.length).padStart(7)} ${pct(list, 50).toFixed(0).padStart(6)} ms ${pct(list, 95).toFixed(0).padStart(6)} ms ${Math.max(...list).toFixed(0).padStart(7)} ms`);
  }
  console.log(`\nLive screens opened: ${streamsOpen} of ${TABLETS + STAFF}, dropped early: ${streamDrops}, updates received: ${events}`);
  // Refusals from the restaurant's own limits are expected at times (429: a table ordering very fast).
  const real = [...failures].filter(([k]) => !k.endsWith('→ 429'));
  if (failures.size) {
    console.log('\nNot OK:');
    for (const [k, n] of failures) console.log(`  ${k}: ${n}${k.endsWith('→ 429') ? ' (a per-table limit; expected now and then)' : ''}`);
  }
  const all = [...timings.values()].flat();
  const p95 = pct(all, 95);
  const ok = real.length === 0 && streamDrops === 0 && streamsOpen === TABLETS + STAFF && p95 < 1000;
  console.log(`\n${ok ? 'PASS' : 'CHECK'}: 95% of requests answered within ${p95.toFixed(0)} ms${real.length ? `, ${real.reduce((s, [, n]) => s + n, 0)} failed` : ''}.`);

  if (server) {
    // On Windows end the whole tree, in case the server started Whisper.
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); else server.kill();
    await sleep(800);
    rmSync(dir, { recursive: true, force: true });
  }
  process.exit(ok ? 0 : 1);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
