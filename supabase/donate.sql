-- Donate page: email the bank details instead of showing them (federalise.eu/donate/).
--
-- Run once in Supabase: Dashboard → SQL Editor → New query → paste → Run. Safe to re-run
-- (re-running does NOT overwrite bank details you have already saved).
--
-- The bank details live only in donate_settings. The public key cannot read it; only the
-- donate-details edge function (which uses the secret key) can.
--
-- donate_requests keeps NO email addresses and NO IP addresses, only one-way fingerprints
-- (SHA-256), just enough to stop one person or one address from spamming the form. Rows
-- older than 30 days are deleted automatically by the function.

create table if not exists public.donate_settings (
  id          int primary key default 1 check (id = 1),     -- one row only
  enabled     boolean not null default false,               -- switch the whole thing on/off
  daily_cap   int not null default 30 check (daily_cap between 1 and 100),  -- emails per rolling 24h
  holder_name text not null default '',
  iban        text not null default '',
  bic         text not null default '',
  bank_name   text not null default '',
  note        text not null default ''                      -- extra line shown under the details
);
insert into public.donate_settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.donate_requests (
  id          bigint generated always as identity primary key,
  email_hash  text not null,
  ip_hash     text not null,
  status      text not null default 'sending' check (status in ('sending', 'sent', 'failed')),
  error       text,
  created_at  timestamptz not null default now()
);
create index if not exists donate_requests_created_idx on public.donate_requests (created_at desc);
create index if not exists donate_requests_email_idx on public.donate_requests (email_hash, created_at desc);
create index if not exists donate_requests_ip_idx on public.donate_requests (ip_hash, created_at desc);

alter table public.donate_settings enable row level security;
alter table public.donate_requests enable row level security;
revoke all on table public.donate_settings from anon, authenticated, public;
revoke all on table public.donate_requests from anon, authenticated, public;

-- UK option (GBP, Faster Payments). Optional: leave empty and the email shows the IBAN only.
alter table public.donate_settings add column if not exists sort_code      text not null default '';
alter table public.donate_settings add column if not exists account_number text not null default '';
alter table public.donate_settings add column if not exists uk_bank_name   text not null default '';
