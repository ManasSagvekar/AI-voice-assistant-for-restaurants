import { requireAdmin } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { RESTAURANT_COLUMNS as COLUMNS, type Alert, type Restaurant, type RestaurantRow } from '@/lib/types';
import { Header } from '@/components/Header';
import { AlertsPanel } from '@/components/AlertsPanel';
import { RestaurantTable } from '@/components/RestaurantTable';
import { AutoRefresh } from '@/components/AutoRefresh';
import { RemindersButton } from '@/components/RemindersButton';

// Things only the admin can fix, checked from the outside. A failed check says nothing rather than alarm.
async function securityNotices(db: ReturnType<typeof supabaseAdmin>) {
  const notices: string[] = [];
  try {
    const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL!.replace(/\/+$/, '')}/auth/v1/settings`, { headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY! }, next: { revalidate: 3600 } });
    const settings = res.ok ? await res.json() : null;
    if (settings && settings.disable_signup === false) notices.push('Anyone can create an account on your Supabase project. Turn it off: in Supabase, open Authentication, then Sign In / Providers, and switch off "Allow new users to sign up". Your onboarding keeps working.');
  } catch { /* offline */ }
  const { error } = await db.from('admin_audit_log').select('id', { head: true }).limit(1);
  if (error) notices.push('The activity log and the database\'s admin protection aren\'t active yet. Apply the migration 20261106000000_admin_security.sql in Supabase.');
  const beats = await db.from('device_heartbeats').select('restaurant_id', { head: true }).limit(1);
  if (beats.error) notices.push('Restaurant computers can\'t report whether they are on yet. Apply the migration 20261227000000_device_heartbeat.sql in Supabase to see them in the Computer line.');
  return notices;
}

export const dynamic = 'force-dynamic';

export default async function Dashboard() {
  const user = await requireAdmin();
  const db = supabaseAdmin();
  const [notices, restaurants, usage, alerts, beatsWithUrl] = await Promise.all([
    securityNotices(db),
    db.from('restaurants').select(COLUMNS).order('created_at', { ascending: false }),
    db.from('usage_last_24h').select('restaurant_id,requests'),
    db.from('admin_alerts').select('id,restaurant_id,kind,message,created_at').is('resolved_at', null).order('created_at', { ascending: false }).limit(20),
    db.from('device_heartbeats').select('restaurant_id,last_seen_at,app_version,dashboard_url'), // missing until its migrations are applied
  ]);
  // Before 20261227100000_remote_dashboard.sql there is no dashboard_url: show the rest without it.
  const beats = beatsWithUrl.error ? await db.from('device_heartbeats').select('restaurant_id,last_seen_at,app_version') : beatsWithUrl;
  if (restaurants.error) throw new Error(`Could not load restaurants: ${restaurants.error.message}`);

  const requests = new Map((usage.data ?? []).map((u) => [u.restaurant_id as string, u.requests as number]));
  const seen = new Map((beats.error ? [] : beats.data ?? []).map((b) => [b.restaurant_id as string, { last_seen_at: b.last_seen_at as string, app_version: b.app_version as string, dashboard_url: ('dashboard_url' in b ? b.dashboard_url as string | null : null) }]));
  const rows: RestaurantRow[] = (restaurants.data as Restaurant[]).map((r) => ({ ...r, requests_24h: requests.get(r.id) ?? 0, computer: seen.get(r.id) ?? null }));
  const names = new Map(rows.map((r) => [r.id, r.name]));
  const open = ((alerts.data ?? []) as Alert[]).map((a) => ({ ...a, restaurant: names.get(a.restaurant_id) ?? 'Unknown restaurant' }));

  const stats = [
    ['Restaurants', rows.length, 'neutral'],
    ['Active', rows.filter((r) => r.status === 'active').length, 'ok'],
    ['Suspended', rows.filter((r) => r.status === 'suspended').length, 'warn'],
    ['Flagged', rows.filter((r) => r.status === 'flagged').length, 'danger'],
    ['Unpaid', rows.filter((r) => r.payment_status === 'unpaid').length, 'warn'],
  ] as const;

  return (
    <>
      <Header alerts={open.length} email={user.email} />
      <main className="page">
        <section className="stats" aria-label="Summary">
          {stats.map(([label, value, tone]) => (
            <div key={label} className={`stat stat-${tone}`}>
              <span className="stat-label">{label}</span>
              <span className="stat-value">{value}</span>
            </div>
          ))}
        </section>
        {notices.map((n) => <p key={n} className="warning" role="status">{n}</p>)}
        {open.length > 0 && <AlertsPanel alerts={open} />}
        <RemindersButton />
        <RestaurantTable rows={rows} />
        <p className="footnote">Restaurant revenue, orders and sales values are never collected or stored. Usage is counted as request numbers only.</p>
      </main>
      <AutoRefresh seconds={15} />
    </>
  );
}
