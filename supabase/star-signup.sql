-- Two-choice sign-up for Federalise Europe: "Add my star" (map only, no emails) and
-- "Add my star and become a member" (map + campaign emails, confirmed by email first).
--
-- Run in Supabase: Dashboard → SQL Editor → New query → paste → Run. Safe to run again.
-- Order: (1) run this file, (2) deploy the admin-email function,
-- then the confirmation email works. Until step 2 a new member's confirmation email
-- is not sent (they can sign up again after 10 minutes and it is re-sent).
-- Run AFTER schema.sql, welcome.sql and analytics.sql (and after country.sql / referrals.sql / region.sql:
-- re-running any of THOSE later puts back an 8-argument join_campaign beside this one; re-run this file after).
-- federalise.eu keeps working before this runs: it detects star_signup_ready() missing and shows its old single form.
--
-- What changes
-- • members.membership: 'star' (on the map, never emailed) or 'member' (emailed). Everyone already on
--   the list is a 'member' and counts as confirmed (grandfathered: they ticked the old consent).
-- • Double opt-in (Federalise Europe members only): a new member is emailed a link; their star counts
--   on the map and they get the welcome email only after clicking it. Switch off with
--   update internal_settings set value = 'off' where key = 'double_opt_in';
-- • Someone already on the map without emails (a star, or a member who unsubscribed) is asked by email first:
--   their record stays exactly as it is until they click the link. The one exception is the "send me emails too"
--   button shown straight after signing up, which adds the emails at once.
-- • Unsubscribing from Federalise Europe (any link: page, one-click header) now STOPS EMAILS and KEEPS THE STAR.
--   Unsubscribing from any other campaign deletes the record.
-- • remove_star(token) deletes a person completely. A star-only person with no token asks for a link
--   by email (request_star_removal) and the link carries the token.
-- • The wording shown to the person and its version are stored in consent_text, as before.

create extension if not exists pg_net with schema extensions;

alter table public.members add column if not exists membership        text not null default 'member';
alter table public.members add column if not exists confirmed_at      timestamptz;
alter table public.members add column if not exists confirm_sent_at   timestamptz;
alter table public.members add column if not exists removal_sent_at   timestamptz;
alter table public.members add column if not exists emails_stopped_at timestamptz;
-- A star who asked for emails and hasn't clicked the link yet: when they asked, and the wording they agreed to.
alter table public.members add column if not exists pending_since        timestamptz;
alter table public.members add column if not exists pending_consent_text text;
alter table public.members drop constraint if exists membership_kind;
alter table public.members add  constraint membership_kind check (membership in ('star', 'member'));

-- Everyone already on a list counts as confirmed. Only runs the first time (when the column was just added).
do $$
begin
  if not exists (select 1 from public.members where confirmed_at is not null) then
    update public.members set confirmed_at = coalesce(consented_at, created_at) where membership = 'member';
  end if;
end $$;

-- A new welcome state: waiting for the person to confirm their email.
alter table public.members drop constraint if exists members_welcome_status_check;
alter table public.members add  constraint members_welcome_status_check
  check (welcome_status in ('pending', 'sending', 'sent', 'failed', 'off', 'skipped', 'awaiting'));

insert into public.internal_settings (key, value) values ('double_opt_in', 'on') on conflict (key) do nothing;

-- Is the new sign-up installed? (The site probes this and falls back to its old form on a 404.)
create or replace function public.star_signup_ready() returns boolean
language sql immutable set search_path = '' as $$ select true $$;
revoke all on function public.star_signup_ready() from public;
grant execute on function public.star_signup_ready() to anon, authenticated;

-- ── Calls the admin-email function with the shared key ───────────────────────────────
create or replace function public.call_admin_email(p_action text, p_member_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_secret text;
begin
  select value into v_secret from public.internal_settings where key = 'welcome_secret';
  perform net.http_post(
    url     := 'https://qcpxvlskszgglzvrxdsz.supabase.co/functions/v1/admin-email',
    body    := jsonb_build_object('action', p_action, 'member_id', p_member_id),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-welcome-key', v_secret),
    timeout_milliseconds := 15000);
end $$;
revoke all on function public.call_admin_email(text, uuid) from public, anon, authenticated;

-- Welcome email for a confirmed member (same behaviour as before).
create or replace function public.send_welcome_now(p_id uuid, p_campaign text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_on boolean;
begin
  select enabled into v_on from public.welcome_emails where campaign = p_campaign;
  if not coalesce(v_on, false) then
    update public.members set welcome_status = 'off' where id = p_id;
    return;
  end if;
  perform public.call_admin_email('welcome', p_id);
exception when others then
  update public.members set welcome_status = 'failed', welcome_error = left('queue: ' || sqlerrm, 500) where id = p_id;
end $$;
revoke all on function public.send_welcome_now(uuid, text) from public, anon, authenticated;

-- Confirmation email: at most one every 10 minutes for a new member. For someone already on the map,
-- join_campaign() below allows one a day.
create or replace function public.send_confirm_now(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.members set confirm_sent_at = now()
   where id = p_id
     and ((membership = 'member' and confirmed_at is null
           and (confirm_sent_at is null or confirm_sent_at < now() - interval '10 minutes'))
       or (membership = 'star' and pending_since is not null));
  if found then perform public.call_admin_email('confirm_email', p_id); end if;
exception when others then null;
end $$;
revoke all on function public.send_confirm_now(uuid) from public, anon, authenticated;

-- The members trigger: stars get no email; unconfirmed members wait; confirmed members get the welcome.
create or replace function public.queue_welcome_email()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.membership = 'star' then
    update public.members set welcome_status = 'off' where id = new.id;
  elsif new.confirmed_at is null then
    update public.members set welcome_status = 'awaiting' where id = new.id;
  else
    perform public.send_welcome_now(new.id, new.campaign);
  end if;
  return null;
exception when others then
  update public.members set welcome_status = 'failed', welcome_error = left('queue: ' || sqlerrm, 500) where id = new.id;
  return null;
end $$;
revoke all on function public.queue_welcome_email() from public, anon, authenticated;

-- ── join_campaign: now with p_membership ─────────────────────────────────────────────
drop function if exists public.join_campaign(text, text, text, text, text, text, text, text);
drop function if exists public.join_campaign(text, text, text, text, text, text, text, text, text);
-- The notice plus the chosen option's wording is stored with every sign-up; allow for long translations.
alter table public.members drop constraint if exists consent_length;
alter table public.members add  constraint consent_length check (char_length(consent_text) <= 1500);
create or replace function public.join_campaign(p_campaign text, p_email text, p_first_name text, p_consent_text text,
                                                p_invite_code text default null, p_invited_by text default null,
                                                p_region text default null, p_country text default null,
                                                p_membership text default 'member')
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  c    text;
  src  text;
  own  text := case when p_invite_code ~ '^[a-z0-9]{8,16}$' then p_invite_code end;
  sent text := own;   -- the code as the page sent it
  by_  text := case when p_invited_by  ~ '^[a-z0-9]{8,16}$' then p_invited_by  end;
  kind text := case when p_membership = 'star' then 'star' else 'member' end;
  doi  boolean := false;
  conf timestamptz;
  v    record;
  em   text := lower(btrim(p_email));
begin
  if p_consent_text is null or btrim(p_consent_text) = '' then raise exception 'consent required'; end if;
  if not exists (select 1 from public.campaigns where slug = p_campaign) then raise exception 'unknown campaign'; end if;
  if own is not null and exists (select 1 from public.members where invite_code = own) then own := null; end if;
  if by_ = own then by_ := null; end if;
  if p_campaign in ('federalise-europe') then
    if p_country is null then
      c := public.request_country(); src := 'signup';
    else
      c := upper(btrim(p_country));
      if c !~ '^[A-Z]{2}$' or c in ('ZZ', 'XX', 'T1') then c := null; end if;
      src := 'chosen';
    end if;
    -- Email confirmation for new members of this campaign (not for stars: they are never emailed).
    doi := kind = 'member' and coalesce((select value from public.internal_settings where key = 'double_opt_in'), 'on') = 'on';
  end if;
  conf := case when kind = 'member' and not doi then now() end;

  insert into public.members (campaign, email, first_name, consent_text, country, country_source, invite_code, invited_by, region, membership, confirmed_at)
  values (p_campaign, em, nullif(btrim(p_first_name), ''), btrim(p_consent_text),
          c, case when c is null then null else src end, own, by_,
          case when p_region in ('NE','NW','YH','EM','WM','EE','LON','SE','SW','SCT','WLS','NIR') then p_region end,
          kind, conf)
  on conflict (campaign, (lower(email))) do nothing;

  if kind = 'member' then
    select id, membership, confirmed_at, emails_stopped_at, invite_code, created_at into v
      from public.members where campaign = p_campaign and lower(email) = em;
    if v.membership = 'star' and p_campaign = 'federalise-europe'
       and (doi or v.emails_stopped_at is not null or v.created_at < now() - interval '1 hour'
            or sent is null or v.invite_code is distinct from sent) then
      -- Already on the map without emails. Nothing changes until they click the link we email them.
      -- The answer to the page is the same as for a new sign-up, so it never shows who is on the list.
      update public.members set pending_since = now(), pending_consent_text = btrim(p_consent_text)
       where id = v.id and (pending_since is null or pending_since < now() - interval '1 day');
      if found then perform public.send_confirm_now(v.id); end if;
    elsif v.membership = 'star' then
      -- "Send me emails too", pressed on the same page straight after signing up (it sends the code that sign-up made).
      update public.members set membership = 'member', consent_text = btrim(p_consent_text), consented_at = now(),
             emails_stopped_at = null, confirmed_at = now(), confirm_sent_at = null,
             pending_since = null, pending_consent_text = null, welcome_status = 'pending'
       where id = v.id;
      perform public.send_welcome_now(v.id, p_campaign);
    elsif doi and v.confirmed_at is null then
      perform public.send_confirm_now(v.id);
    end if;
  end if;

  if by_ is not null then
    insert into public.invite_joins (code, email_hash)
    values (by_, encode(extensions.digest(em || ':' || by_, 'sha256'), 'hex'))
    on conflict do nothing;
  end if;
  return case when doi and kind = 'member' then 'confirm' else 'ok' end;   -- 'confirm': a confirmation email was sent
end;
$$;
revoke all on function public.join_campaign(text, text, text, text, text, text, text, text, text) from public;
grant execute on function public.join_campaign(text, text, text, text, text, text, text, text, text) to anon, authenticated;

-- ── Confirm a membership (the link in the confirmation email) ────────────────────────
create or replace function public.confirm_membership(p_token uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v record;
begin
  select id, campaign, confirmed_at, membership, pending_since, pending_consent_text into v
    from public.members where unsubscribe_token = p_token;
  if not found then return false; end if;
  if v.membership = 'star' then
    -- On the map without emails: only if they asked for emails in the last 30 days.
    if v.pending_since is null or v.pending_since < now() - interval '30 days' then return false; end if;
    update public.members set membership = 'member', consent_text = v.pending_consent_text, consented_at = now(),
           confirmed_at = now(), emails_stopped_at = null, pending_since = null, pending_consent_text = null,
           welcome_status = 'pending'
     where id = v.id;
    perform public.send_welcome_now(v.id, v.campaign);
    return true;
  end if;
  if v.confirmed_at is null then
    update public.members set confirmed_at = now(), welcome_status = 'pending' where id = v.id;
    perform public.send_welcome_now(v.id, v.campaign);
  end if;
  return true;
end $$;
revoke all on function public.confirm_membership(uuid) from public;
grant execute on function public.confirm_membership(uuid) to anon, authenticated;

-- ── Stop emails, keep the star ───────────────────────────────────────────────────────
-- Also used by leave_campaign() for Federalise Europe.
create or replace function public.stop_emails(p_token uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_campaign text; n int;
begin
  update public.members
     set membership = 'star', emails_stopped_at = now(), welcome_status = 'off',
         confirmed_at = coalesce(confirmed_at, now())
   where unsubscribe_token = p_token and membership = 'member'
   returning campaign into v_campaign;
  get diagnostics n = row_count;
  if n > 0 and to_regclass('public.analytics_unsubscribes') is not null then
    insert into public.analytics_unsubscribes (site)
    values (coalesce((select c.site from public.campaigns c where c.slug = v_campaign), v_campaign));
  end if;
  return n > 0 or exists (select 1 from public.members where unsubscribe_token = p_token);
end $$;
revoke all on function public.stop_emails(uuid) from public;
grant execute on function public.stop_emails(uuid) to anon, authenticated;

-- Used by the one-click unsubscribe function and by campaign unsubscribe pages.
-- Federalise Europe: stops the emails and keeps the star, as its pages say.
-- Every other campaign: deletes the record, as their pages and privacy policies promise.
create or replace function public.leave_campaign(p_token uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.members where unsubscribe_token = p_token and campaign = 'federalise-europe') then
    return public.stop_emails(p_token);
  end if;
  return public.remove_star(p_token);
end $$;
revoke all on function public.leave_campaign(uuid) from public;
grant execute on function public.leave_campaign(uuid) to anon, authenticated;

-- ── Remove the star completely ───────────────────────────────────────────────────────
create or replace function public.remove_star(p_token uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_campaign text; n int;
begin
  delete from public.members where unsubscribe_token = p_token returning campaign into v_campaign;
  get diagnostics n = row_count;
  -- Outside Federalise Europe, deleting the record is how people unsubscribe, so count it (never who).
  if n > 0 and v_campaign <> 'federalise-europe' and to_regclass('public.analytics_unsubscribes') is not null then
    insert into public.analytics_unsubscribes (site)
    values (coalesce((select c.site from public.campaigns c where c.slug = v_campaign), v_campaign));
  end if;
  return n > 0;
end $$;
revoke all on function public.remove_star(uuid) from public;
grant execute on function public.remove_star(uuid) to anon, authenticated;

-- A person with no token asks for a removal link by email. Always answers the same, so it never reveals who is signed up.
create or replace function public.request_star_removal(p_campaign text, p_email text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  update public.members set removal_sent_at = now()
   where campaign = p_campaign and lower(email) = lower(btrim(p_email))
     and (removal_sent_at is null or removal_sent_at < now() - interval '10 minutes')
   returning id into v_id;
  if v_id is not null then perform public.call_admin_email('star_removal_email', v_id); end if;
exception when others then null;
end $$;
revoke all on function public.request_star_removal(text, text) from public;
grant execute on function public.request_star_removal(text, text) to anon, authenticated;

-- ── Map and counts: stars + confirmed members (same rounding and hourly delay as before) ──
create or replace function public.campaign_star_map(p_campaign text)
returns table (country text, stars integer)
language sql stable security definer set search_path = '' as $$
  with secret as (
    select coalesce((select m.unsubscribe_token::text from public.members m order by m.created_at, m.id limit 1), '') as s
  ),
  counts as (
    select m.country, count(*)::int as n
    from public.members m
    where m.campaign = p_campaign
      and (m.membership = 'star' or m.confirmed_at is not null)
      and m.created_at < date_trunc('hour', now())
    group by m.country
  )
  select c.country,
         greatest(1, c.n + get_byte(decode(md5(s.s || coalesce(c.country, '??') || to_char(now() at time zone 'UTC', 'YYYY-MM-DD HH24')), 'hex'), 0) % 3 - 1)
  from counts c cross join secret s
  order by 2 desc;
$$;
revoke all on function public.campaign_star_map(text) from public;
grant execute on function public.campaign_star_map(text) to anon, authenticated;

create or replace function public.campaign_star_count(p_campaign text)
returns integer language sql stable security definer set search_path = '' as $$
  select (floor(count(*) / 10.0) * 10)::int from public.members
  where campaign = p_campaign and (membership = 'star' or confirmed_at is not null)
    and created_at < date_trunc('hour', now());
$$;
revoke all on function public.campaign_star_count(text) from public;
grant execute on function public.campaign_star_count(text) to anon, authenticated;

-- ── When a record is deleted, forget the person in the invite counts too ─────────────
-- invite_joins keeps a fingerprint of each invited person's email, so nobody is counted twice. When their record goes
-- (deleted by them, by you or by the tidy-up below), the fingerprint goes with it. The inviter's total stays the same.
create or replace function public.forget_invited() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.invite_joins set email_hash = 'left-' || gen_random_uuid()
   where email_hash = encode(extensions.digest(lower(old.email) || ':' || code, 'sha256'), 'hex')
     and (code = old.invited_by
          or not exists (select 1 from public.members where lower(email) = lower(old.email)));   -- still on another list
  return null;
end $$;
revoke all on function public.forget_invited() from public, anon, authenticated;
drop trigger if exists members_forget_invited on public.members;
create trigger members_forget_invited after delete on public.members
  for each row execute function public.forget_invited();

-- The same for people whose record was deleted before this was added.
update public.invite_joins j set email_hash = 'left-' || gen_random_uuid()
 where j.email_hash not like 'left-%'
   and not exists (select 1 from public.members m
                    where j.email_hash = encode(extensions.digest(lower(m.email) || ':' || j.code, 'sha256'), 'hex'));

-- Unconfirmed sign-ups older than 30 days are deleted (we never had a lawful basis to keep them).
-- Someone who was already on the map before they asked for emails keeps their star: only the request is dropped.
-- Run by hand, or schedule with pg_cron: select public.purge_unconfirmed();
create or replace function public.purge_unconfirmed() returns integer
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  update public.members set pending_since = null, pending_consent_text = null
   where pending_since < now() - interval '30 days';
  -- consented_at is later than created_at only for people who were a star first.
  update public.members set membership = 'star', welcome_status = 'off'
   where campaign = 'federalise-europe' and membership = 'member' and confirmed_at is null
     and consented_at > created_at and consented_at < now() - interval '30 days';
  delete from public.members
   where membership = 'member' and confirmed_at is null and created_at < now() - interval '30 days'
     and not (campaign = 'federalise-europe' and consented_at > created_at);
  get diagnostics n = row_count; return n;
end $$;
revoke all on function public.purge_unconfirmed() from public, anon, authenticated;

select cron.schedule('purge-unconfirmed', '17 3 * * *', $job$ select public.purge_unconfirmed(); $job$);
