-- Which restaurant computers are switched on, for the admin dashboard's "Computer" column.
-- Each computer reports every two minutes with its app version. Nothing else is stored: no orders,
-- no addresses. Kept apart from public.restaurants so the dashboard still loads before this is applied.

create table public.device_heartbeats (
  restaurant_id uuid primary key references public.restaurants (id) on delete cascade,
  last_seen_at timestamptz not null default now(),
  app_version text not null default '' check (length(app_version) <= 40),
  started_at timestamptz
);

alter table public.device_heartbeats enable row level security;
-- No policies: only the service role (the Admin app) reads it, and computers write through the function below.
revoke all on public.device_heartbeats from anon, authenticated;

-- Called by a signed-in restaurant computer. p_started_at is when its server last started, so the
-- dashboard can show restarts.
create function public.device_heartbeat(p_version text, p_started_at timestamptz default null)
returns void
language sql volatile security definer set search_path = ''
as $$
  insert into public.device_heartbeats (restaurant_id, last_seen_at, app_version, started_at)
  select r.id, now(), left(coalesce(p_version, ''), 40), p_started_at
  from public.restaurants r where r.auth_user_id = auth.uid()
  on conflict (restaurant_id) do update
    set last_seen_at = excluded.last_seen_at, app_version = excluded.app_version, started_at = excluded.started_at;
$$;

revoke all on function public.device_heartbeat(text, timestamptz) from public, anon;
grant execute on function public.device_heartbeat(text, timestamptz) to authenticated;
