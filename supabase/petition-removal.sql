-- Let a signer of the open letter remove their own signature (federalise.eu/remove-signature.html).
--
-- Run in Supabase: Dashboard → SQL Editor → New query → paste → Run. Safe to run again.
-- Run AFTER petition.sql and star-signup.sql (it uses call_admin_email, and petition_attempts for rate limits).
-- Then redeploy the admin-email function (supabase/functions/admin-email), which sends the email.
-- Running this file changes no existing signature and sends no email.
--
-- How it works (the same pattern as "Take your star down")
--   1. The signer enters the email address they signed with. request_signature_removal() checks, using the
--      one-way fingerprint, whether that address has signed. Only then does it queue ONE email with a
--      single-use link. The page always answers the same, so it never reveals who has signed.
--   2. The address is needed only to send that email. It is held in petition_removals.email, wiped as soon
--      as the email has been sent (or failed), and wiped in any case after 1 day. Only the fingerprint stays.
--   3. The link opens the page, which needs a click (so email scanners that open links delete nothing).
--      remove_petition_signature() then deletes the signature row. The link is valid for 24 hours and works once.
--
-- Signing and joining the email list are separate. Removing a signature does not touch the member list
-- (someone who ticked "email me" stays a member until they unsubscribe or remove their star).

create table if not exists public.petition_removals (
  token       uuid primary key default gen_random_uuid(),   -- the secret in the emailed link
  petition    text not null references public.petitions(slug) on update cascade on delete cascade,
  campaign    text not null,
  email_hash  text not null,
  email       text,                                         -- only until the email is sent; then null
  created_at  timestamptz not null default now(),
  emailed_at  timestamptz
);
create index if not exists petition_removals_hash on public.petition_removals (petition, email_hash, created_at);
alter table public.petition_removals enable row level security;
revoke all on table public.petition_removals from anon, authenticated, public;
grant select, update on table public.petition_removals to service_role;   -- the admin-email function

-- ── Step 1: ask for a removal link ───────────────────────────────────────────────────
create or replace function public.request_signature_removal(p_petition text, p_email text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  pt    public.petitions;
  em    text := lower(btrim(coalesce(p_email, '')));
  salt  text;
  h     text;
  ip    text;
  iph   text;
  n     int;
  t     uuid;
begin
  delete from public.petition_removals where created_at < now() - interval '1 day';   -- also wipes any address left behind
  select * into pt from public.petitions where slug = p_petition;
  if not found then return; end if;
  if char_length(em) > 254 or em !~* '^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$' then return; end if;

  select value into salt from public.internal_settings where key = 'petition_salt';
  begin
    ip := nullif(btrim(coalesce(
            (current_setting('request.headers', true)::json ->> 'cf-connecting-ip'),
            split_part(coalesce(current_setting('request.headers', true)::json ->> 'x-forwarded-for', ''), ',', 1))), '');
  exception when others then
    ip := null;
  end;
  iph := case when ip is null then null else encode(extensions.digest(ip || ':' || salt, 'sha256'), 'hex') end;

  -- same limits as signing: 8 tries per connection per hour, 1,000 across the site
  if iph is not null then
    select count(*) into n from public.petition_attempts where ip_hash = iph and created_at > now() - interval '1 hour';
    if n >= 8 then return; end if;
  end if;
  select count(*) into n from public.petition_attempts where created_at > now() - interval '1 hour';
  if n >= 1000 then return; end if;
  insert into public.petition_attempts (ip_hash) values (iph);

  h := encode(extensions.digest(em || ':' || salt, 'sha256'), 'hex');
  if not exists (select 1 from public.petition_signatures where petition = pt.slug and email_hash = h) then
    return;                                            -- not a signer: send nothing, say nothing
  end if;
  if exists (select 1 from public.petition_removals
              where petition = pt.slug and email_hash = h and created_at > now() - interval '10 minutes') then
    return;                                            -- one email per 10 minutes per address
  end if;

  delete from public.petition_removals where petition = pt.slug and email_hash = h;   -- older links stop working
  insert into public.petition_removals (petition, campaign, email_hash, email)
  values (pt.slug, pt.campaign, h, em) returning token into t;
  perform public.call_admin_email('signature_removal_email', t);   -- the function looks the row up by this id
exception when others then null;   -- always answer the same
end $$;
revoke all on function public.request_signature_removal(text, text) from public;
grant execute on function public.request_signature_removal(text, text) to anon, authenticated;

-- ── Step 2: use the link ─────────────────────────────────────────────────────────────
-- true = the signature was deleted; false = the link is unknown, used, expired, or the signature was already gone.
create or replace function public.remove_petition_signature(p_token uuid)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare r public.petition_removals; n int := 0;
begin
  select * into r from public.petition_removals where token = p_token and created_at > now() - interval '1 day';
  if not found then return false; end if;
  delete from public.petition_signatures where petition = r.petition and email_hash = r.email_hash;
  get diagnostics n = row_count;
  delete from public.petition_removals where email_hash = r.email_hash and petition = r.petition;
  return n > 0;
end $$;
revoke all on function public.remove_petition_signature(uuid) from public;
grant execute on function public.remove_petition_signature(uuid) to anon, authenticated;

-- Is this installed? (lets the page fall back to the email route on a 404)
-- Nothing else to run. To undo: drop both functions and the table petition_removals.
