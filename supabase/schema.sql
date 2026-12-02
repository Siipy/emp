-- End Marginal Pricing: members table, locked down.
--
-- Run this once in Supabase: Dashboard → SQL Editor → New query → paste → Run.
-- It is safe to run again.
--
-- How it's locked down
-- • Row-level security is on and there are NO policies for the public key,
--   so the website can never read, list, change or delete rows directly.
-- • The website can only call two functions:
--     join_campaign(...)  adds a member (does nothing if the email is already there,
--                         so it never reveals whether someone has signed up)
--     leave_campaign(t)   deletes the member whose secret unsubscribe token is t
-- • You read the list yourself in Dashboard → Table Editor → members
--   (your login bypasses RLS). Never put the secret/service_role key in the site.

create extension if not exists pgcrypto;

create table if not exists public.members (
  id              uuid primary key default gen_random_uuid(),
  email           text not null,
  first_name      text,
  consent_text    text not null,          -- exact wording they agreed to
  consented_at    timestamptz not null default now(),
  source          text not null default 'website',
  unsubscribe_token uuid not null default gen_random_uuid() unique,
  created_at      timestamptz not null default now(),
  constraint email_shape  check (email ~* '^[^\s@]+@[^\s@]+\.[^\s@]+$' and char_length(email) <= 254),
  constraint name_length  check (first_name is null or char_length(first_name) <= 80),
  constraint consent_length check (char_length(consent_text) <= 500)
);

create unique index if not exists members_email_key on public.members (lower(email));

alter table public.members enable row level security;
revoke all on table public.members from anon, authenticated, public;

-- Add a member. Returns nothing either way.
create or replace function public.join_campaign(p_email text, p_first_name text, p_consent_text text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_consent_text is null or btrim(p_consent_text) = '' then
    raise exception 'consent required';
  end if;
  insert into public.members (email, first_name, consent_text)
  values (lower(btrim(p_email)), nullif(btrim(p_first_name), ''), btrim(p_consent_text))
  on conflict ((lower(email))) do nothing;
end;
$$;

-- Remove a member using the token from their unsubscribe link. Returns true if a row was deleted.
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

revoke all on function public.join_campaign(text, text, text) from public;
revoke all on function public.leave_campaign(uuid) from public;
grant execute on function public.join_campaign(text, text, text) to anon, authenticated;
grant execute on function public.leave_campaign(uuid) to anon, authenticated;
