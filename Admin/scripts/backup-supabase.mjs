// Copies every table in the Supabase project, plus the list of sign-in accounts, to a dated JSON file
// on this computer. Supabase's free plan keeps no backups, so this is the only copy until you move to
// Pro (which keeps daily backups), and a second copy after that.
//   npm run backup-supabase                     → C:\AI-assistant\supabase-backups\supabase-<date>.json
//   SUPABASE_BACKUP_DIR=D:\safe npm run backup-supabase
// The workspace `npm run dev` runs it once a day. The newest 30 files are kept.
//
// Passwords are not in it: Supabase never hands out password hashes through its API. Staff PINs and
// owners' emails are, so the folder sits outside the Project folder, out of git.
// To restore a table, insert its rows back with the service role key (see Admin/README.md).
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
try { process.loadEnvFile(path.join(here, '..', '.env.local')); } catch { /* use the real environment */ }
const DIR = process.env.SUPABASE_BACKUP_DIR || path.resolve(here, '../../../supabase-backups');
const KEEP = 30;
const TABLES = ['restaurants', 'admins', 'usage_hourly', 'admin_alerts', 'payment_events', 'admin_audit_log'];
const ifOlderThan = (() => { const i = process.argv.indexOf('--if-older-than-hours'); return i > 0 ? Number(process.argv[i + 1]) : 0; })();

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local first.');
  process.exit(1);
}

mkdirSync(DIR, { recursive: true });
const ours = () => readdirSync(DIR).filter((f) => /^supabase-\d{4}-\d\d-\d\d-\d{6}\.json$/.test(f)).sort();
if (ifOlderThan) {
  const last = ours().pop();
  if (last && Date.now() - statSync(path.join(DIR, last)).mtimeMs < ifOlderThan * 3600_000) process.exit(0);
}

const headers = { apikey: key, Authorization: `Bearer ${key}` };
async function get(p, extra = {}) {
  const r = await fetch(url + p, { headers: { ...headers, ...extra }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`Supabase answered ${r.status} for ${p.split('?')[0]}`);
  return r.json();
}
// PostgREST returns at most 1000 rows per request by default, so read in pages.
async function table(name) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const page = await get(`/rest/v1/${name}?select=*`, { Range: `${from}-${from + 999}`, 'Range-Unit': 'items' });
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}

const out = { taken_at: new Date().toISOString(), project: new URL(url).host, tables: {}, auth_users: [] };
for (const t of TABLES) {
  try { out.tables[t] = await table(t); } catch (e) { out.tables[t] = { error: e.message }; }
}
for (let page = 1; ; page++) {
  const d = await get(`/auth/v1/admin/users?page=${page}&per_page=200`);
  out.auth_users.push(...d.users.map((u) => ({
    id: u.id, email: u.email, created_at: u.created_at, last_sign_in_at: u.last_sign_in_at,
    email_confirmed_at: u.email_confirmed_at, app_metadata: u.app_metadata, user_metadata: u.user_metadata,
  })));
  if (d.users.length < 200) break;
}

const stamp = out.taken_at.replace(/[:T]/g, '-').replace(/-(\d\d)-(\d\d)-(\d\d)\..*/, '-$1$2$3');
const file = path.join(DIR, `supabase-${stamp}.json`);
writeFileSync(file, JSON.stringify(out, null, 1));
for (const old of ours().slice(0, -KEEP)) rmSync(path.join(DIR, old));

const failed = TABLES.filter((t) => out.tables[t]?.error);
const counts = TABLES.filter((t) => !failed.includes(t)).map((t) => `${t} ${out.tables[t].length}`).join(', ');
console.log(`Supabase backup saved (${counts}; ${out.auth_users.length} accounts): ${file}`);
if (failed.length) {
  console.error(`Could not back up: ${failed.map((t) => `${t} (${out.tables[t].error})`).join(', ')}`);
  process.exit(2);
}
