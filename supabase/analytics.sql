-- Visitor statistics for all four sites, without cookies.
--
-- Run in the Supabase project qcpxvlskszgglzvrxdsz (the one with the members list):
-- Dashboard → SQL Editor → New query → paste → Run. Run AFTER admin.sql. Safe to run again.
--
-- Sites that report here: endmarginalpricing.org, federalise.eu, ascotphotography.uk, dylanalcoy.com.
-- Each site loads a small script (assets/analytics.js or /analytics.js) that calls the three
-- track_* functions below. The dashboard is endmarginalpricing.org/admin/analytics.html.
--
-- How it stays cookie-free and private
-- • Nothing is stored on the visitor's device: no cookies, no localStorage, no fingerprint script.
--   So no consent banner is needed under PECR.
-- • A visitor is a one-way hash of (today's random salt, site, IP address, browser user agent).
--   The salt is replaced every day and the old one deleted, so the hash can't be reversed or
--   linked across days or sites. The IP address itself is never stored.
-- • Country comes from Cloudflare's cf-ipcountry header (two letters), as for member sign-ups.
-- • Page addresses are stored without their query string, except utm_* campaign tags.
-- • Rows older than 25 months are deleted automatically.
--
-- How it's locked down
-- • The public key can't read or change the tables. It can only call track_view, track_ping
--   and track_event, which only accept the four sites above.
-- • Only admins (public.admins) can call analytics_report().

-- ── Sites ──────────────────────────────────────────────────────────────────────────
create table if not exists public.analytics_sites (
  host  text primary key,
  name  text not null,
  sort  int  not null default 0
);
insert into public.analytics_sites (host, name, sort) values
  ('endmarginalpricing.org', 'End Marginal Pricing', 1),
  ('federalise.eu',          'Federalise Europe',    2),
  ('ascotphotography.uk',    'Ascot Photography',    3),
  ('dylanalcoy.com',         'Dylan Alcoy',          4)
on conflict (host) do update set name = excluded.name, sort = excluded.sort;
alter table public.analytics_sites enable row level security;
revoke all on table public.analytics_sites from anon, authenticated, public;

-- ── Daily salt (only today's is kept) ──────────────────────────────────────────────
create table if not exists public.analytics_salts (
  day   date primary key,
  salt  text not null
);
alter table public.analytics_salts enable row level security;
revoke all on table public.analytics_salts from anon, authenticated, public;

-- ── Page views ─────────────────────────────────────────────────────────────────────
create table if not exists public.analytics_views (
  id            uuid primary key default gen_random_uuid(),
  site          text not null references public.analytics_sites(host) on update cascade on delete cascade,
  visitor       text not null,            -- daily salted hash, see above
  session       uuid not null,            -- a visit: views from one visitor with gaps under 30 minutes
  is_entry      boolean not null default false,
  path          text not null,
  title         text,
  referrer      text,                     -- external referrer, without query string
  ref_host      text,
  source        text not null,            -- friendly source: Instagram, Google, Direct / none, …
  utm_source    text,
  utm_medium    text,
  utm_campaign  text,
  utm_content   text,
  utm_term      text,
  country       text,
  device        text,                     -- Mobile, Tablet, Desktop
  browser       text,
  os            text,
  lang          text,
  screen_w      int,
  created_at    timestamptz not null default now(),
  last_seen     timestamptz,
  seconds       int not null default 0,   -- time the page was actually visible
  scroll        int not null default 0    -- how far down the page they got, %
);
create index if not exists analytics_views_created_idx on public.analytics_views (created_at);
create index if not exists analytics_views_site_created_idx on public.analytics_views (site, created_at);
create index if not exists analytics_views_visitor_idx on public.analytics_views (site, visitor, created_at desc);
create index if not exists analytics_views_session_idx on public.analytics_views (session);
alter table public.analytics_views enable row level security;
revoke all on table public.analytics_views from anon, authenticated, public;

-- ── Events (sign-ups, enquiries, shares, outbound clicks, …) ─────────────────────
create table if not exists public.analytics_events (
  id          bigint generated always as identity primary key,
  view_id     uuid not null references public.analytics_views(id) on delete cascade,
  site        text not null,
  session     uuid not null,
  visitor     text not null,
  path        text not null,
  name        text not null,
  props       jsonb,
  goal        boolean not null default false,  -- a conversion: sign-up, enquiry, checkout
  created_at  timestamptz not null default now()
);
create index if not exists analytics_events_created_idx on public.analytics_events (created_at);
create index if not exists analytics_events_session_idx on public.analytics_events (session);
create index if not exists analytics_events_view_idx on public.analytics_events (view_id);
alter table public.analytics_events enable row level security;
revoke all on table public.analytics_events from anon, authenticated, public;

-- ── Unsubscribes (anonymous count: which site and when, never who) ─────────────────
-- A row is added by leave_campaign() below, only when a membership was really deleted.
-- It catches both the unsubscribe page and the one-click link mail apps use.
create table if not exists public.analytics_unsubscribes (
  id          bigint generated always as identity primary key,
  site        text not null,
  created_at  timestamptz not null default now()
);
create index if not exists analytics_unsubscribes_created_idx on public.analytics_unsubscribes (created_at);
alter table public.analytics_unsubscribes enable row level security;
revoke all on table public.analytics_unsubscribes from anon, authenticated, public;

-- Same as in schema.sql, plus the anonymous count. Safe to run again.
create or replace function public.leave_campaign(p_token uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare v_campaign text; n int;
begin
  delete from public.members where unsubscribe_token = p_token returning campaign into v_campaign;
  get diagnostics n = row_count;
  if n > 0 then
    insert into public.analytics_unsubscribes (site)
    values (coalesce((select c.site from public.campaigns c where c.slug = v_campaign), v_campaign));
  end if;
  return n > 0;
end;
$$;
revoke all on function public.leave_campaign(uuid) from public;
grant execute on function public.leave_campaign(uuid) to anon, authenticated;

-- ── Helpers ────────────────────────────────────────────────────────────────────────
create or replace function public._analytics_clean(t text, n int)
returns text language sql immutable set search_path = '' as $$
  select nullif(left(btrim(regexp_replace(coalesce(t, ''), '[[:cntrl:]]', '', 'g')), n), '');
$$;
revoke all on function public._analytics_clean(text, int) from public, anon, authenticated;

-- Turns a referrer host or utm_source into a friendly name.
create or replace function public._analytics_source(p_host text, p_utm text, p_browser text)
returns text language plpgsql immutable set search_path = '' as $$
declare
  s text := lower(coalesce(nullif(btrim(p_utm), ''), nullif(btrim(p_host), '')));
begin
  if s is null then
    return case p_browser
      when 'Instagram app' then 'Instagram'
      when 'Facebook app'  then 'Facebook'
      when 'TikTok app'    then 'TikTok'
      when 'LinkedIn app'  then 'LinkedIn'
      else 'Direct / none' end;
  end if;
  s := regexp_replace(s, '^www\.', '');
  return case
    when s ~ '(^|\.)instagram\.com$' or s in ('ig', 'instagram', 'insta') then 'Instagram'
    when s ~ '(^|\.)(facebook\.com|fb\.me|fb\.com)$' or s in ('fb', 'facebook') then 'Facebook'
    when s ~ '(^|\.)threads\.(net|com)$' or s = 'threads' then 'Threads'
    when s in ('t.co', 'twitter.com', 'x.com', 'mobile.twitter.com', 'x', 'twitter') then 'X (Twitter)'
    when s ~ '(^|\.)bsky\.app$' or s = 'bluesky' then 'Bluesky'
    when s ~ '(^|\.)(linkedin\.com|lnkd\.in)$' or s = 'linkedin' then 'LinkedIn'
    when s ~ '(^|\.)tiktok\.com$' or s = 'tiktok' then 'TikTok'
    when s ~ '(^|\.)(youtube\.com|youtu\.be)$' or s = 'youtube' then 'YouTube'
    when s ~ '(^|\.)reddit\.com$' or s = 'reddit' then 'Reddit'
    when s ~ '(^|\.)(whatsapp\.com|wa\.me)$' or s = 'whatsapp' then 'WhatsApp'
    when s ~ '^(mail\.google\.com|outlook\.(live|office|office365)\.com|mail\.yahoo\.com)$' or s in ('email', 'newsletter', 'mail') then 'Email'
    when s ~ '(^|\.)google\.[a-z.]+$' or s = 'google' then 'Google'
    when s ~ '(^|\.)bing\.com$' or s = 'bing' then 'Bing'
    when s ~ '(^|\.)duckduckgo\.com$' then 'DuckDuckGo'
    when s ~ '(^|\.)ecosia\.org$' then 'Ecosia'
    when s ~ '(^|\.)yahoo\.com$' then 'Yahoo'
    when s ~ '(^|\.)(chatgpt\.com|openai\.com)$' or s = 'chatgpt.com' then 'ChatGPT'
    when s ~ '(^|\.)perplexity\.ai$' then 'Perplexity'
    when s ~ '(^|\.)claude\.ai$' then 'Claude'
    else s end;
end;
$$;
revoke all on function public._analytics_source(text, text, text) from public, anon, authenticated;

-- ── track_view: called once per page load. Returns the view id the page then pings. ──
create or replace function public.track_view(p jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  h      json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  ua     text := left(coalesce(h ->> 'user-agent', ''), 500);
  ip     text := coalesce(nullif(h ->> 'cf-connecting-ip', ''), nullif(btrim(split_part(h ->> 'x-forwarded-for', ',', 1)), ''), '');
  v_site text := regexp_replace(lower(coalesce(p ->> 'site', '')), '^www\.', '');
  v_path text := public._analytics_clean(p ->> 'path', 300);
  v_salt text;
  v_vis  text;
  v_sess uuid;
  v_id   uuid;
  v_ctry text := upper(btrim(coalesce(h ->> 'cf-ipcountry', '')));
  v_brw  text;
  v_os   text;
  v_dev  text;
  v_ref  text := public._analytics_clean(p ->> 'referrer', 500);
  v_rhost text;
  v_utm_s text := lower(public._analytics_clean(p ->> 'utm_source', 100));
  v_w    int;
begin
  if not exists (select 1 from public.analytics_sites where host = v_site) then return null; end if;
  if v_path is null or left(v_path, 1) <> '/' then return null; end if;
  if ua = '' or ua ~* '(bot|crawl|spider|slurp|headless|lighthouse|pagespeed|pingdom|uptime|monitor|preview|scan|facebookexternalhit|embedly|curl|wget|python|java/|httpclient|axios|node-fetch|go-http|okhttp|phantom|selenium|puppeteer|playwright)' then
    return null;
  end if;

  -- today's salt; first view of the day also clears yesterday's salt and old rows
  select salt into v_salt from public.analytics_salts where day = current_date;
  if v_salt is null then
    insert into public.analytics_salts (day, salt) values (current_date, gen_random_uuid()::text || gen_random_uuid()::text)
    on conflict (day) do nothing;
    select salt into v_salt from public.analytics_salts where day = current_date;
    delete from public.analytics_salts where day < current_date;
    delete from public.analytics_views where created_at < now() - interval '25 months';
  end if;
  v_vis := left(encode(sha256(convert_to(v_salt || '|' || v_site || '|' || ip || '|' || ua, 'UTF8')), 'hex'), 24);

  -- browser, OS, device from the user agent
  v_brw := case
    when ua ~ 'Instagram' then 'Instagram app'
    when ua ~ 'FBAN|FBAV|FB_IAB' then 'Facebook app'
    when ua ~ 'musical_ly|BytedanceWebview|TikTok' then 'TikTok app'
    when ua ~ 'LinkedInApp' then 'LinkedIn app'
    when ua ~ 'Edg[A]?/|EdgiOS' then 'Edge'
    when ua ~ 'OPR/|Opera' then 'Opera'
    when ua ~ 'SamsungBrowser' then 'Samsung Internet'
    when ua ~ 'Firefox/|FxiOS' then 'Firefox'
    when ua ~ 'CriOS|Chrome/' then 'Chrome'
    when ua ~ 'Safari/' then 'Safari'
    else 'Other' end;
  v_os := case
    when ua ~ 'iPhone|iPod' then 'iOS'
    when ua ~ 'iPad' then 'iPadOS'
    when ua ~ 'Android' then 'Android'
    when ua ~ 'Windows' then 'Windows'
    when ua ~ 'CrOS' then 'ChromeOS'
    when ua ~ 'Mac OS X|Macintosh' then case when (p ->> 'touch') = '1' then 'iPadOS' else 'macOS' end
    when ua ~ 'Linux' then 'Linux'
    else 'Other' end;
  v_w := case when (p ->> 'screen') ~ '^\d{1,5}$' then (p ->> 'screen')::int end;
  v_dev := case
    when v_os = 'iPadOS' or ua ~* 'tablet' or (v_os = 'Android' and ua !~ 'Mobile') then 'Tablet'
    when ua ~ 'Mobi|iPhone|iPod' or v_os = 'Android' then 'Mobile'
    when v_w is not null and v_w < 600 then 'Mobile'
    else 'Desktop' end;

  if v_ctry !~ '^[A-Z]{2}$' or v_ctry in ('XX', 'T1') then v_ctry := null; end if;

  v_rhost := lower(substring(v_ref from '^[a-zA-Z][a-zA-Z0-9+.-]*://([^/:?#]+)'));
  v_rhost := regexp_replace(v_rhost, '^www\.', '');
  if v_rhost = v_site then v_ref := null; v_rhost := null; end if;

  -- same visit if this visitor was on the site in the last 30 minutes
  select session into v_sess from public.analytics_views
   where site = v_site and visitor = v_vis
     and created_at > now() - interval '1 day'
     and coalesce(last_seen, created_at) > now() - interval '30 minutes'
   order by created_at desc limit 1;

  insert into public.analytics_views (site, visitor, session, is_entry, path, title, referrer, ref_host, source,
    utm_source, utm_medium, utm_campaign, utm_content, utm_term, country, device, browser, os, lang, screen_w, last_seen)
  values (v_site, v_vis, coalesce(v_sess, gen_random_uuid()), v_sess is null, v_path,
    public._analytics_clean(p ->> 'title', 200), v_ref, v_rhost,
    public._analytics_source(v_rhost, v_utm_s, v_brw),
    v_utm_s,
    lower(public._analytics_clean(p ->> 'utm_medium', 100)),
    public._analytics_clean(p ->> 'utm_campaign', 150),
    public._analytics_clean(p ->> 'utm_content', 150),
    public._analytics_clean(p ->> 'utm_term', 150),
    v_ctry, v_dev, v_brw, v_os,
    public._analytics_clean(p ->> 'lang', 20), v_w, now())
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.track_view(jsonb) from public;
grant execute on function public.track_view(jsonb) to anon, authenticated;

-- ── track_ping: how long the page was visible and how far they scrolled ────────────
create or replace function public.track_ping(p_id uuid, p_seconds int, p_scroll int)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.analytics_views
     set seconds   = greatest(seconds, least(greatest(coalesce(p_seconds, 0), 0), 14400)),
         scroll    = greatest(scroll, least(greatest(coalesce(p_scroll, 0), 0), 100)),
         last_seen = now()
   where id = p_id and created_at > now() - interval '6 hours';
$$;
revoke all on function public.track_ping(uuid, int, int) from public;
grant execute on function public.track_ping(uuid, int, int) to anon, authenticated;

-- ── track_event: a named action on a page ──────────────────────────────────────────
create or replace function public.track_event(p_id uuid, p_name text, p_props jsonb default null, p_goal boolean default false)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.analytics_views;
  n text := public._analytics_clean(p_name, 60);
  pr jsonb := case when jsonb_typeof(p_props) = 'object' and length(p_props::text) <= 1000 then p_props end;
begin
  if n is null then return; end if;
  select * into v from public.analytics_views where id = p_id and created_at > now() - interval '6 hours';
  if not found then return; end if;
  -- at most 200 events per page view
  if (select count(*) from public.analytics_events where view_id = p_id) >= 200 then return; end if;
  insert into public.analytics_events (view_id, site, session, visitor, path, name, props, goal)
  values (v.id, v.site, v.session, v.visitor, v.path, n, pr, coalesce(p_goal, false));
  update public.analytics_views set last_seen = now() where id = v.id;
end;
$$;
revoke all on function public.track_event(uuid, text, jsonb, boolean) from public;
grant execute on function public.track_event(uuid, text, jsonb, boolean) to anon, authenticated;

-- ── analytics_report: everything the dashboard shows, in one call (admins only) ────
-- p_site: a host, or null for all sites. p_filter: optional {"path","country","source","device",
-- "browser","os","utm_campaign","utm_medium","event"}; it keeps the visits that match.
drop function if exists public.analytics_report(text, timestamptz, timestamptz, text, jsonb);
create or replace function public.analytics_report(
  p_site text, p_from timestamptz, p_to timestamptz,
  p_tz text default 'Europe/London', p_filter jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  f      jsonb := coalesce(p_filter, '{}'::jsonb);
  tz     text := coalesce(nullif(p_tz, ''), 'Europe/London');
  hourly boolean := (p_to - p_from) <= interval '48 hours';
  span   interval := p_to - p_from;
  v_out  jsonb;
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  perform 1 from pg_catalog.pg_timezone_names where name = tz;
  if not found then tz := 'Europe/London'; end if;

  -- visits that touch the period, with the first page's source attached
  create temp table _v on commit drop as
  select v.*, e.source as s_source, e.ref_host as s_ref_host, e.referrer as s_referrer,
         e.utm_source as s_utm_source, e.utm_medium as s_utm_medium, e.utm_campaign as s_utm_campaign,
         e.utm_content as s_utm_content, e.path as s_entry
    from public.analytics_views v
    left join lateral (
      select x.* from public.analytics_views x where x.session = v.session order by x.created_at limit 1
    ) e on true
   where v.created_at >= p_from and v.created_at < p_to
     and (p_site is null or v.site = p_site);

  -- apply filters at visit level
  if f <> '{}'::jsonb then
    delete from _v where session not in (
      select session from _v g
       group by session
      having (f ->> 'path' is null or bool_or(g.path = f ->> 'path'))
         and (f ->> 'country' is null or bool_or(coalesce(g.country, '') = f ->> 'country'))
         and (f ->> 'device' is null or bool_or(g.device = f ->> 'device'))
         and (f ->> 'browser' is null or bool_or(g.browser = f ->> 'browser'))
         and (f ->> 'os' is null or bool_or(g.os = f ->> 'os'))
         and (f ->> 'source' is null or bool_or(g.s_source = f ->> 'source'))
         and (f ->> 'utm_campaign' is null or bool_or(coalesce(g.s_utm_campaign, '') = f ->> 'utm_campaign'))
         and (f ->> 'utm_medium' is null or bool_or(coalesce(g.s_utm_medium, '') = f ->> 'utm_medium'))
         and (f ->> 'entry' is null or bool_or(g.s_entry = f ->> 'entry'))
         and (f ->> 'event' is null or exists (select 1 from public.analytics_events ev where ev.session = g.session and ev.name = f ->> 'event'))
    );
  end if;

  create temp table _e on commit drop as
  select ev.* from public.analytics_events ev
   where ev.created_at >= p_from and ev.created_at < p_to
     and ev.session in (select distinct session from _v);

  -- one row per visit
  create temp table _s on commit drop as
  select session, min(site) as site, min(visitor) as visitor,
         min(created_at) as started, max(coalesce(last_seen, created_at)) as ended,
         count(*) as views, sum(seconds) as seconds,
         (array_agg(path order by created_at))[1] as entry,
         (array_agg(path order by created_at desc))[1] as exit,
         min(s_source) as source, min(s_ref_host) as ref_host, min(s_referrer) as referrer,
         min(s_utm_source) as utm_source, min(s_utm_medium) as utm_medium, min(s_utm_campaign) as utm_campaign, min(s_utm_content) as utm_content,
         min(country) as country, min(device) as device, min(browser) as browser, min(os) as os, min(lang) as lang,
         exists (select 1 from _e where _e.session = _v.session and _e.goal) as converted,
         (select count(*) from _e where _e.session = _v.session) as events
    from _v group by session;

  -- per-view exit flag
  create temp table _x on commit drop as
  select v.*, row_number() over (partition by v.session order by v.created_at desc) = 1 as is_exit
    from _v v;

  select jsonb_build_object(
    'site', p_site, 'from', p_from, 'to', p_to, 'tz', tz, 'hourly', hourly,

    'totals', (select jsonb_build_object(
        'visitors', count(distinct visitor),
        'visits', count(*),
        'views', coalesce(sum(views), 0),
        'views_per_visit', round(coalesce(avg(views), 0), 2),
        'bounce_rate', round(coalesce(avg(case when views = 1 and events = 0 then 100 else 0 end), 0), 1),
        'avg_visit_seconds', round(coalesce(avg(seconds), 0)),
        'conversions', count(*) filter (where converted),
        'conversion_rate', round(coalesce(avg(case when converted then 100 else 0 end), 0), 2),
        'events', coalesce(sum(events), 0)
      ) from _s),

    'unsubscribes', (select count(*) from public.analytics_unsubscribes u
                      where u.created_at >= p_from and u.created_at < p_to and (p_site is null or u.site = p_site)),
    'unsubscribes_previous', (select count(*) from public.analytics_unsubscribes u
                      where u.created_at >= p_from - span and u.created_at < p_from and (p_site is null or u.site = p_site)),

    -- Newsletters sent in this period (anonymous: no addresses). For each send, the people who
    -- unsubscribed from that site, and the visits that arrived through an email link (utm_medium=email),
    -- from the send until the next send of the same newsletter, for at most 7 days.
    'newsletters', (select coalesce(jsonb_agg(r order by r.sent_at desc), '[]'::jsonb) from (
        select w.created_at as sent_at, w.subject, w.sent, w.recipients, w.failed, w.status, w.site,
               (select count(*) from public.analytics_unsubscribes u
                 where u.site = w.site and u.created_at >= w.created_at and u.created_at < w.until) as unsubscribes,
               (select count(distinct av.session) from public.analytics_views av
                 where av.site = w.site and lower(av.utm_medium) = 'email'
                   and av.created_at >= w.created_at and av.created_at < w.until) as visits
          from (select es.created_at, es.subject, es.sent, es.recipients, es.failed, es.status,
                       coalesce(c.site, es.campaign) as site,
                       least(now(), es.created_at + interval '7 days',
                             coalesce((select min(n.created_at) from public.email_sends n
                                        where n.campaign = es.campaign and n.kind = 'broadcast' and n.created_at > es.created_at),
                                      'infinity'::timestamptz)) as until
                  from public.email_sends es
                  left join public.campaigns c on c.slug = es.campaign
                 where es.kind = 'broadcast' and es.created_at >= p_from and es.created_at < p_to) w
         where p_site is null or w.site = p_site
         order by w.created_at desc limit 50) r),

    'page_totals', (select jsonb_build_object(
        'avg_page_seconds', round(coalesce(avg(seconds) filter (where seconds > 0), 0)),
        'avg_scroll', round(coalesce(avg(scroll) filter (where scroll > 0), 0))
      ) from _v),

    -- the same totals for the period just before, for comparison
    'previous', (select jsonb_build_object(
        'visitors', count(distinct pv.visitor),
        'visits', count(distinct pv.session),
        'views', count(*),
        'avg_page_seconds', round(coalesce(avg(pv.seconds) filter (where pv.seconds > 0), 0))
      ) from public.analytics_views pv
      where pv.created_at >= p_from - span and pv.created_at < p_from
        and (p_site is null or pv.site = p_site)),

    'live', (select count(distinct (lv.site, lv.visitor)) from public.analytics_views lv
              where coalesce(lv.last_seen, lv.created_at) > now() - interval '5 minutes'
                and (p_site is null or lv.site = p_site)),

    'series', (select coalesce(jsonb_agg(jsonb_build_object('t', b.t, 'visitors', coalesce(d.visitors, 0), 'visits', coalesce(d.visits, 0), 'views', coalesce(d.views, 0), 'conversions', coalesce(c.n, 0), 'unsubscribes', coalesce(u.n, 0)) order by b.t), '[]'::jsonb)
      from generate_series(
             date_trunc(case when hourly then 'hour' else 'day' end, p_from at time zone tz),
             date_trunc(case when hourly then 'hour' else 'day' end, (p_to - interval '1 second') at time zone tz),
             case when hourly then interval '1 hour' else interval '1 day' end) as b(t)
      left join (select date_trunc(case when hourly then 'hour' else 'day' end, created_at at time zone tz) as t,
                        count(distinct visitor) as visitors, count(distinct session) as visits, count(*) as views
                   from _v group by 1) d on d.t = b.t
      left join (select date_trunc(case when hourly then 'hour' else 'day' end, created_at at time zone tz) as t, count(distinct session) as n
                   from _e where goal group by 1) c on c.t = b.t
      left join (select date_trunc(case when hourly then 'hour' else 'day' end, created_at at time zone tz) as t, count(*) as n
                   from public.analytics_unsubscribes
                  where created_at >= p_from and created_at < p_to and (p_site is null or site = p_site) group by 1) u on u.t = b.t),

    'sites', (select coalesce(jsonb_agg(r order by r.sort), '[]'::jsonb) from (
        select st.host, st.name, st.sort,
               count(distinct s.visitor) as visitors, count(s.session) as visits, coalesce(sum(s.views), 0) as views,
               round(coalesce(avg(s.seconds), 0)) as avg_visit_seconds,
               round(coalesce(avg(case when s.views = 1 and s.events = 0 then 100 else 0 end), 0), 1) as bounce_rate,
               count(*) filter (where s.converted) as conversions
          from public.analytics_sites st left join _s s on s.site = st.host
         where p_site is null or st.host = p_site
         group by st.host, st.name, st.sort) r),

    'pages', (select coalesce(jsonb_agg(r order by r.views desc), '[]'::jsonb) from (
        select site, path, max(title) as title, count(*) as views, count(distinct visitor) as visitors,
               count(*) filter (where is_entry) as entries, count(*) filter (where is_exit) as exits,
               round(coalesce(avg(seconds) filter (where seconds > 0), 0)) as avg_seconds,
               round(coalesce(avg(scroll) filter (where scroll > 0), 0)) as avg_scroll
          from _x group by site, path order by count(*) desc limit 200) r),

    'entries', (select coalesce(jsonb_agg(r order by r.visits desc), '[]'::jsonb) from (
        select site, entry as path, count(*) as visits, count(distinct visitor) as visitors,
               round(avg(case when views = 1 and events = 0 then 100 else 0 end), 1) as bounce_rate,
               round(avg(seconds)) as avg_visit_seconds,
               count(*) filter (where converted) as conversions
          from _s group by site, entry order by count(*) desc limit 100) r),

    'sources', (select coalesce(jsonb_agg(r order by r.visits desc), '[]'::jsonb) from (
        select source as name, count(*) as visits, count(distinct visitor) as visitors,
               round(avg(case when views = 1 and events = 0 then 100 else 0 end), 1) as bounce_rate,
               round(avg(seconds)) as avg_visit_seconds, round(avg(views), 1) as views_per_visit,
               count(*) filter (where converted) as conversions
          from _s group by source order by count(*) desc limit 100) r),

    'referrers', (select coalesce(jsonb_agg(r order by r.visits desc), '[]'::jsonb) from (
        select referrer as name, count(*) as visits, count(distinct visitor) as visitors,
               count(*) filter (where converted) as conversions
          from _s where referrer is not null group by referrer order by count(*) desc limit 100) r),

    'campaigns', (select coalesce(jsonb_agg(r order by r.visits desc), '[]'::jsonb) from (
        select coalesce(utm_campaign, '—') as campaign, coalesce(utm_source, '—') as source, coalesce(utm_medium, '—') as medium,
               coalesce(utm_content, '—') as content,
               count(*) as visits, count(distinct visitor) as visitors,
               round(avg(seconds)) as avg_visit_seconds,
               count(*) filter (where converted) as conversions
          from _s where utm_source is not null or utm_medium is not null or utm_campaign is not null
         group by 1, 2, 3, 4 order by count(*) desc limit 100) r),

    'countries', (select coalesce(jsonb_agg(r order by r.visits desc), '[]'::jsonb) from (
        select country as code, count(*) as visits, count(distinct visitor) as visitors,
               round(avg(seconds)) as avg_visit_seconds, count(*) filter (where converted) as conversions
          from _s group by country order by count(*) desc) r),

    'devices', (select coalesce(jsonb_agg(r order by r.visits desc), '[]'::jsonb) from (
        select device as name, count(*) as visits, count(distinct visitor) as visitors,
               round(avg(seconds)) as avg_visit_seconds, count(*) filter (where converted) as conversions
          from _s group by device) r),
    'browsers', (select coalesce(jsonb_agg(r order by r.visits desc), '[]'::jsonb) from (
        select browser as name, count(*) as visits, count(distinct visitor) as visitors,
               round(avg(seconds)) as avg_visit_seconds, count(*) filter (where converted) as conversions
          from _s group by browser) r),
    'os', (select coalesce(jsonb_agg(r order by r.visits desc), '[]'::jsonb) from (
        select os as name, count(*) as visits, count(distinct visitor) as visitors,
               round(avg(seconds)) as avg_visit_seconds, count(*) filter (where converted) as conversions
          from _s group by os) r),
    'languages', (select coalesce(jsonb_agg(r order by r.visits desc), '[]'::jsonb) from (
        select coalesce(lang, '—') as name, count(*) as visits, count(distinct visitor) as visitors
          from _s group by 1 order by count(*) desc limit 50) r),

    'durations', (select coalesce(jsonb_agg(r order by r.ord), '[]'::jsonb) from (
        select b.ord, b.label, count(s.session) as visits
          from (values (1, 'Under 10s', 0, 10), (2, '10–30s', 10, 30), (3, '30s–1m', 30, 60), (4, '1–3m', 60, 180),
                       (5, '3–10m', 180, 600), (6, '10–30m', 600, 1800), (7, '30m+', 1800, 1000000000)) b(ord, label, lo, hi)
          left join _s s on s.seconds >= b.lo and s.seconds < b.hi
         group by b.ord, b.label) r),

    'heatmap', (select coalesce(jsonb_agg(jsonb_build_object('dow', dow, 'hour', hr, 'visits', n)), '[]'::jsonb) from (
        select extract(isodow from started at time zone tz)::int as dow, extract(hour from started at time zone tz)::int as hr, count(*) as n
          from _s group by 1, 2) r),

    'events', (select coalesce(jsonb_agg(r order by r.count desc), '[]'::jsonb) from (
        select name, bool_or(goal) as goal, count(*) as count, count(distinct visitor) as visitors, count(distinct session) as visits
          from _e group by name) r),

    'event_props', (select coalesce(jsonb_agg(r order by r.name, r.count desc), '[]'::jsonb) from (
        select name, key, value, count from (
          select _e.name, kv.key, kv.value #>> '{}' as value, count(*) as count,
                 row_number() over (partition by _e.name, kv.key order by count(*) desc) as rn
            from _e, jsonb_each(coalesce(_e.props, '{}'::jsonb)) kv
           group by _e.name, kv.key, kv.value #>> '{}') q where rn <= 25) r),

    'recent', (select coalesce(jsonb_agg(r order by r.started desc), '[]'::jsonb) from (
        select s.site, s.started, s.ended, s.views, s.seconds, s.source, s.referrer, s.utm_campaign, s.country, s.device, s.browser, s.os, s.converted,
               (select jsonb_agg(jsonb_build_object('path', v.path, 't', v.created_at, 'seconds', v.seconds, 'scroll', v.scroll) order by v.created_at)
                  from _v v where v.session = s.session) as pages,
               (select jsonb_agg(jsonb_build_object('name', e.name, 'path', e.path, 't', e.created_at, 'props', e.props) order by e.created_at)
                  from _e e where e.session = s.session) as events
          from _s s order by s.started desc limit 100) r)
  ) into v_out;

  drop table if exists _x; drop table if exists _s; drop table if exists _e; drop table if exists _v;
  return v_out;
end;
$$;
revoke all on function public.analytics_report(text, timestamptz, timestamptz, text, jsonb) from public, anon;
grant execute on function public.analytics_report(text, timestamptz, timestamptz, text, jsonb) to authenticated;
