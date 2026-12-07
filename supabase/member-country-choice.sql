-- Let a member confirm or change their country on the sign-up form (federalise.eu).
--
-- Run once in Supabase: Dashboard → SQL Editor → New query → paste → Run. Safe to re-run.
-- Run it AFTER country.sql (and the others), in the same project that holds the members table.
--
-- What it does
-- • visitor_country(): returns the two-letter country of the visitor's connection (the same
--   Cloudflare header country.sql already reads), or null. The sign-up form calls it to PRE-FILL
--   a "Your country" box. The IP address is never read, stored or returned, only the country.
-- • join_campaign() gets an optional last argument p_country. If the form sends it, that is
--   what is stored (country_source = 'chosen'), so someone on a VPN is not recorded in the wrong
--   country. 'ZZ' means "prefer not to say": nothing is stored. If it is not sent (an older page
--   or cached copy), the connection's country is used exactly as before.
-- • country_source may now also be 'chosen'.
--
-- Nothing breaks if this is not run yet: the form hides the country box (it checks
-- visitor_country() first) and signs people up the old way.

do $$ begin
  if to_regclass('public.members') is null then
    raise exception 'No members table here, so this is the wrong Supabase project.';
  end if;
  if to_regprocedure('public.request_country()') is null then
    raise exception 'Run country.sql first (it creates request_country()).';
  end if;
end $$;

alter table public.members drop constraint if exists country_source_kind;
alter table public.members add  constraint country_source_kind check (country_source is null or country_source in ('signup', 'admin', 'chosen'));

create or replace function public.visitor_country()
returns text
language sql
stable
security definer
set search_path = ''
as $$ select public.request_country(); $$;
revoke all on function public.visitor_country() from public;
grant execute on function public.visitor_country() to anon, authenticated;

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
