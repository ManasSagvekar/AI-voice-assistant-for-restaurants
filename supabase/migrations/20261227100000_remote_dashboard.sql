-- The remote dashboard's address (Voice-assistant REMOTE_ACCESS=on), so the Admin portal can link to each
-- restaurant's staff dashboard. Each computer sends it with its heartbeat; a computer without remote access
-- sends none, which clears it. Needs 20261227000000_device_heartbeat.sql first.

alter table public.device_heartbeats
  add column dashboard_url text check (dashboard_url is null or (length(dashboard_url) <= 200 and dashboard_url ~ '^https://[a-z0-9.-]+$'));

-- Replaced rather than overloaded, so a call naming only p_version and p_started_at still finds one function.
drop function public.device_heartbeat(text, timestamptz);

create function public.device_heartbeat(p_version text, p_started_at timestamptz default null, p_dashboard_url text default null)
returns void
language sql volatile security definer set search_path = ''
as $$
  insert into public.device_heartbeats (restaurant_id, last_seen_at, app_version, started_at, dashboard_url)
  select r.id, now(), left(coalesce(p_version, ''), 40), p_started_at,
         case when p_dashboard_url ~ '^https://[a-z0-9.-]+$' and length(p_dashboard_url) <= 200 then p_dashboard_url end
  from public.restaurants r where r.auth_user_id = auth.uid()
  on conflict (restaurant_id) do update
    set last_seen_at = excluded.last_seen_at, app_version = excluded.app_version,
        started_at = excluded.started_at, dashboard_url = excluded.dashboard_url;
$$;

revoke all on function public.device_heartbeat(text, timestamptz, text) from public, anon;
grant execute on function public.device_heartbeat(text, timestamptz, text) to authenticated;
