-- Policy item 10: erasure tombstones, so deletions can be applied again after a
-- backup is restored (RESTORE.md). Must run AFTER every earlier migration (it adds
-- triggers to tables from 03, 08, 11, 13, 15, 16 and 18).
-- Safe to run more than once. Mirrors supabase/schema.sql ("Erasure tombstones").

alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public grant execute on functions to service_role;
alter default privileges for role postgres in schema private revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema private grant execute on functions to service_role;

-- ============================================================================
-- Erasure tombstones (policy item 10; Privacy 13 and 13.2: "If a backup is
-- restored, deletions must be applied again").
--  * Every erasure writes one tombstone: which table, the row's key (ids only, no
--    personal data) and when. Also written: an account closed by its member or the
--    Creator, an item moved to the trash, and a notice sender's details erased.
--    Re-opening an account or taking an item out of the trash removes its tombstone.
--  * Tombstones are kept erasure_tombstone_retention_days (365, never less: the
--    oldest backup is 1 year old), then the daily job deletes them.
--  * private.reapply_erasures(backup_time, dry_run) applies every tombstone written
--    after the backup again. A PERSON runs it in the SQL editor after a restore (see
--    RESTORE.md). It is not callable through the API and no job ever calls it.
-- ============================================================================
create table if not exists public.erasure_tombstones (
  id bigint generated always as identity primary key,
  action text not null check (action in ('deleted', 'account_closed', 'trashed', 'details_erased')),
  table_name text not null check (table_name ~ '^[a-z_]{1,63}$'),
  row_key jsonb not null,
  row_time timestamptz,
  erased_at timestamptz not null default now(),
  keep_until timestamptz not null
);
create unique index if not exists erasure_tombstones_one on public.erasure_tombstones (action, table_name, row_key);
create index if not exists erasure_tombstones_erased_idx on public.erasure_tombstones (erased_at);
alter table public.erasure_tombstones enable row level security;
revoke all on public.erasure_tombstones from public, anon, authenticated, service_role;

insert into public.hub_settings (key, value) values ('erasure_tombstone_retention_days', '365'::jsonb)
on conflict (key) do nothing;

create or replace function private.tombstones_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' and current_setting('app.tombstone_purge_ok', true) = 'on' then return old; end if;
  if tg_op = 'UPDATE' and current_setting('app.tombstone_write_ok', true) = 'on' then return new; end if;
  raise exception 'Erasure tombstones cannot be changed or deleted by hand.' using errcode = '42501';
end;
$$;
drop trigger if exists erasure_tombstones_guard on public.erasure_tombstones;
create trigger erasure_tombstones_guard before update or delete on public.erasure_tombstones
  for each row execute function private.tombstones_guard();

create or replace function private.write_tombstone(p_action text, p_table text, p_key jsonb, p_time timestamptz)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('app.tombstone_write_ok', 'on', true);
  insert into public.erasure_tombstones (action, table_name, row_key, row_time, keep_until)
  values (p_action, p_table, p_key, p_time,
          now() + make_interval(days => private.int_setting('erasure_tombstone_retention_days', 365, 365, 3650)))
  on conflict (action, table_name, row_key) do update
    set erased_at = now(), keep_until = excluded.keep_until, row_time = excluded.row_time;
  perform set_config('app.tombstone_write_ok', 'off', true);
end;
$$;

create or replace function private.drop_tombstone(p_action text, p_table text, p_key jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('app.tombstone_purge_ok', 'on', true);
  delete from public.erasure_tombstones where action = p_action and table_name = p_table and row_key = p_key;
  perform set_config('app.tombstone_purge_ok', 'off', true);
end;
$$;

-- AFTER DELETE on each erasable table. Arguments: the row's time column ('' for
-- none; used for tables whose ids are numbers, so a reused number is never hit),
-- then the key columns.
create or replace function private.tombstone_on_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row jsonb := to_jsonb(old);
  v_key jsonb := '{}'::jsonb;
  i integer;
begin
  for i in 1 .. tg_nargs - 1 loop
    v_key := v_key || jsonb_build_object(tg_argv[i], v_row -> tg_argv[i]);
  end loop;
  perform private.write_tombstone('deleted', tg_table_name, v_key,
    case when tg_argv[0] <> '' then (v_row ->> tg_argv[0])::timestamptz end);
  return null;
end;
$$;

do $$
declare
  t record;
begin
  for t in select * from (values
    ('profiles', '', 'id'), ('file_posts', '', 'id'), ('experience_posts', '', 'id'), ('comments', '', 'id'),
    ('consent_records', '', 'id'), ('copyright_strikes', '', 'id'), ('account_ban_hashes', '', 'id'),
    ('warnings', '', 'id'), ('restrictions', '', 'id'), ('reports', '', 'id'), ('appeals', '', 'id'),
    ('account_referrals', '', 'id'), ('item_notices', '', 'item_kind,item_id'),
    ('activity_log', 'created_at', 'id'), ('moderation_archive', 'archived_at', 'id'),
    ('counter_notices', '', 'id'), ('copyright_appeals', '', 'id'), ('content_states', '', 'target_type,target_id'),
    ('content_state_events', 'at', 'id'), ('notifier_misuse_records', '', 'id'), ('canadian_notice_records', '', 'id')
  ) as v(tbl, timecol, keycols) loop
    execute format('drop trigger if exists %I on public.%I', t.tbl || '_tombstone', t.tbl);
    execute format('create trigger %I after delete on public.%I for each row execute function private.tombstone_on_delete(%L, %s)',
      t.tbl || '_tombstone', t.tbl, t.timecol,
      (select string_agg(quote_literal(c), ', ') from unnest(string_to_array(t.keycols, ',')) c));
  end loop;
end $$;

-- An account closed (by its member or the Creator) or re-opened.
create or replace function private.tombstone_account_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.account_status = 'deleted' and old.account_status is distinct from 'deleted' then
    perform private.write_tombstone('account_closed', 'profiles', jsonb_build_object('id', new.id), new.account_status_changed_at);
  elsif old.account_status = 'deleted' and new.account_status is distinct from 'deleted' then
    perform private.drop_tombstone('account_closed', 'profiles', jsonb_build_object('id', new.id));
  end if;
  return null;
end;
$$;
drop trigger if exists profiles_tombstone_status on public.profiles;
create trigger profiles_tombstone_status after update of account_status on public.profiles
  for each row execute function private.tombstone_account_status();

-- An item moved to the trash, or taken out of it.
create or replace function private.tombstone_trash()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.deleted_at is not null and old.deleted_at is null then
    perform private.write_tombstone('trashed', tg_table_name, jsonb_build_object('id', new.id), new.deleted_at);
  elsif old.deleted_at is not null and new.deleted_at is null then
    perform private.drop_tombstone('trashed', tg_table_name, jsonb_build_object('id', new.id));
  end if;
  return null;
end;
$$;
drop trigger if exists file_posts_tombstone_trash on public.file_posts;
create trigger file_posts_tombstone_trash after update of deleted_at on public.file_posts
  for each row execute function private.tombstone_trash();
drop trigger if exists experience_posts_tombstone_trash on public.experience_posts;
create trigger experience_posts_tombstone_trash after update of deleted_at on public.experience_posts
  for each row execute function private.tombstone_trash();
drop trigger if exists comments_tombstone_trash on public.comments;
create trigger comments_tombstone_trash after update of deleted_at on public.comments
  for each row execute function private.tombstone_trash();

-- A notice sender's details erased (policy item 4).
create or replace function private.tombstone_sender_details()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.sender_details_erased_at is not null and old.sender_details_erased_at is null then
    perform private.write_tombstone('details_erased', 'takedown_notices', jsonb_build_object('id', new.id), new.sender_details_erased_at);
  end if;
  return null;
end;
$$;
drop trigger if exists takedown_notices_tombstone_details on public.takedown_notices;
create trigger takedown_notices_tombstone_details after update of sender_details_erased_at on public.takedown_notices
  for each row execute function private.tombstone_sender_details();

-- Server only (daily job): tombstones older than the oldest backup go.
create or replace function public.purge_erasure_tombstones()
returns integer
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_n integer;
begin
  perform private.require_server();
  perform set_config('app.tombstone_purge_ok', 'on', true);
  delete from public.erasure_tombstones where keep_until < now();
  get diagnostics v_n = row_count;
  perform set_config('app.tombstone_purge_ok', 'off', true);
  return v_n;
end;
$$;

-- MANUAL, after a restore only (RESTORE.md). Saves the tombstones written after the
-- backup BEFORE the restore (it would overwrite them), as JSON to keep aside:
create or replace function private.export_erasure_tombstones(p_backup_taken_at timestamptz)
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('action', action, 'table_name', table_name, 'row_key', row_key,
           'row_time', row_time, 'erased_at', erased_at, 'keep_until', keep_until) order by id), '[]'::jsonb)
    from public.erasure_tombstones where erased_at >= p_backup_taken_at;
$$;

-- ...and puts them back into the restored database.
create or replace function private.import_erasure_tombstones(p_rows jsonb)
returns integer
language plpgsql
set search_path = public
as $$
declare
  v_n integer;
begin
  perform set_config('app.tombstone_write_ok', 'on', true);
  insert into public.erasure_tombstones (action, table_name, row_key, row_time, erased_at, keep_until)
  select r ->> 'action', r ->> 'table_name', r -> 'row_key', (r ->> 'row_time')::timestamptz,
         (r ->> 'erased_at')::timestamptz, (r ->> 'keep_until')::timestamptz
    from jsonb_array_elements(p_rows) r
  on conflict (action, table_name, row_key) do nothing;
  get diagnostics v_n = row_count;
  perform set_config('app.tombstone_write_ok', 'off', true);
  return v_n;
end;
$$;

-- Applies again, oldest first, every tombstone written at or after the backup time.
-- p_dry_run (default true) only counts what it would change.
create or replace function private.reapply_erasures(p_backup_taken_at timestamptz, p_dry_run boolean default true)
returns table (action text, table_name text, tombstones integer, rows_changed integer)
language plpgsql
set search_path = public
as $$
declare
  t record;
  v_where text;
  k text;
  v_n integer;
  v_time_col text;
begin
  if coalesce(auth.role(), '') in ('anon', 'authenticated', 'service_role') then
    raise exception 'Run this by hand in the SQL editor after a restore (RESTORE.md).' using errcode = '42501';
  end if;
  if p_backup_taken_at is null then raise exception 'Give the time the backup was taken.' using errcode = '22023'; end if;
  create temp table if not exists reapply_result (action text, table_name text, tombstones integer, rows_changed integer) on commit drop;
  truncate reapply_result;
  -- The same switches the purge jobs use, for this transaction only.
  perform set_config('app.purge_ok', 'on', true);
  perform set_config('app.consent_purge_ok', 'on', true);
  perform set_config('app.strike_purge_ok', 'on', true);
  perform set_config('app.takedown_purge_ok', 'on', true);
  perform set_config('app.moderation_purge_ok', 'on', true);
  perform set_config('app.notifier_purge_ok', 'on', true);
  perform set_config('app.canadian_purge_ok', 'on', true);
  for t in select * from public.erasure_tombstones e where e.erased_at >= p_backup_taken_at order by e.id loop
    v_where := '';
    for k in select jsonb_object_keys(t.row_key) loop
      v_where := v_where || format(' and %I::text = %L', k, t.row_key ->> k);
    end loop;
    v_where := substr(v_where, 6);
    v_time_col := case t.table_name when 'activity_log' then 'created_at' when 'moderation_archive' then 'archived_at'
                                    when 'content_state_events' then 'at' end;
    if v_time_col is not null then
      v_where := v_where || format(' and %I = %L::timestamptz', v_time_col, t.row_time);
    end if;
    v_n := 0;
    if t.action = 'deleted' and t.table_name = 'profiles' then
      if p_dry_run then select count(*) into v_n from auth.users where id = (t.row_key ->> 'id')::uuid;
      else delete from auth.users where id = (t.row_key ->> 'id')::uuid; get diagnostics v_n = row_count; end if;
    elsif t.action = 'deleted' then
      if p_dry_run then execute format('select count(*) from public.%I where %s', t.table_name, v_where) into v_n;
      else execute format('delete from public.%I where %s', t.table_name, v_where); get diagnostics v_n = row_count; end if;
    elsif t.action = 'account_closed' then
      if p_dry_run then
        select count(*) into v_n from public.profiles where id = (t.row_key ->> 'id')::uuid and account_status <> 'deleted';
      else
        update public.profiles set account_status = 'deleted', account_status_changed_at = coalesce(t.row_time, t.erased_at)
         where id = (t.row_key ->> 'id')::uuid and account_status <> 'deleted';
        get diagnostics v_n = row_count;
      end if;
    elsif t.action = 'trashed' then
      if p_dry_run then execute format('select count(*) from public.%I where %s and deleted_at is null', t.table_name, v_where) into v_n;
      else
        execute format('update public.%I set deleted_at = %L::timestamptz where %s and deleted_at is null',
          t.table_name, coalesce(t.row_time, t.erased_at), v_where);
        get diagnostics v_n = row_count;
      end if;
    elsif t.action = 'details_erased' then
      if p_dry_run then
        select count(*) into v_n from public.takedown_notices where id = (t.row_key ->> 'id')::uuid and sender_details_erased_at is null;
      else
        update public.takedown_notices
           set claimant_name = '[erased]', claimant_email = '[erased]', claimant_address = null, signature = '[erased]',
               sender_details_erased_at = coalesce(t.row_time, t.erased_at)
         where id = (t.row_key ->> 'id')::uuid and sender_details_erased_at is null;
        get diagnostics v_n = row_count;
        update public.reports set details = 'Formal copyright notice (sender details erased after the retention period).'
         where takedown_id = (t.row_key ->> 'id')::uuid;
        update public.takedown_notice_decisions set sender_appeal_token_hash = null where notice_id = (t.row_key ->> 'id')::uuid;
      end if;
    end if;
    update reapply_result r set tombstones = r.tombstones + 1, rows_changed = r.rows_changed + v_n
     where r.action = t.action and r.table_name = t.table_name;
    if not found then insert into reapply_result values (t.action, t.table_name, 1, v_n); end if;
  end loop;
  perform set_config('app.purge_ok', 'off', true);
  perform set_config('app.consent_purge_ok', 'off', true);
  perform set_config('app.strike_purge_ok', 'off', true);
  perform set_config('app.takedown_purge_ok', 'off', true);
  perform set_config('app.moderation_purge_ok', 'off', true);
  perform set_config('app.notifier_purge_ok', 'off', true);
  perform set_config('app.canadian_purge_ok', 'off', true);
  return query select * from reapply_result order by 1, 2;
end;
$$;

revoke execute on function private.tombstones_guard() from public, anon, authenticated;
revoke execute on function private.write_tombstone(text, text, jsonb, timestamptz) from public, anon, authenticated;
revoke execute on function private.drop_tombstone(text, text, jsonb) from public, anon, authenticated;
revoke execute on function private.tombstone_on_delete() from public, anon, authenticated;
revoke execute on function private.tombstone_account_status() from public, anon, authenticated;
revoke execute on function private.tombstone_trash() from public, anon, authenticated;
revoke execute on function private.tombstone_sender_details() from public, anon, authenticated;
revoke execute on function private.export_erasure_tombstones(timestamptz) from public, anon, authenticated, service_role;
revoke execute on function private.import_erasure_tombstones(jsonb) from public, anon, authenticated, service_role;
revoke execute on function private.reapply_erasures(timestamptz, boolean) from public, anon, authenticated, service_role;
revoke execute on function public.purge_erasure_tombstones() from public, anon, authenticated;
grant execute on function public.purge_erasure_tombstones() to service_role;


-- Checks (expect 365, f, f):
--   select value from public.hub_settings where key = 'erasure_tombstone_retention_days';
--   select has_function_privilege('service_role', 'private.reapply_erasures(timestamptz, boolean)', 'execute'),
--          has_table_privilege('service_role', 'public.erasure_tombstones', 'select');
