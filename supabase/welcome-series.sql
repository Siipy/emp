-- Follow-up emails after the welcome email (a short "welcome series").
--
-- Run AFTER welcome.sql and referrals.sql:  Dashboard → SQL Editor → New query → paste → Run.
-- Safe to run again: it never overwrites follow-up text you've edited in the dashboard.
--
-- How it works
-- • Two follow-ups per campaign, counted from the day the welcome email went out:
--     step 1, 3 days later:  "invite a friend"  (carries the member's own invite link)
--     step 2, 10 days later: "lend a skill or chip in"
--   The days and the words are editable in the admin's "Follow-ups" tab.
-- • Every 15 minutes the database asks the admin-email function to send whatever is due, a few at a time.
--   So sends are spread out and the daily limits are respected (see the function's header).
-- • Unsubscribing deletes the member, which deletes their queue too. Nobody gets a follow-up after leaving.
-- • To protect the "about one email a fortnight" promise: nothing is sent within 3 days after a newsletter
--   went to that campaign (it waits), a follow-up never goes out within 4 days of the previous one, and a
--   follow-up more than 5 days late is dropped rather than sent out of the blue.
-- • Only people who actually got the welcome email are included. Nobody who joined before is touched.
-- • Each follow-up starts switched OFF for End Marginal Pricing (switch it on in the admin once you've
--   read it) and ON for Federalise Europe.

create extension if not exists pg_net  with schema extensions;
create extension if not exists pg_cron;

-- ── The text of each follow-up ────────────────────────────────────────────────────────
create table if not exists public.series_emails (
  campaign        text not null references public.campaigns(slug) on update cascade on delete cascade,
  step            int  not null check (step between 1 and 5),
  send_after_days int  not null check (send_after_days between 1 and 60),
  enabled         boolean not null default true,
  subject         text not null check (char_length(subject) between 1 and 200),
  preheader       text not null default '' check (char_length(preheader) <= 200),
  body            text not null check (char_length(body) between 1 and 20000),
  updated_at      timestamptz not null default now(),
  updated_by      uuid references auth.users(id) on delete set null,
  primary key (campaign, step)
);
alter table public.series_emails enable row level security;
revoke all on table public.series_emails from anon, authenticated, public;
grant select on table public.series_emails to authenticated, service_role;
grant update (enabled, send_after_days, subject, preheader, body) on table public.series_emails to authenticated;
drop policy if exists "admins read series" on public.series_emails;
create policy "admins read series" on public.series_emails for select to authenticated using (public.is_admin());
drop policy if exists "admins update series" on public.series_emails;
create policy "admins update series" on public.series_emails for update to authenticated using (public.is_admin()) with check (public.is_admin());

create or replace function public.series_emails_stamp()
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
drop trigger if exists series_emails_stamp on public.series_emails;
create trigger series_emails_stamp before update on public.series_emails
  for each row execute function public.series_emails_stamp();

-- ── What has been sent to whom (one row per member per step) ─────────────────────────
create table if not exists public.series_sends (
  member_id  uuid not null references public.members(id) on delete cascade,
  step       int  not null,
  status     text not null default 'sending' check (status in ('sending', 'sent', 'failed')),
  via        text not null check (via in ('resend', 'brevo')),
  attempts   int  not null default 1,
  error      text,
  created_at timestamptz not null default now(),
  sent_at    timestamptz,
  updated_at timestamptz not null default now(),
  primary key (member_id, step)
);
create index if not exists series_sends_sent_at on public.series_sends (sent_at) where status = 'sent';
alter table public.series_sends enable row level security;
revoke all on table public.series_sends from anon, authenticated, public;
grant select on table public.series_sends to authenticated;
grant select, insert, update on table public.series_sends to service_role;
drop policy if exists "admins read series sends" on public.series_sends;
create policy "admins read series sends" on public.series_sends for select to authenticated using (public.is_admin());

-- ── Who is due right now ─────────────────────────────────────────────────────────────
create or replace function public.series_due(p_limit int default 20)
returns table (member_id uuid, step int, attempts int)
language sql
security definer
set search_path = ''
as $$
  select m.id, s.step, coalesce(x.attempts, 0)
  from public.members m
  join public.series_emails s on s.campaign = m.campaign and s.enabled
  left join public.series_sends x on x.member_id = m.id and x.step = s.step
  where m.welcome_status = 'sent'
    and m.welcomed_at is not null
    and m.welcomed_at <= now() - make_interval(days => s.send_after_days)
    and m.welcomed_at >  now() - make_interval(days => s.send_after_days + 5)              -- too late: drop
    and (x.member_id is null or (x.status = 'failed' and x.attempts < 3 and x.updated_at < now() - interval '30 minutes'))
    -- earlier steps first
    and not exists (select 1 from public.series_emails p
                    where p.campaign = s.campaign and p.enabled and p.step < s.step
                      and not exists (select 1 from public.series_sends y where y.member_id = m.id and y.step = p.step))
    -- at least 4 days after this member's previous follow-up
    and not exists (select 1 from public.series_sends z
                    where z.member_id = m.id and z.step <> s.step and z.created_at > now() - interval '4 days')
    -- hold back while a newsletter has just gone out to this campaign
    and not exists (select 1 from public.email_sends e
                    where e.campaign = m.campaign and e.kind = 'broadcast' and e.created_at > now() - interval '3 days')
  order by m.welcomed_at
  limit greatest(1, least(p_limit, 100));
$$;
revoke all on function public.series_due(int) from public, anon, authenticated;
grant execute on function public.series_due(int) to service_role;

-- ── Starting text (only added if missing; edit it in the dashboard afterwards) ─────────
insert into public.series_emails (campaign, step, send_after_days, enabled, subject, preheader, body) values
('federalise-europe', 1, 3, true,
 'Could you add one more star?',
 'One friend, one link. That''s the whole ask.',
$body$# One star is a start, {{first_name|friend}}.

You joined a few days ago. Thank you. Here's the thing about this campaign: it grows one person asking another. No ads, no budget, just people who care telling someone they know.

So here's a small ask. Think of **one person** who'd say yes: a friend, a cousin, a colleague who's always arguing about Europe over lunch. Send them your personal link:

[button: Get my invite link](https://federalise.eu/?mine={{invite_code}}#join)

When someone joins through your link, it's counted for you, and you can see the number on that page any time.

If you'd rather just forward this email, that works too. The link is [your invite link](https://federalise.eu/?r={{invite_code}}).

Reply to this email if you have a question or an idea. A real person reads every one.$body$),
('federalise-europe', 2, 10, true,
 'Got an hour? Or a few euros?',
 'Two ways to help, and neither needs a lot.',
$body$# Two ways to do more, {{first_name|friend}}.

You've been with us ten days now. If you'd like to do more than be on the list, there are two small ways in. Pick whichever fits. Either is fine, and so is neither.

## Lend a skill

We're a small volunteer team. We need people who can translate, write, design, fact-check or just proofread. An hour here and there makes a real difference, and you don't need to be an expert.

[button: Join the team](https://federalise.eu/help/)

## Or chip in

Running the site and the email costs a little every month. If you can spare a few euros, it keeps this going without ads and without anyone's money behind us but yours.

[button: Support running costs](https://federalise.eu/donate/)

That's the last of the welcome emails. After this we'll only write when there's news worth your time. You can leave whenever you like with the link at the bottom.$body$),
('end-marginal-pricing', 1, 3, false,
 'Know someone who pays too much for power?',
 'One friend, one link. That''s the whole ask.',
$body$# Pass it on, {{first_name|friend}}.

Thanks again for joining. The campaign grows one person at a time, and the people most likely to care are the ones already grumbling about their energy bill.

Think of **one person** who would say yes: a friend, a neighbour, a relative. Send them your personal link:

[button: Get my invite link](https://endmarginalpricing.org/?mine={{invite_code}}#join)

Everyone who joins through your link is counted for you, and you can see the total on that page any time.

If you'd rather just forward this email, that works too. The link is [your invite link](https://endmarginalpricing.org/?r={{invite_code}}).

Reply with any question or idea. A real person reads every one.$body$),
('end-marginal-pricing', 2, 10, false,
 'Have you written to your MP yet?',
 'It takes two minutes, and MPs count the letters.',
$body$# One more push, {{first_name|friend}}.

A letter from a constituent carries more weight than a petition signature. It takes about two minutes: enter your postcode and we'll give you a letter you can edit and send.

[button: Write to my MP](https://endmarginalpricing.org/#act)

If you've already written, thank you. The most useful thing after that is asking one other person to do the same.

That's the last of the welcome emails. After this we'll only write when there's something worth your time. You can leave any time with the link at the bottom.$body$)
on conflict (campaign, step) do nothing;

-- ── The 15-minute timer ──────────────────────────────────────────────────────────────
-- Reuses the private key that welcome.sql made, so there's nothing to copy by hand.
select cron.schedule(
  'welcome-series',
  '*/15 * * * *',
  $job$
  select net.http_post(
    url     := 'https://qcpxvlskszgglzvrxdsz.supabase.co/functions/v1/admin-email',
    body    := '{"action":"series_run"}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json',
                 'x-welcome-key', (select value from public.internal_settings where key = 'welcome_secret')),
    timeout_milliseconds := 50000
  );
  $job$
);
