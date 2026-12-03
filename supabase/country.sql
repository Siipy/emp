-- Member country: where each Federalise Europe member signed up from.
--
-- Run AFTER schema.sql and admin.sql: Dashboard → SQL Editor → New query → paste → Run.
-- Safe to run again.
--
-- How it works
-- • Every request to Supabase passes through Cloudflare, which adds a "cf-ipcountry"
--   header: the two-letter country code of the visitor's IP address. join_campaign()
--   reads that header and stores only the code (e.g. "DE"). The IP address itself is
--   never read, stored or logged by this code.
-- • Only the federalise-europe campaign records it (its privacy policy says so). To add
--   another campaign, add its slug to the list in join_campaign() and update that site's
--   privacy policy first.
-- • Unknown, Tor ("T1") and missing values are stored as blank.
-- • Members who joined before this was set up stay blank. Admins can set or change any
--   member's country by hand in /admin → Members; country_source then says 'admin'.

alter table public.members add column if not exists country        text;
alter table public.members add column if not exists country_source text;

alter table public.members drop constraint if exists country_shape;
alter table public.members add  constraint country_shape  check (country is null or country ~ '^[A-Z]{2}$');
alter table public.members drop constraint if exists country_source_kind;
alter table public.members add  constraint country_source_kind check (country_source is null or country_source in ('signup', 'admin'));

-- The two-letter country code Cloudflare gives for this request, or null.
create or replace function public.request_country()
returns text
language plpgsql
stable
set search_path = ''
as $$
declare c text;
begin
  begin
    c := upper(btrim(current_setting('request.headers', true)::json ->> 'cf-ipcountry'));
  exception when others then
    return null;
  end;
  if c is null or c !~ '^[A-Z]{2}$' or c in ('XX', 'T1') then
    return null;
  end if;
  return c;
end;
$$;
revoke all on function public.request_country() from public, anon, authenticated;

-- Same as in schema.sql (keep the two copies identical).
create or replace function public.join_campaign(p_campaign text, p_email text, p_first_name text, p_consent_text text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare c text;
begin
  if p_consent_text is null or btrim(p_consent_text) = '' then
    raise exception 'consent required';
  end if;
  if not exists (select 1 from public.campaigns where slug = p_campaign) then
    raise exception 'unknown campaign';
  end if;
  if p_campaign in ('federalise-europe') then
    c := public.request_country();
  end if;
  insert into public.members (campaign, email, first_name, consent_text, country, country_source)
  values (p_campaign, lower(btrim(p_email)), nullif(btrim(p_first_name), ''), btrim(p_consent_text),
          c, case when c is null then null else 'signup' end)
  on conflict (campaign, (lower(email))) do nothing;
end;
$$;
revoke all on function public.join_campaign(text, text, text, text) from public;
grant execute on function public.join_campaign(text, text, text, text) to anon, authenticated;

-- Admins can change a member's country (and nothing else about them).
grant update (country, country_source) on table public.members to authenticated;
drop policy if exists "admins update member country" on public.members;
create policy "admins update member country" on public.members for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- Country breakdown for the dashboard. Runs as the caller, so the admin-only
-- row-level security on members still applies.
create or replace function public.member_countries(p_campaign text)
returns table (country text, members bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select m.country, count(*) from public.members m
  where m.campaign = p_campaign
  group by m.country
  order by count(*) desc, m.country nulls last;
$$;
revoke all on function public.member_countries(text) from public, anon;
grant execute on function public.member_countries(text) to authenticated;
