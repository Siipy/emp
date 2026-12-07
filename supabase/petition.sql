-- Petition / open letter with a live signature counter (federalise.eu/petition/).
--
-- Run once: Dashboard → SQL Editor → New query → paste → Run. Safe to run again (it never resets signatures).
-- Run AFTER schema.sql and admin.sql. For the optional "keep me updated" tick-box to add people to the member
-- list (and send the welcome email), run it after welcome.sql too; without it, signing still works.
--
-- What it keeps, and why (the privacy policy on the site says the same)
-- • An email address is needed once, to stop the same person signing twice. It is NOT stored here: only a
--   one-way fingerprint (SHA-256 of the lower-cased address plus a secret salt kept in internal_settings).
--   The address itself is saved only if the signer ticks the separate box to hear from the campaign, and then
--   it goes into the normal member list through join_campaign(), with the exact consent wording, like the star sign-up.
-- • A name (first name or initials) and a country, both optional. They are shown publicly ONLY if the signer
--   ticked "show my name" / "show my country".
-- • A fingerprint of the visitor's connection (SHA-256 with a salt, never the IP) in petition_attempts for 2 days, for rate limiting.
--
-- Protection: a hidden "honeypot" field, one signature per email, 8 tries per connection per hour, and 1,000 tries
-- per hour across the whole site. Signing twice with the same email quietly does nothing and looks the same to the
-- visitor, so the form never reveals who has signed.
--
-- Everything is reached through functions; the public key can't read or change the tables.
--   sign_petition(...)        adds a signature (and, if ticked, a member)
--   petition_status(slug)     { count, goal, enabled }   the live counter
--   petition_recent(slug,n)   latest signers who opted in to being shown
--   petition_countries(slug)  signatures per country (countries with at least 3 only)
--
-- Day-to-day (SQL Editor; replace the values):
--   change the goal on the progress bar:   update public.petitions set goal = 5000 where slug = 'federal-europe';
--   close the petition:                    update public.petitions set enabled = false where slug = 'federal-europe';
--   hide a name that shouldn't be shown:   update public.petition_signatures set hidden = true where id = '<id from Table Editor>';
--   blur the counter (round down to 10):   update public.petitions set count_step = 10 where slug = 'federal-europe';
--   remove someone who asks:               select public.petition_forget('federal-europe', 'them@example.com');

create extension if not exists pgcrypto;

-- ── Private settings (same table welcome.sql uses; no access for the public) ───────
create table if not exists public.internal_settings (
  key   text primary key,
  value text not null
);
alter table public.internal_settings enable row level security;
revoke all on table public.internal_settings from anon, authenticated, public;
grant select on table public.internal_settings to service_role;
insert into public.internal_settings (key, value)
values ('petition_salt', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

-- ── The petition itself ────────────────────────────────────────────────────────────
create table if not exists public.petitions (
  slug        text primary key check (slug ~ '^[a-z0-9-]{2,60}$'),
  campaign    text not null references public.campaigns(slug) on update cascade,
  title       text not null,
  enabled     boolean not null default true,
  goal        integer not null default 1000 check (goal > 0),
  count_step  integer not null default 1 check (count_step >= 1),   -- the public count is rounded down to a multiple of this
  created_at  timestamptz not null default now()
);
alter table public.petitions enable row level security;
revoke all on table public.petitions from anon, authenticated, public;

insert into public.petitions (slug, campaign, title, goal)
values ('federal-europe', 'federalise-europe', 'An open letter for a federal Europe', 1000)
on conflict (slug) do nothing;

-- ── Signatures ─────────────────────────────────────────────────────────────────────
create table if not exists public.petition_signatures (
  id            uuid primary key default gen_random_uuid(),
  petition      text not null references public.petitions(slug) on update cascade on delete cascade,
  email_hash    text not null,
  display_name  text,                          -- only filled when the signer chose to show their name
  show_name     boolean not null default false,
  country       text,
  show_country  boolean not null default false,
  joined_list   boolean not null default false, -- ticked the box to hear from the campaign
  statement     text not null,                 -- exact words they signed
  hidden        boolean not null default false, -- admin switch: keep counting, stop showing
  created_at    timestamptz not null default now(),
  constraint ps_name_len   check (display_name is null or char_length(display_name) between 1 and 40),
  constraint ps_country    check (country is null or country ~ '^[A-Z]{2}$'),
  constraint ps_statement  check (char_length(statement) between 1 and 2000),
  constraint ps_name_shown check (show_name or display_name is null)
);
create unique index if not exists petition_signatures_email_key on public.petition_signatures (petition, email_hash);
create index if not exists petition_signatures_recent on public.petition_signatures (petition, created_at desc);

alter table public.petition_signatures enable row level security;
revoke all on table public.petition_signatures from anon, authenticated, public;
grant select on table public.petition_signatures to authenticated;
drop policy if exists "admins read petition signatures" on public.petition_signatures;
create policy "admins read petition signatures" on public.petition_signatures for select to authenticated using (public.is_admin());

-- ── Rate-limit book-keeping ────────────────────────────────────────────────────────
create table if not exists public.petition_attempts (
  ip_hash    text,
  created_at timestamptz not null default now()
);
create index if not exists petition_attempts_ip   on public.petition_attempts (ip_hash, created_at);
create index if not exists petition_attempts_time on public.petition_attempts (created_at);
alter table public.petition_attempts enable row level security;
revoke all on table public.petition_attempts from anon, authenticated, public;

-- ── Adding a signature ─────────────────────────────────────────────────────────────
drop function if exists public.sign_petition(text, text, boolean, text, text, boolean, text, boolean, text, text, text, text);
create or replace function public.sign_petition(
  p_petition      text,
  p_name          text,
  p_show_name     boolean,
  p_email         text,
  p_country       text,
  p_show_country  boolean,
  p_statement     text,
  p_join          boolean,
  p_consent_text  text,
  p_invite_code   text default null,
  p_invited_by    text default null,
  p_hp            text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  pt     public.petitions;
  email  text := lower(btrim(coalesce(p_email, '')));
  nm     text := nullif(btrim(coalesce(p_name, '')), '');
  cc     text := case when p_country ~ '^[A-Z]{2}$' then p_country end;
  salt   text;
  ip     text;
  iph    text;
  n      int;
  isnew  boolean;
  joined boolean := false;
begin
  if nullif(btrim(coalesce(p_hp, '')), '') is not null then
    return jsonb_build_object('ok', true);          -- bots fill the hidden field: pretend it worked
  end if;

  select * into pt from public.petitions where slug = p_petition;
  if not found or not pt.enabled then
    return jsonb_build_object('ok', false, 'code', 'closed');
  end if;

  if char_length(email) > 254 or email !~* '^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$' then
    return jsonb_build_object('ok', false, 'code', 'bad-email');
  end if;
  -- names are shown to the public: letters, spaces, dots, hyphens and apostrophes only, no links or numbers
  if nm is not null and (char_length(nm) > 40 or nm ~ '[0-9<>@/\\:;_=+*#&%$!?|{}()~^"`\[\]]' or nm ~* '(https?|www\.)') then
    return jsonb_build_object('ok', false, 'code', 'bad-name');
  end if;
  if p_statement is null or btrim(p_statement) = '' or char_length(p_statement) > 2000 then
    return jsonb_build_object('ok', false, 'code', 'closed');
  end if;
  if coalesce(p_join, false) and (p_consent_text is null or btrim(p_consent_text) = '' or char_length(p_consent_text) > 500) then
    return jsonb_build_object('ok', false, 'code', 'consent');
  end if;

  -- rate limits
  select value into salt from public.internal_settings where key = 'petition_salt';
  begin
    ip := nullif(btrim(coalesce(
            (current_setting('request.headers', true)::json ->> 'cf-connecting-ip'),
            split_part(coalesce(current_setting('request.headers', true)::json ->> 'x-forwarded-for', ''), ',', 1))), '');
  exception when others then
    ip := null;
  end;
  iph := case when ip is null then null else encode(extensions.digest(ip || ':' || salt, 'sha256'), 'hex') end;

  delete from public.petition_attempts where created_at < now() - interval '2 days';
  if iph is not null then
    select count(*) into n from public.petition_attempts where ip_hash = iph and created_at > now() - interval '1 hour';
    if n >= 8 then return jsonb_build_object('ok', false, 'code', 'rate'); end if;
  end if;
  select count(*) into n from public.petition_attempts where created_at > now() - interval '1 hour';
  if n >= 1000 then return jsonb_build_object('ok', false, 'code', 'rate'); end if;
  insert into public.petition_attempts (ip_hash) values (iph);

  -- the signature; a second one from the same email does nothing and looks identical
  insert into public.petition_signatures (petition, email_hash, display_name, show_name, country, show_country, joined_list, statement)
  values (pt.slug,
          encode(extensions.digest(email || ':' || salt, 'sha256'), 'hex'),
          case when coalesce(p_show_name, false) then nm end,
          coalesce(p_show_name, false) and nm is not null,
          cc,
          coalesce(p_show_country, false) and cc is not null,
          false,
          btrim(p_statement))
  on conflict (petition, email_hash) do nothing;
  get diagnostics n = row_count;
  isnew := n > 0;

  -- "keep me updated": the normal member sign-up, with its own consent wording
  if coalesce(p_join, false) then
    perform public.join_campaign(
      p_campaign     := pt.campaign,
      p_email        := email,
      p_first_name   := nm,
      p_consent_text := btrim(p_consent_text),
      p_invite_code  := p_invite_code,
      p_invited_by   := p_invited_by);
    joined := true;
    if isnew then
      update public.petition_signatures set joined_list = true
      where petition = pt.slug and email_hash = encode(extensions.digest(email || ':' || salt, 'sha256'), 'hex');
    end if;
  end if;

  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.sign_petition(text, text, boolean, text, text, boolean, text, boolean, text, text, text, text) from public;
grant execute on function public.sign_petition(text, text, boolean, text, text, boolean, text, boolean, text, text, text, text) to anon, authenticated;

-- ── The live counter ───────────────────────────────────────────────────────────────
-- Counts signatures older than one minute, rounded down to the petition's count_step (1 = exact).
-- The one-minute wait and the step exist because an exact, instant number would let someone test whether a
-- particular email has signed (submit it, watch whether the number moves). If you ever want that to be harder,
-- raise count_step (see the top of this file).
create or replace function public.petition_status(p_petition text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'count',   (floor(coalesce(c.n, 0) / p.count_step::numeric) * p.count_step)::int,
    'goal',    p.goal,
    'enabled', p.enabled)
  from public.petitions p
  left join lateral (
    select count(*) as n from public.petition_signatures s
    where s.petition = p.slug and s.created_at < date_trunc('minute', now())
  ) c on true
  where p.slug = p_petition;
$$;
revoke all on function public.petition_status(text) from public;
grant execute on function public.petition_status(text) to anon, authenticated;

-- ── Latest signers who chose to be shown ───────────────────────────────────────────
-- Only the name and country they agreed to show, and only after 2 minutes. Never email, never exact time.
create or replace function public.petition_recent(p_petition text, p_limit integer default 8)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(x.r order by x.t desc), '[]'::jsonb)
  from (
    select jsonb_build_object(
             'name',    s.display_name,
             'country', case when s.show_country then s.country end,
             'ago',     greatest(0, extract(epoch from now() - s.created_at)::int)) as r,
           s.created_at as t
    from public.petition_signatures s
    where s.petition = p_petition and not s.hidden
      and (s.show_name or s.show_country)
      and s.created_at < now() - interval '2 minutes'
    order by s.created_at desc
    limit least(greatest(coalesce(p_limit, 8), 1), 20)
  ) x;
$$;
revoke all on function public.petition_recent(text, integer) from public;
grant execute on function public.petition_recent(text, integer) to anon, authenticated;

-- ── Signatures per country (only countries with 3 or more, so nobody stands out) ───
create or replace function public.petition_countries(p_petition text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('country', country, 'n', n) order by n desc, country), '[]'::jsonb)
  from (
    select country, count(*)::int as n
    from public.petition_signatures
    where petition = p_petition and country is not null and created_at < date_trunc('minute', now())
    group by country
    having count(*) >= 3
  ) t;
$$;
revoke all on function public.petition_countries(text) from public;
grant execute on function public.petition_countries(text) to anon, authenticated;

-- ── Removing someone who asks (run it yourself in the SQL Editor; the website can't) ─
create or replace function public.petition_forget(p_petition text, p_email text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare n int; salt text;
begin
  select value into salt from public.internal_settings where key = 'petition_salt';
  delete from public.petition_signatures
  where petition = p_petition
    and email_hash = encode(extensions.digest(lower(btrim(p_email)) || ':' || salt, 'sha256'), 'hex');
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function public.petition_forget(text, text) from public, anon, authenticated;
