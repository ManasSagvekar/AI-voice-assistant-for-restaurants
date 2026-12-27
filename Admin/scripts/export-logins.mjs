// Writes every restaurant's and admin's sign-in details to an Excel sheet on this computer.
//   npm run export-logins                  → C:\AI-assistant\Crisp-Logins.xlsx (the workspace folder)
//   LOGINS_FILE=D:\safe\logins.xlsx npm run export-logins
// The workspace `npm run dev` runs this at start and every 5 minutes, so new restaurants appear on
// their own. It only rewrites the file when an account, PIN or status changed.
//
// Passwords are not in it and cannot be: Supabase keeps only a hash, and new restaurants start with
// a random password nobody sees; the owner picks their own through the welcome link.
// The file holds live staff PINs. It sits outside the Project folder so git never picks it up.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';

const here = path.dirname(fileURLToPath(import.meta.url));
try { process.loadEnvFile(path.join(here, '..', '.env.local')); } catch { /* use the real environment */ }
const OUT = process.env.LOGINS_FILE || path.resolve(here, '../../../Crisp-Logins.xlsx');
const quiet = process.argv.includes('--quiet');
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local first.');
  process.exit(1);
}

const headers = { apikey: key, Authorization: `Bearer ${key}` };
async function get(p) {
  const r = await fetch(url + p, { headers, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`Supabase answered ${r.status} for ${p.split('?')[0]}`);
  return r.json();
}

const restaurants = await get('/rest/v1/restaurants?select=name,username,email,staff_pin,status,suspension_reason,'
  + 'payment_status,subscription_plan,subscription_expires_at,created_at,auth_user_id&order=created_at');
const admins = await get('/rest/v1/admins?select=user_id');
const users = [];
for (let page = 1; ; page++) {
  const d = await get(`/auth/v1/admin/users?page=${page}&per_page=200`);
  users.push(...d.users);
  if (d.users.length < 200) break;
}
const byId = new Map(users.map((u) => [u.id, u]));
const day = (s) => (s ? String(s).slice(0, 10) : '');
const NO_PW = 'Not readable (hashed)';

const rows = [];
for (const r of restaurants) {
  const u = byId.get(r.auth_user_id) ?? {};
  rows.push({
    type: 'Restaurant owner', name: r.name, username: r.username, email: r.email,
    password: u.last_sign_in_at ? NO_PW : 'Not set yet: owner sets it from the welcome email',
    pin: r.staff_pin,
    where: 'Restaurant computer: Connect screen (username + password). Staff: the 6-digit PIN.',
    status: r.status + (r.suspension_reason ? ` (${r.suspension_reason})` : ''),
    payment: r.payment_status, plan: r.subscription_plan, expires: day(r.subscription_expires_at),
    created: day(r.created_at), lastSignIn: day(u.last_sign_in_at),
  });
}
const adminIds = new Set(admins.map((a) => a.user_id));
for (const id of adminIds) {
  const u = byId.get(id) ?? {};
  rows.push({ type: 'Super admin', name: '', username: '', email: u.email ?? id, password: NO_PW, pin: '',
    where: 'Admin app: /admin/login', status: 'active', payment: '', plan: '', expires: '',
    created: day(u.created_at), lastSignIn: day(u.last_sign_in_at) });
}
const linked = new Set([...adminIds, ...restaurants.map((r) => r.auth_user_id)]);
for (const u of users.filter((x) => !linked.has(x.id))) {
  rows.push({ type: 'Other sign-in account', name: '', username: '', email: u.email, password: NO_PW, pin: '',
    where: 'Not linked to a restaurant or admin', status: u.email_confirmed_at ? 'confirmed' : 'unconfirmed',
    payment: '', plan: '', expires: '', created: day(u.created_at), lastSignIn: day(u.last_sign_in_at) });
}

// Sign-in dates alone don't count as a change, so the file isn't rewritten every time someone signs in.
const fingerprint = createHash('sha256')
  .update(JSON.stringify(rows.map(({ lastSignIn, password, ...r }) => r))).digest('hex');

let before = null;
if (existsSync(OUT)) {
  try {
    const old = new ExcelJS.Workbook();
    await old.xlsx.readFile(OUT);
    const meta = old.getWorksheet('meta');
    const sheet = old.getWorksheet('All logins');
    before = {
      fingerprint: meta?.getCell('A1').value,
      usernames: new Set((sheet?.getColumn(3).values ?? []).slice(2).filter(Boolean).map(String)),
    };
  } catch { /* unreadable or an older layout: write it fresh */ }
}
if (before?.fingerprint === fingerprint) {
  if (!quiet) console.log(`No changes. ${OUT}`);
  process.exit(0);
}

const COLUMNS = [
  ['Account type', 'type', 20], ['Name', 'name', 22], ['Username', 'username', 16], ['Email', 'email', 32],
  ['Password', 'password', 26], ['Staff PIN', 'pin', 11], ['Where it is used', 'where', 52], ['Status', 'status', 18],
  ['Payment', 'payment', 10], ['Plan', 'plan', 10], ['Paid until', 'expires', 12], ['Created', 'created', 12],
  ['Last sign-in', 'lastSignIn', 12],
];
const wb = new ExcelJS.Workbook();
const ws = wb.addWorksheet('All logins', { views: [{ state: 'frozen', ySplit: 1 }] });
ws.columns = COLUMNS.map(([header, k, width]) => ({ header, key: k, width }));
ws.getColumn('pin').numFmt = '@'; // keeps a leading zero, e.g. 012345
ws.getColumn('where').alignment = { wrapText: true, vertical: 'top' };
ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF3B3B3B' } };
for (const r of rows) ws.addRow({ ...r, pin: r.pin ? String(r.pin) : '—' });

const notes = wb.addWorksheet('Notes');
notes.getColumn(1).width = 120;
for (const line of [
  'Passwords: Supabase keeps only a scrambled hash, so no one can read them back, including the Admin app.',
  'To give an owner a working password: Admin app > the restaurant > send a password link, or Supabase > Authentication > Users.',
  'Staff PINs are stored as plain 6-digit text and are shown exactly.',
  'Supabase keys are left out on purpose: the service role key opens the whole database.',
  'This file holds live PINs and emails. Keep it off shared drives and out of git.',
  'Updated by `npm run export-logins` in Project/Admin, and automatically while the workspace `npm run dev` runs.',
  `Last updated ${new Date().toLocaleString('en-GB')}.`,
]) notes.addRow([line]);
const meta = wb.addWorksheet('meta', { state: 'veryHidden' });
meta.getCell('A1').value = fingerprint;

try {
  await wb.xlsx.writeFile(OUT);
} catch (e) {
  if (e.code === 'EBUSY' || e.code === 'EPERM') {
    console.error(`Could not update ${OUT}: it is open in Excel. Close it and the next update will go through.`);
    process.exit(2);
  }
  throw e;
}
const added = before ? restaurants.filter((r) => !before.usernames.has(r.username)).map((r) => r.name) : [];
console.log(`Logins sheet updated (${restaurants.length} restaurants${added.length ? `; new: ${added.join(', ')}` : ''}): ${OUT}`);
