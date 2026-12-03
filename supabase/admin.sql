-- Admin dashboard, email sending and the inbox for privacy@ (and every other address).
--
-- Run AFTER schema.sql: Dashboard → SQL Editor → New query → paste → Run.
-- Safe to run again.
--
-- How it's locked down
-- • Only users listed in public.admins can read member lists, the send log or the inbox.
--   This is enforced by row-level security in the database, not by the web page.
-- • The public (publishable) key still can't read any of it.
-- • Emails are sent only by the Edge Functions in supabase/functions/, which hold the
--   Resend key as a server-side secret and check public.is_admin() before sending.
--
-- Make yourself the admin (once, after creating your login in Authentication → Users):
--   insert into public.admins (user_id) select id from auth.users where email = 'YOUR LOGIN EMAIL'
--   on conflict do nothing;

-- ── Admins ─────────────────────────────────────────────────────────────────────────
create table if not exists public.admins (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.admins enable row level security;
revoke all on table public.admins from anon, authenticated, public;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated;

-- ── Admins can read campaigns and members, and delete a member (erasure requests) ──
grant select on table public.campaigns to authenticated;
grant select, delete on table public.members to authenticated;

drop policy if exists "admins read campaigns" on public.campaigns;
create policy "admins read campaigns" on public.campaigns for select to authenticated using (public.is_admin());
drop policy if exists "admins read members" on public.members;
create policy "admins read members" on public.members for select to authenticated using (public.is_admin());
drop policy if exists "admins delete members" on public.members;
create policy "admins delete members" on public.members for delete to authenticated using (public.is_admin());

-- ── Log of every email the dashboard sends ─────────────────────────────────────────
create table if not exists public.email_sends (
  id          uuid primary key default gen_random_uuid(),
  client_key  uuid unique,                  -- stops a double-click sending twice
  campaign    text not null references public.campaigns(slug) on update cascade,
  kind        text not null check (kind in ('test', 'broadcast')),
  subject     text not null,
  preheader   text,
  body        text not null,                -- what you wrote (markdown-lite)
  recipients  int  not null default 0,
  sent        int  not null default 0,
  failed      int  not null default 0,
  status      text not null default 'sending' check (status in ('sending', 'done', 'failed')),
  error       text,
  created_by  uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  finished_at timestamptz
);
alter table public.email_sends enable row level security;
revoke all on table public.email_sends from anon, authenticated, public;
grant select on table public.email_sends to authenticated;
drop policy if exists "admins read sends" on public.email_sends;
create policy "admins read sends" on public.email_sends for select to authenticated using (public.is_admin());

-- ── Inbox: every email received at either domain (privacy@, hello@, anything@) ─────
-- Written only by the inbound Edge Function. Nothing is ever lost: a row is stored
-- before the acknowledgement and the forward are attempted, and both results are recorded.
create table if not exists public.inbound_emails (
  id              uuid primary key default gen_random_uuid(),
  resend_email_id text unique not null,
  campaign        text references public.campaigns(slug) on update cascade,
  to_address      text not null,
  from_address    text not null,
  from_header     text,
  reply_to        text,
  message_id      text,
  subject         text,
  text_body       text,
  html_body       text,
  attachments     jsonb not null default '[]',
  is_privacy      boolean not null default false,
  status          text not null default 'new' check (status in ('new', 'in_progress', 'done', 'spam')),
  received_at     timestamptz not null default now(),
  due_at          timestamptz,              -- privacy requests: one month to respond
  acknowledged_at timestamptz,
  forwarded_at    timestamptz,
  last_error      text,
  notes           text,
  handled_at      timestamptz
);
create index if not exists inbound_emails_received_idx on public.inbound_emails (received_at desc);
alter table public.inbound_emails enable row level security;
revoke all on table public.inbound_emails from anon, authenticated, public;
grant select on table public.inbound_emails to authenticated;
grant update (status, notes, handled_at) on table public.inbound_emails to authenticated;
drop policy if exists "admins read inbox" on public.inbound_emails;
create policy "admins read inbox" on public.inbound_emails for select to authenticated using (public.is_admin());
drop policy if exists "admins update inbox" on public.inbound_emails;
create policy "admins update inbox" on public.inbound_emails for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- Replies sent from the dashboard (written by the Edge Function).
create table if not exists public.inbound_replies (
  id         uuid primary key default gen_random_uuid(),
  inbound_id uuid not null references public.inbound_emails(id) on delete cascade,
  body       text not null,
  sent_by    uuid references auth.users(id) on delete set null,
  sent_at    timestamptz not null default now()
);
alter table public.inbound_replies enable row level security;
revoke all on table public.inbound_replies from anon, authenticated, public;
grant select on table public.inbound_replies to authenticated;
drop policy if exists "admins read replies" on public.inbound_replies;
create policy "admins read replies" on public.inbound_replies for select to authenticated using (public.is_admin());
