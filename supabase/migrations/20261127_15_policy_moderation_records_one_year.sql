-- Leo's rules section 0.5 (Carita, 27 Nov 2026, 16:34): moderation records
-- (reports, appeals, warnings, restrictions, item notices, activity-log entries
-- about an account) are kept 1 year after the account closes instead of being
-- erased with it after 30 days. Every deleted row is copied into
-- moderation_archive first; the live tables and features are unchanged.
-- Run AFTER 03, 08 and 12 (require_server, default privileges, int_setting).
-- Safe to run more than once; never overwrites a setting Carita changed.
-- Mirrors supabase/schema.sql (the "Moderation records kept 1 year" section).

-- Same default privileges as migrations 03 and 08: new functions are server-only.
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public grant execute on functions to service_role;
alter default privileges for role postgres in schema private revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema private grant execute on functions to service_role;

-- ============================================================================
-- Moderation records kept 1 year after the account closes (Leo's rules section
-- 0.5; Carita's decision of 27 Nov 2026, 16:34).
--  * Reports, appeals, warnings, restrictions, item notices and the activity-log
--    entries about an account (our decisions) used to be deleted with the account
--    30 days after it was closed. Now every deleted row of these tables is first
--    copied, whole, into moderation_archive. The live tables and every feature that
--    reads them stay exactly as before (an erased account's rows still leave the
--    queues), but nothing is lost.
--  * The archive remembers whose account the record is about and is stamped with
--    the day that account closed. purge_closed_moderation_records() deletes rows
--    moderation_record_retention_after_close_days (365; 1095 if the setting is
--    missing; never under 365) after that day. Rows about nobody in particular
--    are deleted the same number of days after they were archived. Records of a
--    member whose account is still open are kept.
--  * Server and Creator only: members never read the archive.
-- ============================================================================
create table if not exists public.moderation_archive (
  id bigint generated always as identity primary key,
  source text not null check (source in ('reports', 'appeals', 'warnings', 'restrictions', 'item_notices', 'activity_log')),
  source_id text not null,
  subject_user_id uuid,
  record jsonb not null,
  archived_at timestamptz not null default now(),
  account_closed_at timestamptz
);
create index if not exists moderation_archive_subject_idx on public.moderation_archive (subject_user_id);
create index if not exists moderation_archive_closed_idx on public.moderation_archive (account_closed_at) where account_closed_at is not null;

insert into public.hub_settings (key, value) values
  ('moderation_record_retention_after_close_days', '365'::jsonb)
on conflict (key) do nothing;

-- The closing day of an account, if it is closed. While the account is being
-- erased its profile is already gone, so the profiles trigger below leaves the day
-- in a transaction-local setting for the rows deleted along with it.
create or replace function private.account_closed_day(p_user uuid)
returns timestamptz
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select case when account_status = 'deleted' then coalesce(account_status_changed_at, now()) end
       from public.profiles where id = p_user),
    nullif(current_setting('aoe.erasing_' || replace(p_user::text, '-', ''), true), '')::timestamptz);
$$;

create or replace function private.note_account_erase()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('aoe.erasing_' || replace(old.id::text, '-', ''),
    (case when old.account_status = 'deleted' and old.account_status_changed_at is not null
          then old.account_status_changed_at else now() end)::text, true);
  return old;
end;
$$;
drop trigger if exists profiles_note_erase on public.profiles;
create trigger profiles_note_erase before delete on public.profiles
  for each row execute function private.note_account_erase();

create or replace function private.archive_moderation_record()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_subject uuid;
  v_id text;
begin
  if tg_table_name = 'reports' then
    v_id := old.id::text;
    v_subject := coalesce(
      case when old.target_type in ('user', 'profile-picture') then old.target_id
           else private.item_author(case old.target_type when 'experience-post' then 'post' else old.target_type end, old.target_id) end,
      old.reported_by);
  elsif tg_table_name = 'appeals' then
    v_id := old.id::text; v_subject := old.user_id;
  elsif tg_table_name = 'warnings' then
    v_id := old.id::text; v_subject := old.user_id;
  elsif tg_table_name = 'restrictions' then
    v_id := old.id::text; v_subject := old.user_id;
  elsif tg_table_name = 'activity_log' then
    v_id := old.id::text; v_subject := old.subject_user_id;
  else -- item_notices
    v_id := old.item_kind || ':' || old.item_id::text;
    v_subject := coalesce(private.item_author(old.item_kind, old.item_id),
                          nullif(current_setting('app.archive_item_author', true), '')::uuid);
  end if;
  insert into public.moderation_archive (source, source_id, subject_user_id, record, account_closed_at)
  values (tg_table_name, v_id, v_subject, to_jsonb(old), private.account_closed_day(v_subject));
  return old;
end;
$$;

drop trigger if exists reports_archive_on_delete on public.reports;
create trigger reports_archive_on_delete after delete on public.reports
  for each row execute function private.archive_moderation_record();
drop trigger if exists appeals_archive_on_delete on public.appeals;
create trigger appeals_archive_on_delete after delete on public.appeals
  for each row execute function private.archive_moderation_record();
drop trigger if exists warnings_archive_on_delete on public.warnings;
create trigger warnings_archive_on_delete after delete on public.warnings
  for each row execute function private.archive_moderation_record();
drop trigger if exists restrictions_archive_on_delete on public.restrictions;
create trigger restrictions_archive_on_delete after delete on public.restrictions
  for each row execute function private.archive_moderation_record();
drop trigger if exists item_notices_archive_on_delete on public.item_notices;
create trigger item_notices_archive_on_delete after delete on public.item_notices
  for each row execute function private.archive_moderation_record();
drop trigger if exists activity_log_archive_on_delete on public.activity_log;
create trigger activity_log_archive_on_delete after delete on public.activity_log
  for each row when (old.subject_user_id is not null) execute function private.archive_moderation_record();

-- A notice on an item that is erased for good is archived with the item's author
-- (before, it stayed behind with nothing pointing to it).
create or replace function private.archive_notices_of_erased_item()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_kind text := case tg_table_name when 'file_posts' then 'file' when 'experience_posts' then 'post' else 'comment' end;
begin
  if exists (select 1 from public.item_notices where item_kind = v_kind and item_id = old.id) then
    perform set_config('app.archive_item_author', old.author_id::text, true);
    delete from public.item_notices where item_kind = v_kind and item_id = old.id;
    perform set_config('app.archive_item_author', '', true);
  end if;
  return old;
end;
$$;
drop trigger if exists file_posts_archive_notices on public.file_posts;
create trigger file_posts_archive_notices after delete on public.file_posts
  for each row execute function private.archive_notices_of_erased_item();
drop trigger if exists experience_posts_archive_notices on public.experience_posts;
create trigger experience_posts_archive_notices after delete on public.experience_posts
  for each row execute function private.archive_notices_of_erased_item();
drop trigger if exists comments_archive_notices on public.comments;
create trigger comments_archive_notices after delete on public.comments
  for each row execute function private.archive_notices_of_erased_item();

-- The archive is append-only: the closing day may be stamped once; rows are deleted
-- only by purge_closed_moderation_records().
create or replace function private.moderation_archive_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('app.moderation_purge_ok', true) = 'on' then return old; end if;
    raise exception 'Archived moderation records are kept for the retention period.' using errcode = '42501';
  end if;
  if old.account_closed_at is null and new.account_closed_at is not null
     and (to_jsonb(new) - 'account_closed_at') = (to_jsonb(old) - 'account_closed_at') then
    return new;
  end if;
  raise exception 'Archived moderation records cannot be changed.' using errcode = '42501';
end;
$$;
drop trigger if exists moderation_archive_guard on public.moderation_archive;
create trigger moderation_archive_guard before update or delete on public.moderation_archive
  for each row execute function private.moderation_archive_guard();

create or replace function private.stamp_moderation_archive_on_account_erase()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.moderation_archive
     set account_closed_at = case when old.account_status = 'deleted' and old.account_status_changed_at is not null
                                  then old.account_status_changed_at else now() end
   where subject_user_id = old.id and account_closed_at is null;
  return old;
end;
$$;
drop trigger if exists profiles_stamp_moderation_archive_on_erase on public.profiles;
create trigger profiles_stamp_moderation_archive_on_erase after delete on public.profiles
  for each row execute function private.stamp_moderation_archive_on_account_erase();

alter table public.moderation_archive enable row level security;
revoke all on public.moderation_archive from public, anon, authenticated, service_role;
grant select on public.moderation_archive to service_role;

-- Creator panel: the archived records about one account (for a complaint, an
-- authority's request or a returning infringer).
create or replace function public.list_moderation_archive(p_user uuid)
returns table (source text, source_id text, record jsonb, archived_at timestamptz, account_closed_at timestamptz)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can see archived moderation records.' using errcode = '42501';
  end if;
  return query select a.source, a.source_id, a.record, a.archived_at, a.account_closed_at
                 from public.moderation_archive a where a.subject_user_id = p_user order by a.archived_at;
end;
$$;

-- Server only (daily, from /api/cron/purge-trash).
create or replace function public.purge_closed_moderation_records()
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_days integer := private.int_setting('moderation_record_retention_after_close_days', 1095, 365, 36500);
  v_cut timestamptz := now() - make_interval(days => v_days);
  v_stamped integer;
  v_purged integer;
begin
  perform private.require_server();
  -- Start the clock for an account removed some other way (defensive).
  update public.moderation_archive a set account_closed_at = now()
   where account_closed_at is null and subject_user_id is not null
     and not exists (select 1 from public.profiles p where p.id = a.subject_user_id);
  get diagnostics v_stamped = row_count;
  perform set_config('app.moderation_purge_ok', 'on', true);
  delete from public.moderation_archive
   where account_closed_at < v_cut or (subject_user_id is null and archived_at < v_cut);
  get diagnostics v_purged = row_count;
  perform set_config('app.moderation_purge_ok', 'off', true);
  return jsonb_build_object('moderation_days', v_days, 'moderation_closed_stamped', v_stamped, 'moderation_purged', v_purged);
end;
$$;

revoke execute on function private.account_closed_day(uuid) from public, anon, authenticated;
revoke execute on function private.note_account_erase() from public, anon, authenticated;
revoke execute on function private.archive_moderation_record() from public, anon, authenticated;
revoke execute on function private.archive_notices_of_erased_item() from public, anon, authenticated;
revoke execute on function private.moderation_archive_guard() from public, anon, authenticated;
revoke execute on function private.stamp_moderation_archive_on_account_erase() from public, anon, authenticated;
revoke execute on function public.purge_closed_moderation_records() from public, anon, authenticated;
revoke execute on function public.list_moderation_archive(uuid) from public, anon;
grant execute on function public.purge_closed_moderation_records() to service_role;
grant execute on function public.list_moderation_archive(uuid) to authenticated, service_role;


-- Checks (expect f, t, 365):
--   select has_table_privilege('authenticated', 'public.moderation_archive', 'select'),
--          has_function_privilege('service_role', 'public.purge_closed_moderation_records()', 'execute'),
--          (select value from public.hub_settings where key = 'moderation_record_retention_after_close_days');
