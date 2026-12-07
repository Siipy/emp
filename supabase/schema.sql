-- Shared members database for Dylan's campaigns (one Supabase project, several sites).
--
-- Run this once in Supabase: Dashboard → SQL Editor → New query → paste → Run.
-- It is safe to run again.
--
-- Each campaign keeps a separate list. A person who signs up to two campaigns has two
-- rows, each with its own consent record and its own unsubscribe token, and leaving one
-- campaign never touches the other.
--
-- How it's locked down
-- • Row-level security is on and there are NO policies, and the public key has no table
--   privileges, so the websites can never read, list, change or delete rows directly.
-- • The websites can only call two functions:
--     join_campaign(campaign, email, first_name, consent_text)
--         adds a member to that campaign's list (does nothing if already there,
--         so it never reveals whether someone has signed up)
--     leave_campaign(token)
--         deletes the one campaign membership that token belongs to
-- • You read the lists yourself in Dashboard → Table Editor → members, filtered by
--   campaign (your login bypasses RLS). Never put the secret/service_role key in a site.
--
-- Adding a campaign: insert a row into public.campaigns (see the bottom of this file).

create extension if not exists pgcrypto;

create table if not exists public.campaigns (
  slug        text primary key check (slug ~ '^[a-z0-9-]{2,40}$'),
  name        text not null,
  site        text not null,
  created_at  timestamptz not null default now()
);

create table if not exists public.members (
  id                uuid primary key default gen_random_uuid(),
  campaign          text not null references public.campaigns(slug) on update cascade,
  email             text not null,
  first_name        text,
  consent_text      text not null,          -- exact wording they agreed to
  consented_at      timestamptz not null default now(),
  unsubscribe_token uuid not null default gen_random_uuid() unique,
  created_at        timestamptz not null default now(),
  constraint email_shape    check (email ~* '^[^\s@]+@[^\s@]+\.[^\s@]+$' and char_length(email) <= 254),
  constraint name_length    check (first_name is null or char_length(first_name) <= 80),
  constraint consent_length check (char_length(consent_text) <= 500)
);

create unique index if not exists members_campaign_email_key on public.members (campaign, lower(email));

-- Country each member signed up from (see country.sql for how it's worked out).
alter table public.members add column if not exists country        text;
alter table public.members add column if not exists country_source text;

alter table public.members drop constraint if exists country_shape;
alter table public.members add  constraint country_shape  check (country is null or country ~ '^[A-Z]{2}$');
alter table public.members drop constraint if exists country_source_kind;
alter table public.members add  constraint country_source_kind check (country_source is null or country_source in ('signup', 'admin', 'chosen'));

-- Region of the UK a member chose at sign-up (optional; see region.sql).
alter table public.members add column if not exists region text;
alter table public.members drop constraint if exists region_shape;
alter table public.members add  constraint region_shape check (region is null or region in ('NE','NW','YH','EM','WM','EE','LON','SE','SW','SCT','WLS','NIR'));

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

alter table public.campaigns enable row level security;
alter table public.members   enable row level security;
revoke all on table public.campaigns from anon, authenticated, public;
revoke all on table public.members   from anon, authenticated, public;

-- ── Invite links ───────────────────────────────────────────────────────────────────
-- Each new member gets a random invite code, made in their browser (e.g. "k3j9x2ab").
-- Their share links carry it (?r=k3j9x2ab), and a friend who joins from that link is
-- recorded as invited by it. invite_count(code) tells the code's owner how many.
--
-- Why invite_joins exists: counting new member rows would leak who is already a member
-- (sign up someone's email with your own code; if your count doesn't move, they were
-- already on the list). So every join through a code is counted once per email, whether
-- or not that email was already a member, and only a hash of the email is kept.
alter table public.members add column if not exists invite_code text;
alter table public.members add column if not exists invited_by  text;
alter table public.members drop constraint if exists invite_code_shape;
alter table public.members add  constraint invite_code_shape check (invite_code is null or invite_code ~ '^[a-z0-9]{8,16}$');
alter table public.members drop constraint if exists invited_by_shape;
alter table public.members add  constraint invited_by_shape  check (invited_by  is null or invited_by  ~ '^[a-z0-9]{8,16}$');
create unique index if not exists members_invite_code_key on public.members (invite_code) where invite_code is not null;

create table if not exists public.invite_joins (
  code       text not null check (code ~ '^[a-z0-9]{8,16}$'),
  email_hash text not null,
  created_at timestamptz not null default now(),
  primary key (code, email_hash)
);
alter table public.invite_joins enable row level security;
revoke all on table public.invite_joins from anon, authenticated, public;

-- The old four-argument version would sit beside the new one and make calls ambiguous.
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

-- How many people joined through one invite code. The code is the only key: whoever
-- holds the link can see its count, and nothing else.
create or replace function public.invite_count(p_code text)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::int from public.invite_joins where code = p_code;
$$;
revoke all on function public.invite_count(text) from public;
grant execute on function public.invite_count(text) to anon, authenticated;

-- Remove one campaign membership using the token from its unsubscribe link.
-- NOTE: analytics.sql redefines this function to also count the unsubscribe anonymously.
-- If you re-run this file, run analytics.sql again afterwards.
-- Returns true if a row was deleted.
create or replace function public.leave_campaign(p_token uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare n int;
begin
  delete from public.members where unsubscribe_token = p_token;
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

-- Remove any earlier single-campaign version of join_campaign.
drop function if exists public.join_campaign(text, text, text);

revoke all on function public.leave_campaign(uuid) from public;
grant execute on function public.leave_campaign(uuid) to anon, authenticated;

-- The campaigns. Add a line here (and re-run) when a new site gets a sign-up form.
insert into public.campaigns (slug, name, site) values
  ('end-marginal-pricing', 'End Marginal Pricing', 'endmarginalpricing.org'),
  ('federalise-europe',    'Federalise Europe',    'federalise.eu')
on conflict (slug) do update set name = excluded.name, site = excluded.site;
