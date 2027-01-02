-- Limits on how much one connection can send through the public forms, and on the visit counter.
--
-- Run in Supabase: Dashboard → SQL Editor → New query → paste → Run. Safe to run again (it keeps limits you changed).
-- Run AFTER admin.sql, analytics.sql, helpers.sql and star-signup.sql.
-- The limits sit on the tables themselves, so re-running any of the other files later doesn't switch them off.
--
-- What is limited
--   member    sign-ups to any campaign list        20 an hour and 60 a day from one connection, 1,000 an hour in all
--   helper    offers to volunteer                   5 an hour and 10 a day from one connection,   100 an hour in all
--   removal   "remove my star" emails               5 an hour and 10 a day from one connection,    60 an hour in all
--   view      page views in the visit counter      about  50,000 a day in all
--   event     clicks and other events              about 100,000 a day in all
-- "One connection" is one home, office or phone. Over a form limit the site says it didn't work and to try again
-- later. Over a visit limit, visits stop being recorded for an hour at a time; the sites themselves work as normal.
-- The admin dashboard, the SQL Editor and the Edge Functions are never limited.
--
-- Many people signing up on the same Wi-Fi, at a stall or a talk? Raise the limit for the day, then put it back:
--   update public.request_limits set per_hour = 300, per_day = 1000 where kind = 'member';
--   update public.request_limits set per_hour = 20,  per_day = 60   where kind = 'member';
--
-- Privacy: the IP address is never stored. For the forms, a one-way fingerprint of the connection (SHA-256 with a
-- secret salt) is kept for a day, on its own, with no link to the person's record. The privacy policies say so.
-- The visit counter's limits only count rows and keep nothing.

-- ── The limits (empty = no limit) ────────────────────────────────────────────────────
create table if not exists public.request_limits (
  kind         text primary key,
  per_hour     integer check (per_hour > 0),     -- from one connection
  per_day      integer check (per_day > 0),
  total_hour   integer check (total_hour > 0),   -- from everyone together
  total_day    integer check (total_day > 0),
  paused_until timestamptz                       -- visit counter only: set when total_day is reached
);
alter table public.request_limits enable row level security;
revoke all on table public.request_limits from anon, authenticated, public;

insert into public.request_limits (kind, per_hour, per_day, total_hour, total_day) values
  ('member',  20, 60, 1000, null),
  ('helper',   5, 10,  100, null),
  ('removal',  5, 10,   60, null),
  ('view',  null, null, null, 50000),
  ('event', null, null, null, 100000)
on conflict (kind) do nothing;

-- ── Recent requests (deleted after a day) ────────────────────────────────────────────
create table if not exists public.request_log (
  kind       text not null,
  connection text,                             -- salted fingerprint, never the IP address
  created_at timestamptz not null default now()
);
create index if not exists request_log_connection on public.request_log (kind, connection, created_at);
create index if not exists request_log_time       on public.request_log (kind, created_at);
alter table public.request_log enable row level security;
revoke all on table public.request_log from anon, authenticated, public;

insert into public.internal_settings (key, value)
values ('limits_salt', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

-- ── Forms: note the request, or refuse it with "429 Too Many Requests" ───────────────
create or replace function public.check_request_limit(p_kind text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  headers json := nullif(current_setting('request.headers', true), '')::json;
  claims  json := nullif(current_setting('request.jwt.claims', true), '')::json;
  lim     public.request_limits;
  ip      inet;
  conn    text;
  n_hour  int;
  n_day   int;
begin
  -- No request headers: the SQL Editor or a scheduled job. Service role: our own Edge Functions.
  if headers is null or claims ->> 'role' = 'service_role' or public.is_admin() then return; end if;
  select * into lim from public.request_limits where kind = p_kind;
  if not found then return; end if;

  begin
    ip := (headers ->> 'cf-connecting-ip')::inet;
  exception when others then ip := null;
  end;
  if ip is not null then
    -- A home or phone on IPv6 has a whole /64 block of addresses, so count the block as one connection.
    if family(ip) = 6 then ip := network(set_masklen(ip, 64)); end if;
    select encode(sha256(convert_to(host(ip) || ':' || value, 'UTF8')), 'hex') into conn
      from public.internal_settings where key = 'limits_salt';
    perform pg_advisory_xact_lock(hashtext('request-limit:' || p_kind || ':' || conn));  -- one at a time per connection
    select count(*) filter (where created_at > now() - interval '1 hour'), count(*) into n_hour, n_day
      from public.request_log
     where kind = p_kind and connection = conn and created_at > now() - interval '1 day';
    if n_hour >= lim.per_hour or n_day >= lim.per_day then
      raise sqlstate 'PT429' using message = 'Too many requests', hint = 'Please try again later.';
    end if;
  end if;

  select count(*) filter (where created_at > now() - interval '1 hour'), count(*) into n_hour, n_day
    from public.request_log where kind = p_kind and created_at > now() - interval '1 day';
  if n_hour >= lim.total_hour or n_day >= lim.total_day then
    raise sqlstate 'PT429' using message = 'Too many requests', hint = 'Please try again later.';
  end if;

  insert into public.request_log (kind, connection) values (p_kind, conn);
end $$;
revoke all on function public.check_request_limit(text) from public, anon, authenticated;

create or replace function public.limit_requests()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.check_request_limit(tg_argv[0]);
  return new;
end $$;
revoke all on function public.limit_requests() from public, anon, authenticated;

drop trigger if exists members_limit on public.members;
create trigger members_limit before insert on public.members
  for each row execute function public.limit_requests('member');

drop trigger if exists members_removal_limit on public.members;
create trigger members_removal_limit before update of removal_sent_at on public.members
  for each row when (new.removal_sent_at is distinct from old.removal_sent_at)
  execute function public.limit_requests('removal');

drop trigger if exists helpers_limit on public.helpers;
create trigger helpers_limit before insert on public.helpers
  for each row execute function public.limit_requests('helper');

-- ── Visit counter: past the daily limit, stop adding rows for an hour at a time ──────
create or replace function public.limit_visits()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  lim     public.request_limits;
  reached boolean;
begin
  select * into lim from public.request_limits where kind = tg_argv[0];
  if lim.paused_until > now() then return null; end if;
  -- Counting a busy day takes a few milliseconds, so only about one new row in 50 does it.
  if lim.total_day is null or random() > 0.02 then return new; end if;
  if tg_argv[0] = 'view' then
    reached := (select count(*) from public.analytics_views  where created_at > now() - interval '1 day') >= lim.total_day;
  else
    reached := (select count(*) from public.analytics_events where created_at > now() - interval '1 day') >= lim.total_day;
  end if;
  if not reached then return new; end if;
  update public.request_limits set paused_until = now() + interval '1 hour' where kind = lim.kind;
  return null;
end $$;
revoke all on function public.limit_visits() from public, anon, authenticated;

drop trigger if exists analytics_views_limit on public.analytics_views;
create trigger analytics_views_limit before insert on public.analytics_views
  for each row execute function public.limit_visits('view');

drop trigger if exists analytics_events_limit on public.analytics_events;
create trigger analytics_events_limit before insert on public.analytics_events
  for each row execute function public.limit_visits('event');

-- ── Tidy up every hour ───────────────────────────────────────────────────────────────
select cron.schedule('clear-request-log', '23 * * * *',
  $job$ delete from public.request_log where created_at < now() - interval '1 day'; $job$);
