-- Contributor approval: only helpers you have approved can sign in at federalise.eu/contributor/ and submit.
--
-- Run AFTER helpers.sql and contributions.sql: Dashboard → SQL Editor → New query → paste → Run.
-- Safe to run again.
--
-- What it does
-- • Adds approval columns to public.helpers (approved_at, approved_by, and the state of the
--   approval email: approval_email_status / approval_emailed_at / approval_email_error).
-- • Changes contributor_helper() so every contributor function (jobs, my drafts, submit) only
--   works for APPROVED helpers. Someone who is on the helper list but not approved gets
--   {helper: true, approved: false} from contributor_me() and the page shows "we'll be in touch".
-- • Adds set_helper_approved(), an admin-only function the dashboard uses to approve or revoke.
--   Approving AND emailing is done by the admin-email edge function, which also claims the row
--   so the same person can never be emailed twice by accident.
-- • Approves, without emailing, anyone who has already sent a draft, so nobody who is already
--   contributing is locked out. (Delete that last statement before running if you don't want it.)

alter table public.helpers add column if not exists approved_at           timestamptz;
alter table public.helpers add column if not exists approved_by           uuid;
alter table public.helpers add column if not exists approval_email_status text;   -- null | sending | sent | failed
alter table public.helpers add column if not exists approval_emailed_at   timestamptz;
alter table public.helpers add column if not exists approval_email_error  text;
do $$ begin
  alter table public.helpers add constraint helper_approval_email_status
    check (approval_email_status is null or approval_email_status in ('sending', 'sent', 'failed'));
exception when duplicate_object then null; end $$;

-- Contributor functions now see approved helpers only.
create or replace function public.contributor_helper(p_campaign text)
returns public.helpers
language sql
stable
security definer
set search_path = ''
as $$
  select h.* from public.helpers h
  where h.campaign = p_campaign
    and h.approved_at is not null
    and auth.uid() is not null
    and lower(h.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  limit 1;
$$;
revoke all on function public.contributor_helper(text) from public, anon, authenticated;

-- Who am I? helper:false = not on the list; helper:true, approved:false = waiting for approval.
create or replace function public.contributor_me(p_campaign text)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
declare h public.helpers;
begin
  if auth.uid() is null then return null; end if;
  h := public.contributor_helper(p_campaign);
  if h.id is not null then
    return json_build_object('helper', true, 'approved', true, 'name', h.name, 'skills', h.skills);
  end if;
  if exists (select 1 from public.helpers x
             where x.campaign = p_campaign and lower(x.email) = lower(coalesce(auth.jwt() ->> 'email', ''))) then
    return json_build_object('helper', true, 'approved', false);
  end if;
  return json_build_object('helper', false);
end;
$$;
revoke all on function public.contributor_me(text) from public, anon;
grant execute on function public.contributor_me(text) to authenticated;

-- Admin only: approve or revoke without sending any email.
create or replace function public.set_helper_approved(p_id uuid, p_approved boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  update public.helpers
     set approved_at = case when p_approved then coalesce(approved_at, now()) else null end,
         approved_by = case when p_approved then coalesce(approved_by, auth.uid()) else null end
   where id = p_id;
end;
$$;
revoke all on function public.set_helper_approved(uuid, boolean) from public, anon;
grant execute on function public.set_helper_approved(uuid, boolean) to authenticated;

-- Don't lock out anyone who has already sent a draft (no email is sent for these).
update public.helpers set approved_at = now()
 where approved_at is null and id in (select helper_id from public.contributions where helper_id is not null);
