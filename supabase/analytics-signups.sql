-- Sign-ups split into "star-only" and "member" over time, for the Analytics tab.
-- Run in Supabase SQL Editor after analytics.sql and star-signup.sql. Safe to run again.
-- Reads the Sign-up event's `type` property (star or member) that federalise.eu now sends.
-- Sign-ups recorded before the split have no type and show as "before the split".

create or replace function public.analytics_signups(p_site text, p_from timestamptz, p_to timestamptz, p_tz text default 'Europe/London')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  tz     text := coalesce(nullif(p_tz, ''), 'Europe/London');
  hourly boolean := (p_to - p_from) <= interval '48 hours';
  span   interval := p_to - p_from;
  v_out  jsonb;
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  perform 1 from pg_catalog.pg_timezone_names where name = tz;
  if not found then tz := 'Europe/London'; end if;

  with ev as (
    select e.created_at, coalesce(e.props ->> 'type', 'old') as kind
      from public.analytics_events e
     where e.name = 'Sign-up' and e.created_at >= p_from - span and e.created_at < p_to
       and (p_site is null or e.site = p_site)
  )
  select jsonb_build_object(
    'series', (select coalesce(jsonb_agg(jsonb_build_object('t', b.t,
                 'star', coalesce(x.star, 0), 'member', coalesce(x.member, 0), 'old', coalesce(x.old, 0)) order by b.t), '[]'::jsonb)
      from generate_series(
             date_trunc(case when hourly then 'hour' else 'day' end, p_from at time zone tz),
             date_trunc(case when hourly then 'hour' else 'day' end, (p_to - interval '1 second') at time zone tz),
             case when hourly then interval '1 hour' else interval '1 day' end) as b(t)
      left join (select date_trunc(case when hourly then 'hour' else 'day' end, created_at at time zone tz) as t,
                        count(*) filter (where kind = 'star') as star,
                        count(*) filter (where kind = 'member') as member,
                        count(*) filter (where kind = 'old') as old
                   from ev where created_at >= p_from group by 1) x on x.t = b.t),
    'totals', (select jsonb_build_object('star', count(*) filter (where kind = 'star'), 'member', count(*) filter (where kind = 'member'), 'old', count(*) filter (where kind = 'old'))
                 from ev where created_at >= p_from),
    'previous', (select jsonb_build_object('star', count(*) filter (where kind = 'star'), 'member', count(*) filter (where kind = 'member'), 'old', count(*) filter (where kind = 'old'))
                   from ev where created_at < p_from)
  ) into v_out;
  return v_out;
end;
$$;
revoke all on function public.analytics_signups(text, timestamptz, timestamptz, text) from public, anon;
grant execute on function public.analytics_signups(text, timestamptz, timestamptz, text) to authenticated;
