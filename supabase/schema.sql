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

alter table public.campaigns enable row level security;
alter table public.members   enable row level security;
revoke all on table public.campaigns from anon, authenticated, public;
revoke all on table public.members   from anon, authenticated, public;

-- Add a member to one campaign. Returns nothing either way.
create or replace function public.join_campaign(p_campaign text, p_email text, p_first_name text, p_consent_text text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_consent_text is null or btrim(p_consent_text) = '' then
    raise exception 'consent required';
  end if;
  if not exists (select 1 from public.campaigns where slug = p_campaign) then
    raise exception 'unknown campaign';
  end if;
  insert into public.members (campaign, email, first_name, consent_text)
  values (p_campaign, lower(btrim(p_email)), nullif(btrim(p_first_name), ''), btrim(p_consent_text))
  on conflict (campaign, (lower(email))) do nothing;
end;
$$;

-- Remove one campaign membership using the token from its unsubscribe link.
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

revoke all on function public.join_campaign(text, text, text, text) from public;
revoke all on function public.leave_campaign(uuid) from public;
grant execute on function public.join_campaign(text, text, text, text) to anon, authenticated;
grant execute on function public.leave_campaign(uuid) to anon, authenticated;

-- The campaigns. Add a line here (and re-run) when a new site gets a sign-up form.
insert into public.campaigns (slug, name, site) values
  ('end-marginal-pricing', 'End Marginal Pricing', 'endmarginalpricing.org'),
  ('federalise-europe',    'Federalise Europe',    'federalise.eu')
on conflict (slug) do update set name = excluded.name, site = excluded.site;
