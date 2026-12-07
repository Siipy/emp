-- Referral badges and an opt-in "Top inviters" board for Federalise Europe.
--
-- Run once: Dashboard → SQL Editor → New query → paste → Run. Safe to run again.
-- Needs referrals.sql to have been run first (it makes invite_joins and the invite codes).
--
-- What it adds:
--  • A member can choose a display name (any nickname, 2 to 24 characters). Nothing is shown
--    about anyone who hasn't chosen one. Email addresses are never returned.
--  • invite_summary(code)   → { count, name } for the code's owner (the code is the key, as with invite_count)
--  • set_leaderboard_name(code, name) → true if saved; pass null to leave the board
--  • invite_leaderboard(campaign, limit) → the top inviters: name and how many friends joined
--
-- To remove a name you don't like: Table Editor → members → clear the leaderboard_name cell.

alter table public.members add column if not exists leaderboard_name text;
alter table public.members drop constraint if exists leaderboard_name_shape;
alter table public.members add  constraint leaderboard_name_shape check (
  leaderboard_name is null or (
    char_length(leaderboard_name) between 2 and 24
    and leaderboard_name !~ '[<>@/\\:]'
    and leaderboard_name !~* '(https?|www\.|\.com|\.org|\.eu|\.net)'));

create or replace function public.invite_summary(p_code text)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select json_build_object(
    'count', (select count(*)::int from public.invite_joins where code = p_code),
    'name',  (select leaderboard_name from public.members where invite_code = p_code))
  where p_code ~ '^[a-z0-9]{8,16}$' and exists (select 1 from public.members where invite_code = p_code);
$$;
revoke all on function public.invite_summary(text) from public;
grant execute on function public.invite_summary(text) to anon, authenticated;

create or replace function public.set_leaderboard_name(p_code text, p_name text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare n text := nullif(regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'), '');
begin
  if p_code is null or p_code !~ '^[a-z0-9]{8,16}$' then return false; end if;
  begin
    update public.members set leaderboard_name = n where invite_code = p_code;
  exception when check_violation then
    return false;   -- a name that fails the rules above
  end;
  return found;
end;
$$;
revoke all on function public.set_leaderboard_name(text, text) from public;
grant execute on function public.set_leaderboard_name(text, text) to anon, authenticated;

create or replace function public.invite_leaderboard(p_campaign text, p_limit integer default 10)
returns table (name text, joined integer)
language sql
stable
security definer
set search_path = ''
as $$
  select m.leaderboard_name, j.n::int
  from public.members m
  join (select code, count(*) as n from public.invite_joins group by code) j on j.code = m.invite_code
  where m.campaign = p_campaign and m.leaderboard_name is not null
  order by j.n desc, m.leaderboard_name
  limit least(greatest(coalesce(p_limit, 10), 1), 25);
$$;
revoke all on function public.invite_leaderboard(text, integer) from public;
grant execute on function public.invite_leaderboard(text, integer) to anon, authenticated;
