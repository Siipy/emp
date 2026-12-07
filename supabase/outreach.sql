-- One-to-one outreach emails sent from the admin Inbox ("New email" button).
-- Run once in Supabase → SQL Editor. Safe to run twice.
-- The Edge Function writes here (so a double click can't send twice, and so the daily cap can be counted).
create table if not exists public.outreach_emails (
  id           uuid primary key default gen_random_uuid(),
  client_key   uuid not null unique,
  campaign     text not null,
  from_address text not null,
  to_address   text not null,
  subject      text not null,
  body         text not null,
  status       text not null default 'sending' check (status in ('sending', 'sent', 'failed')),
  error        text,
  sent_by      uuid references auth.users(id) on delete set null,
  created_at   timestamptz not null default now()
);
create index if not exists outreach_emails_created_idx on public.outreach_emails (created_at desc);
alter table public.outreach_emails enable row level security;
revoke all on table public.outreach_emails from anon, authenticated, public;
grant select on table public.outreach_emails to authenticated;
drop policy if exists "admins read outreach" on public.outreach_emails;
create policy "admins read outreach" on public.outreach_emails for select to authenticated using (public.is_admin());
