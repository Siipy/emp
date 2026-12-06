-- Contributor dashboard: saved drafts, a conversation thread on every contribution, "published" status,
-- unread markers, and optional notification emails (with an on/off switch and a daily cap).
--
-- Run AFTER contributions.sql and approval.sql: Dashboard → SQL Editor → New query → paste → Run.
-- Safe to run again.
--
-- What changes
-- • contributions.status gains 'draft' (saved by the helper, not sent) and 'published' (live on the site).
--   Drafts are private to their author: the admin's Contributions view never sees them (row-level security).
-- • contribution_messages: the back-and-forth between a helper and the admin on one contribution.
--   Helpers read and write it only through the functions below (their own contributions only).
--   Admins read it, and add their own replies, directly.
-- • admin_unread / author_unread flags drive the "new" dots on both sides.
-- • contribution_notice_settings (on/off + daily cap) and contribution_emails (a log, no addresses or text)
--   back the optional notification emails sent by the admin-email edge function.
-- • helpers.notify_replies lets each helper switch those emails off.
-- Limits kept: title 150 chars, body 40,000 chars of HTML, 5 waiting for review, 10 sent per 24 hours.
-- New limits: 20 saved drafts, 30 new drafts a day, replies 2,000 chars, 30 replies a day and at most
-- 5 in a row without an answer.

-- ── Columns ──────────────────────────────────────────────────────────────────────────────
do $$
declare c text;
begin
  for c in select conname from pg_constraint
           where conrelid = 'public.contributions'::regclass and contype = 'c'
             and pg_get_constraintdef(oid) ilike '%status%pending%approved%'
  loop execute format('alter table public.contributions drop constraint %I', c); end loop;
end $$;
alter table public.contributions add constraint contributions_status_check
  check (status in ('draft', 'pending', 'changes_requested', 'approved', 'published', 'rejected'));

alter table public.contributions add column if not exists submitted_at      timestamptz;   -- null while it is only a draft
alter table public.contributions add column if not exists updated_at        timestamptz not null default now();   -- last activity
alter table public.contributions add column if not exists status_changed_at timestamptz;
alter table public.contributions add column if not exists published_url     text;
alter table public.contributions add column if not exists published_at      timestamptz;
alter table public.contributions add column if not exists admin_unread      boolean not null default false;
alter table public.contributions add column if not exists author_unread     boolean not null default false;
do $$ begin
  alter table public.contributions add constraint contributions_published_url_check
    check (published_url is null or (published_url ~* '^https://' and char_length(published_url) <= 500));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.contributions add constraint contributions_published_needs_url
    check (status <> 'published' or published_url is not null);
exception when duplicate_object then null; end $$;
update public.contributions set submitted_at = created_at where submitted_at is null and status <> 'draft';

alter table public.helpers add column if not exists notify_replies boolean not null default true;

-- Status changes: stamp the time, tell the author, stamp publication; any content change bumps "last activity".
create or replace function public.contributions_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from old.status then
    new.status_changed_at := now();
    new.updated_at := now();
    if new.status in ('changes_requested', 'approved', 'published', 'rejected') then new.author_unread := true; end if;
    if new.status = 'published' and new.published_at is null then new.published_at := now(); end if;
  elsif new.title is distinct from old.title or new.body_html is distinct from old.body_html
        or new.feedback is distinct from old.feedback then
    new.updated_at := now();
  end if;
  return new;
end;
$$;
drop trigger if exists contributions_before_update on public.contributions;
create trigger contributions_before_update before update on public.contributions
  for each row execute function public.contributions_before_update();

-- ── Admin access: drafts stay private to their author ───────────────────────────────────
drop policy if exists "admins read contributions" on public.contributions;
create policy "admins read contributions" on public.contributions for select to authenticated
  using (public.is_admin() and status <> 'draft');
drop policy if exists "admins review contributions" on public.contributions;
create policy "admins review contributions" on public.contributions for update to authenticated
  using (public.is_admin() and status <> 'draft') with check (public.is_admin() and status <> 'draft');
grant update (status, admin_notes, feedback, reviewed_at, published_url, admin_unread)
  on table public.contributions to authenticated;

-- ── The conversation ─────────────────────────────────────────────────────────────────────
create table if not exists public.contribution_messages (
  id               uuid primary key default gen_random_uuid(),
  contribution_id  uuid not null references public.contributions(id) on delete cascade,
  sender           text not null check (sender in ('author', 'admin')),
  body             text not null check (char_length(btrim(body)) between 1 and 2000),
  created_at       timestamptz not null default now()
);
create index if not exists contribution_messages_idx on public.contribution_messages (contribution_id, created_at);
alter table public.contribution_messages enable row level security;
revoke all on table public.contribution_messages from anon, authenticated, public;
grant select, insert on table public.contribution_messages to authenticated;
drop policy if exists "admins read messages" on public.contribution_messages;
create policy "admins read messages" on public.contribution_messages for select to authenticated using (public.is_admin());
drop policy if exists "admins write messages" on public.contribution_messages;
create policy "admins write messages" on public.contribution_messages for insert to authenticated
  with check (public.is_admin() and sender = 'admin');

create or replace function public.contribution_messages_after_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.contributions
     set admin_unread  = admin_unread  or new.sender = 'author',
         author_unread = author_unread or new.sender = 'admin',
         updated_at    = now()
   where id = new.contribution_id;
  return new;
end;
$$;
revoke all on function public.contribution_messages_after_insert() from public, anon, authenticated;
drop trigger if exists contribution_messages_after_insert on public.contribution_messages;
create trigger contribution_messages_after_insert after insert on public.contribution_messages
  for each row execute function public.contribution_messages_after_insert();

-- ── Notification emails: switch and log (used by the admin-email edge function) ─────────
create table if not exists public.contribution_notice_settings (
  campaign    text primary key references public.campaigns(slug) on update cascade,
  enabled     boolean not null default false,
  daily_cap   integer not null default 20 check (daily_cap between 0 and 100),
  updated_at  timestamptz not null default now()
);
alter table public.contribution_notice_settings enable row level security;
revoke all on table public.contribution_notice_settings from anon, authenticated, public;
grant select, insert, update on table public.contribution_notice_settings to authenticated;
drop policy if exists "admins manage notice settings" on public.contribution_notice_settings;
create policy "admins manage notice settings" on public.contribution_notice_settings for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
insert into public.contribution_notice_settings (campaign) values ('federalise-europe') on conflict do nothing;

-- One row per notification email attempt. No addresses and no message text are stored here.
create table if not exists public.contribution_emails (
  id               uuid primary key default gen_random_uuid(),
  contribution_id  uuid references public.contributions(id) on delete cascade,
  kind             text not null check (kind in ('reply', 'status')),
  status           text not null default 'sending' check (status in ('sending', 'sent', 'failed')),
  error            text,
  created_at       timestamptz not null default now()
);
create index if not exists contribution_emails_idx on public.contribution_emails (created_at desc);
alter table public.contribution_emails enable row level security;
revoke all on table public.contribution_emails from anon, authenticated, public;
grant select on table public.contribution_emails to authenticated;
drop policy if exists "admins read notice log" on public.contribution_emails;
create policy "admins read notice log" on public.contribution_emails for select to authenticated using (public.is_admin());

-- ── Functions the contributor dashboard calls ───────────────────────────────────────────
-- Who am I? (adds the notification preference)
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
    return json_build_object('helper', true, 'approved', true, 'name', h.name, 'skills', h.skills, 'notify', h.notify_replies);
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

-- The list for the dashboard (never the private notes).
drop function if exists public.my_contributions(text);
create function public.my_contributions(p_campaign text)
returns table (id uuid, kind text, language text, title text, status text, feedback text, published_url text,
               created_at timestamptz, submitted_at timestamptz, updated_at timestamptz, status_changed_at timestamptz,
               unread boolean, messages integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (public.contributor_helper(p_campaign)).id is null then return; end if;
  return query
    select c.id, c.kind, c.language, c.title, c.status, c.feedback, c.published_url,
           c.created_at, c.submitted_at, c.updated_at, c.status_changed_at, c.author_unread,
           (select count(*)::integer from public.contribution_messages m where m.contribution_id = c.id)
    from public.contributions c
    where c.campaign = p_campaign and lower(c.author_email) = lower(auth.jwt() ->> 'email')
    order by c.updated_at desc
    limit 200;
end;
$$;
revoke all on function public.my_contributions(text) from public, anon;
grant execute on function public.my_contributions(text) to authenticated;

-- One contribution with its text and conversation. Opening it marks it as read.
create or replace function public.get_my_contribution(p_campaign text, p_id uuid)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare c public.contributions; msgs json;
begin
  if (public.contributor_helper(p_campaign)).id is null then raise exception 'not a helper'; end if;
  select * into c from public.contributions
   where id = p_id and campaign = p_campaign and lower(author_email) = lower(auth.jwt() ->> 'email');
  if c.id is null then raise exception 'not found'; end if;
  if c.author_unread then update public.contributions set author_unread = false where id = c.id; end if;
  select coalesce(json_agg(json_build_object('id', m.id, 'sender', m.sender, 'body', m.body, 'created_at', m.created_at)
                           order by m.created_at), '[]'::json)
    into msgs from public.contribution_messages m where m.contribution_id = c.id;
  return json_build_object(
    'id', c.id, 'kind', c.kind, 'language', c.language, 'title', c.title, 'body_html', c.body_html,
    'status', c.status, 'feedback', c.feedback, 'published_url', c.published_url, 'task_id', c.task_id,
    'created_at', c.created_at, 'submitted_at', c.submitted_at, 'updated_at', c.updated_at,
    'status_changed_at', c.status_changed_at, 'messages', msgs);
end;
$$;
revoke all on function public.get_my_contribution(text, uuid) from public, anon;
grant execute on function public.get_my_contribution(text, uuid) to authenticated;

-- Save a draft, or send it (p_submit) to the review queue. p_id null = a new one.
-- A saved draft, or one where changes were requested, can be edited; anything else is locked.
create or replace function public.save_contribution(p_campaign text, p_id uuid, p_task uuid, p_kind text, p_language text,
                                                    p_title text, p_body_html text, p_consent_text text, p_submit boolean)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare h public.helpers; c public.contributions; plain text; new_id uuid; consent text;
begin
  h := public.contributor_helper(p_campaign);
  if h.id is null then raise exception 'not a helper'; end if;
  p_submit := coalesce(p_submit, false);
  consent := coalesce(btrim(p_consent_text), '');
  if p_kind not in ('translation', 'article') then raise exception 'bad kind'; end if;
  if p_title is null or char_length(btrim(p_title)) not between 1 and 150 then raise exception 'bad title'; end if;
  if p_body_html is null or char_length(p_body_html) < 1 or char_length(p_body_html) > 40000 then raise exception 'too long'; end if;
  if char_length(consent) > 500 then raise exception 'bad consent'; end if;
  if p_body_html ~* '<\s*(script|iframe|object|embed|style|form)' or p_body_html ~* '\son[a-z]+\s*=' or p_body_html ~* 'javascript:' then
    raise exception 'not allowed';
  end if;
  if p_submit then
    if consent = '' then raise exception 'consent required'; end if;
    plain := btrim(regexp_replace(regexp_replace(p_body_html, '<[^>]*>', ' ', 'g'), '\s+', ' ', 'g'));
    if char_length(plain) < 50 then raise exception 'too short'; end if;
  end if;
  if p_task is not null and not exists (select 1 from public.contribution_tasks
                                         where id = p_task and campaign = p_campaign and status = 'open') then
    p_task := null;
  end if;

  if p_id is null then
    if (select count(*) from public.contributions where lower(author_email) = lower(h.email) and status = 'draft') >= 20 then
      raise exception 'too many drafts';
    end if;
    if (select count(*) from public.contributions
          where lower(author_email) = lower(h.email) and created_at > now() - interval '24 hours') >= 30 then
      raise exception 'too many today';
    end if;
    if p_submit then
      if (select count(*) from public.contributions where lower(author_email) = lower(h.email) and status = 'pending') >= 5 then
        raise exception 'too many waiting';
      end if;
      if (select count(*) from public.contributions
            where lower(author_email) = lower(h.email) and submitted_at > now() - interval '24 hours') >= 10 then
        raise exception 'too many today';
      end if;
    end if;
    insert into public.contributions (campaign, task_id, helper_id, author_name, author_email, kind, language,
                                      title, body_html, consent_text, status, submitted_at, admin_unread)
    values (p_campaign, p_task, h.id, h.name, lower(h.email), p_kind,
            case when p_language ~ '^[a-z]{2,3}$' then p_language end,
            btrim(p_title), p_body_html, consent,
            case when p_submit then 'pending' else 'draft' end,
            case when p_submit then now() end, p_submit)
    returning id into new_id;
    return new_id;
  end if;

  select * into c from public.contributions
   where id = p_id and campaign = p_campaign and lower(author_email) = lower(h.email) for update;
  if c.id is null then raise exception 'not found'; end if;
  if c.status not in ('draft', 'changes_requested') then raise exception 'locked'; end if;
  if p_submit and c.status = 'draft' then
    if (select count(*) from public.contributions where lower(author_email) = lower(h.email) and status = 'pending') >= 5 then
      raise exception 'too many waiting';
    end if;
    if (select count(*) from public.contributions
          where lower(author_email) = lower(h.email) and submitted_at > now() - interval '24 hours') >= 10 then
      raise exception 'too many today';
    end if;
  end if;
  update public.contributions set
      title = btrim(p_title), body_html = p_body_html,
      consent_text = case when consent <> '' then consent else consent_text end,
      kind = case when c.status = 'draft' then p_kind else kind end,
      language = case when c.status = 'draft' then (case when p_language ~ '^[a-z]{2,3}$' then p_language end) else language end,
      task_id = case when c.status = 'draft' then coalesce(p_task, task_id) else task_id end,
      status = case when p_submit then 'pending' else status end,
      submitted_at = case when p_submit then coalesce(submitted_at, now()) else submitted_at end,
      reviewed_at = case when p_submit then null else reviewed_at end,
      admin_unread = admin_unread or p_submit,
      updated_at = now()
    where id = c.id;
  return c.id;
end;
$$;
revoke all on function public.save_contribution(text, uuid, uuid, text, text, text, text, text, boolean) from public, anon;
grant execute on function public.save_contribution(text, uuid, uuid, text, text, text, text, text, boolean) to authenticated;

-- The old "send" call still works (sends straight to review).
create or replace function public.submit_contribution(p_campaign text, p_task uuid, p_kind text, p_language text,
                                                      p_title text, p_body_html text, p_consent_text text)
returns uuid
language sql
as $$
  select public.save_contribution(p_campaign, null, p_task, p_kind, p_language, p_title, p_body_html, p_consent_text, true);
$$;
revoke all on function public.submit_contribution(text, uuid, text, text, text, text, text) from public, anon;
grant execute on function public.submit_contribution(text, uuid, text, text, text, text, text) to authenticated;

-- Throw away one of your own saved drafts.
create or replace function public.delete_my_draft(p_campaign text, p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (public.contributor_helper(p_campaign)).id is null then raise exception 'not a helper'; end if;
  delete from public.contributions
   where id = p_id and campaign = p_campaign and status = 'draft' and lower(author_email) = lower(auth.jwt() ->> 'email');
end;
$$;
revoke all on function public.delete_my_draft(text, uuid) from public, anon;
grant execute on function public.delete_my_draft(text, uuid) to authenticated;

-- Write in the conversation on one of your own (sent) contributions.
create or replace function public.contribution_reply(p_campaign text, p_id uuid, p_body text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare h public.helpers; c public.contributions; m public.contribution_messages; since timestamptz;
begin
  h := public.contributor_helper(p_campaign);
  if h.id is null then raise exception 'not a helper'; end if;
  if p_body is null or char_length(btrim(p_body)) not between 1 and 2000 then raise exception 'bad message'; end if;
  select * into c from public.contributions
   where id = p_id and campaign = p_campaign and lower(author_email) = lower(h.email);
  if c.id is null or c.status = 'draft' then raise exception 'not found'; end if;
  if (select count(*) from public.contribution_messages x join public.contributions y on y.id = x.contribution_id
       where x.sender = 'author' and lower(y.author_email) = lower(h.email) and x.created_at > now() - interval '24 hours') >= 30 then
    raise exception 'too many today';
  end if;
  select max(created_at) into since from public.contribution_messages where contribution_id = c.id and sender = 'admin';
  if (select count(*) from public.contribution_messages
       where contribution_id = c.id and sender = 'author' and created_at > coalesce(since, '-infinity')) >= 5 then
    raise exception 'wait for reply';
  end if;
  insert into public.contribution_messages (contribution_id, sender, body) values (c.id, 'author', btrim(p_body))
  returning * into m;
  return json_build_object('id', m.id, 'sender', m.sender, 'body', m.body, 'created_at', m.created_at);
end;
$$;
revoke all on function public.contribution_reply(text, uuid, text) from public, anon;
grant execute on function public.contribution_reply(text, uuid, text) to authenticated;

-- Switch notification emails about your contributions on or off.
create or replace function public.set_my_notifications(p_campaign text, p_on boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare h public.helpers;
begin
  h := public.contributor_helper(p_campaign);
  if h.id is null then raise exception 'not a helper'; end if;
  update public.helpers set notify_replies = coalesce(p_on, true) where id = h.id;
end;
$$;
revoke all on function public.set_my_notifications(text, boolean) from public, anon;
grant execute on function public.set_my_notifications(text, boolean) to authenticated;
