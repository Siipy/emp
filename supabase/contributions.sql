-- Contributions: article drafts and translations sent by volunteer helpers through
-- federalise.eu/contributor/. They go to a REVIEW QUEUE only, never to the live site.
--
-- Run AFTER schema.sql, admin.sql and helpers.sql: Dashboard → SQL Editor → New query → paste → Run.
-- Safe to run again.
--
-- How it's locked down (same pattern as helpers.sql)
-- • Row-level security is on and the public (anon) key has NO table privileges and NO policies.
-- • A contributor signs in with an emailed link (Supabase Auth). Signed in, they are role
--   "authenticated" but still not an admin, so they cannot read or write any table directly either.
-- • Everything a contributor can do goes through the functions below. Each one checks that the
--   signed-in, email-verified address is on the helpers list (public.helpers) for that campaign.
-- • Only admins (public.admins) can read, review (status, notes, feedback) and delete contributions,
--   and add/close tasks. The admin dashboard's Contributions view uses exactly that.
-- • Limits are enforced here as well as on the page: title 150 characters, body 40,000 characters
--   of HTML, at most 5 drafts waiting for review per person and 10 submissions per 24 hours.

-- ── Tasks: open translation jobs and article topics (managed by admins) ──────────────────
create table if not exists public.contribution_tasks (
  id          uuid primary key default gen_random_uuid(),
  campaign    text not null references public.campaigns(slug) on update cascade,
  kind        text not null check (kind in ('translation', 'article')),
  title       text not null check (char_length(title) between 1 and 150),
  brief       text check (brief is null or char_length(brief) <= 2000),
  language    text check (language is null or language ~ '^[a-z]{2,3}$'),   -- target language for translations
  source_url  text check (source_url is null or source_url ~* '^https://'),
  status      text not null default 'open' check (status in ('open', 'closed')),
  created_at  timestamptz not null default now()
);
alter table public.contribution_tasks enable row level security;
revoke all on table public.contribution_tasks from anon, authenticated, public;
grant select, insert, update, delete on table public.contribution_tasks to authenticated;
drop policy if exists "admins manage tasks" on public.contribution_tasks;
create policy "admins manage tasks" on public.contribution_tasks for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- ── Contributions: the review queue ──────────────────────────────────────────────────────
create table if not exists public.contributions (
  id            uuid primary key default gen_random_uuid(),
  campaign      text not null references public.campaigns(slug) on update cascade,
  task_id       uuid references public.contribution_tasks(id) on delete set null,
  helper_id     uuid references public.helpers(id) on delete set null,
  author_name   text not null,
  author_email  text not null,
  kind          text not null check (kind in ('translation', 'article')),
  language      text check (language is null or language ~ '^[a-z]{2,3}$'),
  title         text not null check (char_length(title) between 1 and 150),
  body_html     text not null check (char_length(body_html) between 1 and 40000),
  status        text not null default 'pending'
                check (status in ('pending', 'approved', 'changes_requested', 'rejected')),
  admin_notes   text check (admin_notes is null or char_length(admin_notes) <= 5000),   -- private, never shown to the author
  feedback      text check (feedback is null or char_length(feedback) <= 2000),         -- shown to the author
  consent_text  text not null check (char_length(consent_text) <= 500),
  created_at    timestamptz not null default now(),
  reviewed_at   timestamptz
);
create index if not exists contributions_status_idx on public.contributions (status, created_at desc);
create index if not exists contributions_email_idx on public.contributions (lower(author_email));

alter table public.contributions enable row level security;
revoke all on table public.contributions from anon, authenticated, public;
grant select, delete on table public.contributions to authenticated;
grant update (status, admin_notes, feedback, reviewed_at) on table public.contributions to authenticated;
drop policy if exists "admins read contributions" on public.contributions;
create policy "admins read contributions" on public.contributions for select to authenticated using (public.is_admin());
drop policy if exists "admins review contributions" on public.contributions;
create policy "admins review contributions" on public.contributions for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists "admins delete contributions" on public.contributions;
create policy "admins delete contributions" on public.contributions for delete to authenticated using (public.is_admin());

-- ── Functions the contributor page calls ─────────────────────────────────────────────────
-- The helper row for the signed-in, verified email (null when there isn't one).
create or replace function public.contributor_helper(p_campaign text)
returns public.helpers
language sql
stable
security definer
set search_path = ''
as $$
  select h.* from public.helpers h
  where h.campaign = p_campaign
    and auth.uid() is not null
    and lower(h.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  limit 1;
$$;
revoke all on function public.contributor_helper(text) from public, anon, authenticated;

-- Who am I? Tells the page whether the signed-in email is a helper.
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
  if h.id is null then return json_build_object('helper', false); end if;
  return json_build_object('helper', true, 'name', h.name, 'skills', h.skills);
end;
$$;
revoke all on function public.contributor_me(text) from public, anon;
grant execute on function public.contributor_me(text) to authenticated;

-- Open jobs, for helpers only.
create or replace function public.contributor_tasks(p_campaign text)
returns table (id uuid, kind text, title text, brief text, language text, source_url text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (public.contributor_helper(p_campaign)).id is null then return; end if;
  return query
    select t.id, t.kind, t.title, t.brief, t.language, t.source_url, t.created_at
    from public.contribution_tasks t
    where t.campaign = p_campaign and t.status = 'open'
    order by t.created_at desc
    limit 100;
end;
$$;
revoke all on function public.contributor_tasks(text) from public, anon;
grant execute on function public.contributor_tasks(text) to authenticated;

-- Their own submissions, with status and the feedback written for them (never the private notes).
create or replace function public.my_contributions(p_campaign text)
returns table (id uuid, kind text, title text, status text, feedback text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (public.contributor_helper(p_campaign)).id is null then return; end if;
  return query
    select c.id, c.kind, c.title, c.status, c.feedback, c.created_at
    from public.contributions c
    where c.campaign = p_campaign and lower(c.author_email) = lower(auth.jwt() ->> 'email')
    order by c.created_at desc
    limit 50;
end;
$$;
revoke all on function public.my_contributions(text) from public, anon;
grant execute on function public.my_contributions(text) to authenticated;

-- Send a draft to the review queue. Returns the new id.
create or replace function public.submit_contribution(p_campaign text, p_task uuid, p_kind text, p_language text,
                                                      p_title text, p_body_html text, p_consent_text text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare h public.helpers; new_id uuid; plain text;
begin
  h := public.contributor_helper(p_campaign);
  if h.id is null then raise exception 'not a helper'; end if;
  if p_consent_text is null or btrim(p_consent_text) = '' then raise exception 'consent required'; end if;
  if p_kind not in ('translation', 'article') then raise exception 'bad kind'; end if;
  if p_title is null or char_length(btrim(p_title)) not between 1 and 150 then raise exception 'bad title'; end if;
  if p_body_html is null or char_length(p_body_html) > 40000 then raise exception 'too long'; end if;
  -- Needs real content, not just tags (stripped crudely here; the admin preview sanitises again).
  plain := btrim(regexp_replace(regexp_replace(p_body_html, '<[^>]*>', ' ', 'g'), '\s+', ' ', 'g'));
  if char_length(plain) < 50 then raise exception 'too short'; end if;
  if p_body_html ~* '<\s*(script|iframe|object|embed|style|form)' or p_body_html ~* '\son[a-z]+\s*=' or p_body_html ~* 'javascript:' then
    raise exception 'not allowed';
  end if;
  if (select count(*) from public.contributions
        where lower(author_email) = lower(h.email) and status = 'pending') >= 5 then
    raise exception 'too many waiting';
  end if;
  if (select count(*) from public.contributions
        where lower(author_email) = lower(h.email) and created_at > now() - interval '24 hours') >= 10 then
    raise exception 'too many today';
  end if;
  if p_task is not null and not exists (select 1 from public.contribution_tasks
                                         where id = p_task and campaign = p_campaign and status = 'open') then
    p_task := null;
  end if;
  insert into public.contributions (campaign, task_id, helper_id, author_name, author_email, kind, language,
                                    title, body_html, consent_text)
  values (p_campaign, p_task, h.id, h.name, lower(h.email), p_kind,
          case when p_language ~ '^[a-z]{2,3}$' then p_language end,
          btrim(p_title), p_body_html, btrim(p_consent_text))
  returning id into new_id;
  return new_id;
end;
$$;
revoke all on function public.submit_contribution(text, uuid, text, text, text, text, text) from public, anon;
grant execute on function public.submit_contribution(text, uuid, text, text, text, text, text) to authenticated;

-- ── Example tasks (edit, then run, or add them in the admin's Contributions view) ──────
-- insert into public.contribution_tasks (campaign, kind, title, brief, language) values
--   ('federalise-europe', 'translation', 'Translate the homepage into Spanish', 'Keep the tone short and direct.', 'es'),
--   ('federalise-europe', 'article', 'Why the national veto holds Europe back', 'About 600 words, plain language, one source per claim.', null);
