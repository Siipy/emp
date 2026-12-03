-- Automatic welcome email for new members of every campaign.
--
-- Run AFTER schema.sql and admin.sql: Dashboard → SQL Editor → New query → paste → Run.
-- Safe to run again: it never overwrites welcome text you've edited in the dashboard.
--
-- How it works
-- • When someone joins a campaign, a trigger on public.members asks the admin-email
--   Edge Function to send that one person the campaign's welcome email.
-- • The request is queued by pg_net and only leaves the database if the sign-up was
--   actually saved. Signing up twice with the same email adds no row, so no second welcome.
-- • The function "claims" the member before sending (welcome_status goes from 'pending'
--   to 'sending' in one step) and gives Resend an idempotency key, so one person can
--   never get the welcome twice, even if the request is repeated.
-- • The text lives in public.welcome_emails and is edited in the dashboard's
--   "Welcome email" tab. Turning a campaign's welcome off there stops new sends.
-- • The trigger and the function share a random key stored in public.internal_settings,
--   which only the database and the Edge Functions can read. Nothing to copy by hand.
-- • Members who joined before this was set up are marked 'skipped' and get nothing.

create extension if not exists pg_net with schema extensions;

-- ── Private settings (no access for the public or for logged-in users) ─────────────
create table if not exists public.internal_settings (
  key   text primary key,
  value text not null
);
alter table public.internal_settings enable row level security;
revoke all on table public.internal_settings from anon, authenticated, public;
grant select on table public.internal_settings to service_role;
insert into public.internal_settings (key, value)
values ('welcome_secret', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

-- ── Welcome text, one row per campaign ─────────────────────────────────────────────
create table if not exists public.welcome_emails (
  campaign   text primary key references public.campaigns(slug) on update cascade on delete cascade,
  enabled    boolean not null default true,
  subject    text not null check (char_length(subject) between 1 and 200),
  preheader  text not null default '' check (char_length(preheader) <= 200),
  body       text not null check (char_length(body) between 1 and 20000),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table public.welcome_emails enable row level security;
revoke all on table public.welcome_emails from anon, authenticated, public;
grant select on table public.welcome_emails to authenticated, service_role;
drop policy if exists "admins read welcome" on public.welcome_emails;
create policy "admins read welcome" on public.welcome_emails for select to authenticated using (public.is_admin());
drop policy if exists "admins update welcome" on public.welcome_emails;
create policy "admins update welcome" on public.welcome_emails for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- Record who saved the text and when.
create or replace function public.welcome_emails_stamp()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end;
$$;
drop trigger if exists welcome_emails_stamp on public.welcome_emails;
create trigger welcome_emails_stamp before update on public.welcome_emails
  for each row execute function public.welcome_emails_stamp();
grant update (enabled, subject, preheader, body) on table public.welcome_emails to authenticated;

-- ── Per-member welcome status ──────────────────────────────────────────────────────
do $$
begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'members' and column_name = 'welcome_status') then
    alter table public.members
      add column welcome_status  text check (welcome_status in ('pending', 'sending', 'sent', 'failed', 'off', 'skipped')),
      add column welcomed_at     timestamptz,
      add column welcome_error   text;
    -- Everyone already on a list joined before welcomes existed.
    update public.members set welcome_status = 'skipped';
    alter table public.members alter column welcome_status set default 'pending';
  end if;
end $$;
grant update (welcome_status, welcomed_at, welcome_error) on table public.members to service_role;

-- ── Trigger: queue the welcome when a member is added ──────────────────────────────
create or replace function public.queue_welcome_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_secret text;
  v_on     boolean;
begin
  select enabled into v_on from public.welcome_emails where campaign = new.campaign;
  if not coalesce(v_on, false) then
    update public.members set welcome_status = 'off' where id = new.id;
    return null;
  end if;
  select value into v_secret from public.internal_settings where key = 'welcome_secret';
  perform net.http_post(
    url     := 'https://qcpxvlskszgglzvrxdsz.supabase.co/functions/v1/admin-email',
    body    := jsonb_build_object('action', 'welcome', 'member_id', new.id),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-welcome-key', v_secret),
    timeout_milliseconds := 15000
  );
  return null;
exception when others then
  -- Never let an email problem stop someone joining.
  update public.members set welcome_status = 'failed', welcome_error = left('queue: ' || sqlerrm, 500) where id = new.id;
  return null;
end;
$$;
revoke all on function public.queue_welcome_email() from public, anon, authenticated;

drop trigger if exists members_send_welcome on public.members;
create trigger members_send_welcome
  after insert on public.members
  for each row execute function public.queue_welcome_email();

-- ── Starting text (only added if the campaign has none yet; edit it in the dashboard) ──
insert into public.welcome_emails (campaign, subject, preheader, body) values
('end-marginal-pricing',
 'Welcome to End Marginal Pricing',
 'You''re in. Here''s what we''re fighting for, and a two-minute first step.',
$body$# You're in, {{first_name|friend}}.

Thanks for joining End Marginal Pricing. You're now one of the people pushing to cut the link between gas and the price of clean power.

Here's the problem in one line: Britain's electricity price is set by the last power station switched on, and that's usually gas. So you pay gas prices even for power made by the wind and the sun.

**The fix already exists.** Put clean power on fixed-price contracts, so it's sold at what it costs to make, not at whatever gas costs that day.

## Your first step: write to your MP

It takes two minutes. Enter your postcode and we'll give you a letter you can edit and send.

[button: Write to my MP](https://endmarginalpricing.org/#act)

We'll only email when it matters: new evidence, votes to watch, and when to turn up the pressure. Got a question or an idea? Just reply to this email.$body$),
('federalise-europe',
 'Your star is up',
 'Welcome to Federalise Europe. Here''s what we''re asking for, and one thing you can do today.',
$body$# Welcome, {{first_name|friend}}. Your star is up.

Thank you for joining Federalise Europe. Twelve stars was never a headcount. It's a promise of completeness, and you've just put your name to keeping it.

Here's what we're working for:

- **End the national veto**, so no single capital can block the other twenty-six.
- **A European government you can elect**, and remove.
- **Put Parliament in charge**, with the full power to write and propose Europe's laws.

The idea is eighty-five years old. The institutions exist. What's missing is the public demanding it, out loud. That starts with you.

## One thing you can do today

A sky fills one star at a time. Ask one person to add theirs.

[button: Share the campaign](https://federalise.eu/#join)

We'll write when there's something worth your time. Reply any time: a real person reads every message.$body$)
on conflict (campaign) do nothing;
