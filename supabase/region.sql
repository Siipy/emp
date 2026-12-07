-- UK region for members: the optional "Where do you live?" choice on the sign-up form, and the
-- public map at endmarginalpricing.org/map/.
--
-- Run once in Supabase: Dashboard → SQL Editor → New query → paste → Run. Safe to re-run.
-- Run it in the project whose address starts with qcpxvlskszgglzvrxdsz.
--
-- What is stored: one of twelve region codes (NE, NW, YH, EM, WM, EE, LON, SE, SW, SCT, WLS, NIR)
-- or nothing. Never a postcode, town or address. Deleting a member (unsubscribe) deletes it too.
--
-- The public map calls campaign_region_map('end-marginal-pricing') and gets one row per region
-- with at least 5 members: region (code) and stars (count). It never returns a row, an email or
-- a time. Counts only include sign-ups from before the start of the current hour and are nudged
-- by -1, 0 or +1 (re-drawn hourly from a secret only the database knows), so nobody can submit
-- an email and watch a number move to test whether someone has joined. Regions under 5 members
-- are left out altogether.

do $$ begin
  if to_regclass('public.members') is null then
    raise exception 'No members table here, so this is the wrong Supabase project. Open the project whose address starts with qcpxvlskszgglzvrxdsz and run this again.';
  end if;
end $$;

-- Region of the UK a member chose at sign-up (optional; see region.sql).
alter table public.members add column if not exists region text;
alter table public.members drop constraint if exists region_shape;
alter table public.members add  constraint region_shape check (region is null or region in ('NE','NW','YH','EM','WM','EE','LON','SE','SW','SCT','WLS','NIR'));

-- Replace join_campaign() with a version that also takes the optional region.
-- (The sign-up form falls back to the older call if this has not been run yet.)
drop function if exists public.join_campaign(text, text, text, text);
drop function if exists public.join_campaign(text, text, text, text, text, text);
-- Add a member to one campaign. Returns nothing either way.
-- Keep the copies in schema.sql, country.sql and referrals.sql identical.
-- The seven-argument version (before p_country existed) would sit beside this one and make calls ambiguous.
drop function if exists public.join_campaign(text, text, text, text, text, text, text);
create or replace function public.join_campaign(p_campaign text, p_email text, p_first_name text, p_consent_text text,
                                                p_invite_code text default null, p_invited_by text default null,
                                                p_region text default null, p_country text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  c   text;
  src text;
  own text := case when p_invite_code ~ '^[a-z0-9]{8,16}$' then p_invite_code end;
  by_ text := case when p_invited_by  ~ '^[a-z0-9]{8,16}$' then p_invited_by  end;
begin
  if p_consent_text is null or btrim(p_consent_text) = '' then
    raise exception 'consent required';
  end if;
  if not exists (select 1 from public.campaigns where slug = p_campaign) then
    raise exception 'unknown campaign';
  end if;
  if own is not null and exists (select 1 from public.members where invite_code = own) then
    own := null;   -- the browser made a code someone already has: go without one
  end if;
  if by_ = own then by_ := null; end if;
  if p_campaign in ('federalise-europe') then
    if p_country is null then
      -- The form did not send a country (older page): use the connection's country, as before.
      c := public.request_country();
      src := 'signup';
    else
      -- The member confirmed or changed it on the form, which pre-fills it from their connection
      -- (so a VPN can't give a wrong country). 'ZZ' means they chose not to say: store nothing.
      c := upper(btrim(p_country));
      if c !~ '^[A-Z]{2}$' or c in ('ZZ', 'XX', 'T1') then c := null; end if;
      src := 'chosen';
    end if;
  end if;
  insert into public.members (campaign, email, first_name, consent_text, country, country_source, invite_code, invited_by, region)
  values (p_campaign, lower(btrim(p_email)), nullif(btrim(p_first_name), ''), btrim(p_consent_text),
          c, case when c is null then null else src end, own, by_,
          case when p_region in ('NE','NW','YH','EM','WM','EE','LON','SE','SW','SCT','WLS','NIR') then p_region end)
  on conflict (campaign, (lower(email))) do nothing;
  if by_ is not null then
    insert into public.invite_joins (code, email_hash)
    values (by_, encode(extensions.digest(lower(btrim(p_email)) || ':' || by_, 'sha256'), 'hex'))
    on conflict do nothing;
  end if;
end;
$$;
revoke all on function public.join_campaign(text, text, text, text, text, text, text, text) from public;
grant execute on function public.join_campaign(text, text, text, text, text, text, text, text) to anon, authenticated;

-- Public map: one row per region with enough members to show.
create or replace function public.campaign_region_map(p_campaign text)
returns table (region text, stars integer)
language sql
stable
security definer
set search_path = ''
as $$
  with secret as (
    select coalesce((select m.unsubscribe_token::text from public.members m
                     order by m.created_at, m.id limit 1), '') as s
  ),
  counts as (
    select m.region, count(*)::int as n
    from public.members m
    where m.campaign = p_campaign
      and m.region is not null
      and m.created_at < date_trunc('hour', now())
    group by m.region
    having count(*) >= 5
  )
  select c.region,
         greatest(5, c.n + get_byte(decode(md5(
           s.s || 'region' || c.region || to_char(now() at time zone 'UTC', 'YYYY-MM-DD HH24')
         ), 'hex'), 0) % 3 - 1)
  from counts c cross join secret s
  order by 2 desc;
$$;
revoke all on function public.campaign_region_map(text) from public;
grant execute on function public.campaign_region_map(text) to anon, authenticated;

-- Exact breakdown for the admin dashboard. Runs as the caller, so the admin-only
-- row-level security on members still applies.
create or replace function public.member_regions(p_campaign text)
returns table (region text, members bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select m.region, count(*) from public.members m
  where m.campaign = p_campaign
  group by m.region
  order by count(*) desc, m.region nulls last;
$$;
revoke all on function public.member_regions(text) from public, anon;
grant execute on function public.member_regions(text) to authenticated;
