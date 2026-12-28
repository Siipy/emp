-- Make unsubscribing delete the person's record again, for every campaign except Federalise Europe.
--
-- star-signup.sql changed leave_campaign() for all campaigns so that it stops the emails but keeps
-- the record. That is right for Federalise Europe, where people keep their star. End Marginal Pricing
-- and Build More Reactors promise that unsubscribing deletes the record.
--
-- Run in Supabase: Dashboard → SQL Editor → New query → paste → Run. Safe to run again.
-- Run AFTER star-signup.sql, which now contains the same two functions.
-- Running this file deletes nobody. Step 2 at the bottom is separate and switched off.

-- ── Step 1: the functions ────────────────────────────────────────────────────────────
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

-- ── Step 2: people who already unsubscribed (optional, cannot be undone) ─────────────
-- Anyone who unsubscribed while the old version was running was told their details were deleted,
-- but the record is still there. This shows how many, by campaign. It changes nothing:
select campaign, count(*) as unsubscribed_but_kept
  from public.members
 where campaign <> 'federalise-europe' and membership = 'star' and emails_stopped_at is not null
 group by campaign;

-- To delete them, as they were promised, run this line on its own without the dashes:
-- delete from public.members where campaign <> 'federalise-europe' and membership = 'star' and emails_stopped_at is not null;
