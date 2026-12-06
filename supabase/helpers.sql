-- Helpers: people who offer to volunteer for a campaign (the "Join the team" form on federalise.eu/help/).
--
-- Run AFTER schema.sql and admin.sql: Dashboard → SQL Editor → New query → paste → Run.
-- Safe to run again.
--
-- How it's locked down (same pattern as the member list)
-- • Row-level security is on and there are NO policies for the public key, which has no table
--   privileges, so the website can never read, list, change or delete rows directly.
-- • The website can only call join_helper(...), which adds one row (does nothing if that email
--   is already a helper for the campaign, so it never reveals who has signed up).
-- • Admins (public.admins) can read and delete rows, which the admin dashboard's Helpers view uses.

create table if not exists public.helpers (
  id           uuid primary key default gen_random_uuid(),
  campaign     text not null references public.campaigns(slug) on update cascade,
  name         text not null,
  email        text not null,
  country      text,
  skills       text[] not null default '{}',
  message      text,
  consent_text text not null,          -- exact wording they agreed to
  consented_at timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  constraint helper_email_shape    check (email ~* '^[^\s@]+@[^\s@]+\.[^\s@]+$' and char_length(email) <= 254),
  constraint helper_name_length    check (char_length(name) between 1 and 80),
  constraint helper_country_shape  check (country is null or country ~ '^[A-Z]{2}$'),
  constraint helper_skills_known   check (skills <@ array['translating','social','design','outreach','writing','other']),
  constraint helper_message_length check (message is null or char_length(message) <= 1000),
  constraint helper_consent_length check (char_length(consent_text) <= 500)
);
create unique index if not exists helpers_campaign_email_key on public.helpers (campaign, lower(email));

alter table public.helpers enable row level security;
revoke all on table public.helpers from anon, authenticated, public;
grant select, delete on table public.helpers to authenticated;

drop policy if exists "admins read helpers" on public.helpers;
create policy "admins read helpers" on public.helpers for select to authenticated using (public.is_admin());
drop policy if exists "admins delete helpers" on public.helpers;
create policy "admins delete helpers" on public.helpers for delete to authenticated using (public.is_admin());

-- Add a helper. Returns nothing either way.
create or replace function public.join_helper(p_campaign text, p_name text, p_email text, p_country text,
                                              p_skills text[], p_message text, p_consent_text text)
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
  insert into public.helpers (campaign, name, email, country, skills, message, consent_text)
  values (p_campaign, btrim(p_name), lower(btrim(p_email)),
          case when p_country ~ '^[A-Z]{2}$' then p_country end,
          coalesce(p_skills, '{}'), nullif(btrim(p_message), ''), btrim(p_consent_text))
  on conflict (campaign, (lower(email))) do nothing;
end;
$$;
revoke all on function public.join_helper(text, text, text, text, text[], text, text) from public;
grant execute on function public.join_helper(text, text, text, text, text[], text, text) to anon, authenticated;
