-- Hard checks (AOE-INF-13 and the round 1-3 locks). Each one STOPS with an error when
-- it fails, so CI fails. Run on a TEST database only (fresh schema.sql, or old schema
-- + migrations), never on the live database:
--   psql ... -v ON_ERROR_STOP=1 -f scripts/tests/local-db/assert-checks.sql
\set ON_ERROR_STOP 1

-- 1. Every table in public has row-level security on (Supabase gives anon and members
--    SELECT on every new table by default, so RLS is what keeps a new table closed).
do $$
declare bad text;
begin
  select string_agg(c.relname, ', ' order by c.relname) into bad
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity;
  if bad is not null then raise exception 'RLS is OFF on public table(s): %', bad; end if;
  raise notice 'ok: RLS on for every public table';
end $$;

-- 2. Strangers (anon) can run no hub function in public (extension functions such as
--    pgvector's are not the hub's and are skipped).
do $$
declare bad text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into bad
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and has_function_privilege('anon', p.oid, 'execute')
     and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e');
  if bad is not null then raise exception 'anon can execute hub function(s): %', bad; end if;
  raise notice 'ok: anon can execute no hub function in public';
end $$;

-- 3. Private schema: only the six policy helpers are callable by anon / members (AOE-INF-08).
do $$
declare bad text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into bad
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'private'
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))
     and p.proname not in ('author_is_active', 'can_participate', 'creator_unlocked', 'is_reviewer', 'report_kind', 'reviewer_can');
  if bad is not null then raise exception 'private function(s) callable by anon/members: %', bad; end if;
  raise notice 'ok: only the 6 policy helpers in private are callable by anon/members';
end $$;

-- 4. Functions created after setup are server-only (default privileges, SEC-07 / INF-08).
create or replace function public.zz_assert_new_fn() returns int language sql as $$ select 1 $$;
create or replace function private.zz_assert_new_fn() returns int language sql as $$ select 1 $$;
do $$
begin
  if has_function_privilege('anon', 'public.zz_assert_new_fn()', 'execute')
     or has_function_privilege('authenticated', 'public.zz_assert_new_fn()', 'execute')
     or has_function_privilege('anon', 'private.zz_assert_new_fn()', 'execute')
     or has_function_privilege('authenticated', 'private.zz_assert_new_fn()', 'execute') then
    raise exception 'a NEW function is callable by anon/members (default privileges)';
  end if;
  raise notice 'ok: new functions are server-only by default';
end $$;
drop function public.zz_assert_new_fn();
drop function private.zz_assert_new_fn();

-- 5. Private columns stay private (SEC-03, SEC-25).
do $$
begin
  if has_column_privilege('anon', 'public.profiles', 'region', 'select')
     or has_column_privilege('authenticated', 'public.profiles', 'region', 'select')
     or has_column_privilege('anon', 'public.file_assets', 'final_key', 'select')
     or has_column_privilege('authenticated', 'public.file_assets', 'storage_path', 'select') then
    raise exception 'a private column of profiles / file_assets is readable by anon or members';
  end if;
  raise notice 'ok: private profile and file storage columns are not readable';
end $$;

-- 6. require_server() refuses a call with no role and with a website role (INF-10).
do $$
declare refused int := 0;
begin
  perform set_config('request.jwt.claims', '', true);
  begin perform private.require_server(); exception when insufficient_privilege then refused := refused + 1; end;
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  begin perform private.require_server(); exception when insufficient_privilege then refused := refused + 1; end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform private.require_server(); -- must pass
  perform set_config('request.jwt.claims', '', true);
  if refused <> 2 then raise exception 'require_server() let a call without the service role through'; end if;
  raise notice 'ok: require_server() allows only service_role';
end $$;

-- 7. Functions the new app code calls exist (SEC-26: they must be there before the deploy).
do $$
begin
  perform 'public.my_profile()'::regprocedure;
  perform 'public.create_file_post(uuid, text, text, text, text, text, uuid, boolean)'::regprocedure;
  perform 'public.take_rate_limit(text, integer, integer)'::regprocedure;
  raise notice 'ok: functions the new code calls exist';
end $$;

-- 8. Consent records (policy item 1): members read only their own rows and cannot
--    write, change or delete any; the write and purge paths are server-only.
do $$
begin
  if has_table_privilege('anon', 'public.consent_records', 'select,insert,update,delete')
     or has_table_privilege('authenticated', 'public.consent_records', 'insert,update,delete,truncate')
     or not has_table_privilege('authenticated', 'public.consent_records', 'select') then
    raise exception 'consent_records table rights are wrong (anon must have none; members select only)';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'consent_records' and cmd <> 'SELECT') then
    raise exception 'consent_records has a policy other than SELECT';
  end if;
  if has_function_privilege('anon', 'public.record_consent(uuid, text, text, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.record_consent(uuid, text, text, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.purge_closed_consent_records()', 'execute')
     or not has_function_privilege('service_role', 'public.record_consent(uuid, text, text, text, text)', 'execute')
     or not has_function_privilege('service_role', 'public.purge_closed_consent_records()', 'execute')
     or not has_function_privilege('authenticated', 'public.pending_terms(text)', 'execute')
     or has_function_privilege('anon', 'public.pending_terms(text)', 'execute') then
    raise exception 'consent function rights are wrong';
  end if;
  if (select value from public.hub_settings where key = 'consent_retention_after_close_days') is null then
    raise exception 'hub_settings consent_retention_after_close_days is missing';
  end if;
  raise notice 'ok: consent_records rights, server-only write/purge, retention setting';
end $$;

-- Policy version 1.0 rows (migration 27): the newest Terms, Copyright and Privacy versions are
-- 1.0, and the Terms and Copyright rows are material so existing members must agree again.
do $$ begin
  if private.current_policy_version('terms') is distinct from '1.0'
     or private.current_policy_version('copyright') is distinct from '1.0'
     or private.current_policy_version('privacy') is distinct from '1.0' then
    raise exception 'the newest policy versions are not 1.0';
  end if;
  if (select count(*) from public.terms_versions where version = '1.0' and kind in ('terms', 'copyright') and material and scope = 'hub') <> 2 then
    raise exception 'the 1.0 Terms and Copyright rows must be material';
  end if;
  raise notice 'ok: policy version 1.0 rows';
end $$;

-- 8b. The same, with real rows (test data only; everything is rolled back).
begin;
insert into auth.users (id, email, raw_user_meta_data) values
  ('c0000000-0000-4000-8000-00000000000a', 'consent-a@example.com', '{"name":"A","accepted_terms":true,"birth_month":1,"birth_year":1990,"ui_language":"zh-CN"}'),
  ('c0000000-0000-4000-8000-00000000000b', 'consent-b@example.com', '{"name":"B","accepted_terms":true,"birth_month":1,"birth_year":1990,"ui_language":"<script>"}');
do $$
declare n int; r record;
begin
  select * into r from public.consent_records where user_id = 'c0000000-0000-4000-8000-00000000000a';
  if r.method is distinct from 'signup' or r.ui_language is distinct from 'zh-CN'
     or r.terms_version is distinct from private.current_policy_version('terms')
     or r.copyright_version is distinct from private.current_policy_version('copyright') then
    raise exception 'sign-up did not record the consent correctly: %', row_to_json(r);
  end if;
  if (select ui_language from public.consent_records where user_id = 'c0000000-0000-4000-8000-00000000000b') is not null then
    raise exception 'an invalid screen language was stored';
  end if;
  if exists (select 1 from public.terms_acceptances where user_id in ('c0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000b')) then
    raise exception 'sign-up still writes the old terms_acceptances table';
  end if;
  begin
    update public.consent_records set terms_version = 'forged' where user_id = 'c0000000-0000-4000-8000-00000000000a';
    raise exception 'consent record could be edited (even by the owner role)';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.consent_records where user_id = 'c0000000-0000-4000-8000-00000000000a';
    raise exception 'consent record could be deleted outside the purge';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok: sign-up writes one consent record; rows cannot be edited or deleted';
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"c0000000-0000-4000-8000-00000000000a"}', true);
do $$
begin
  if (select count(*) from public.consent_records) <> 1
     or exists (select 1 from public.consent_records where user_id <> 'c0000000-0000-4000-8000-00000000000a') then
    raise exception 'a member can see consent records that are not theirs';
  end if;
  if exists (select 1 from public.pending_terms('hub')) then
    raise exception 'a member who just agreed is asked again';
  end if;
  begin
    insert into public.consent_records (user_id, terms_version, copyright_version, method)
    values ('c0000000-0000-4000-8000-00000000000a', 'x', 'y', 'signup');
    raise exception 'a member could insert a consent record';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.consent_records set ui_language = 'en';
    raise exception 'a member could update a consent record';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.consent_records;
    raise exception 'a member could delete a consent record';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.record_consent('c0000000-0000-4000-8000-00000000000a', 'x', 'y', 'reconsent_after_change', 'en');
    raise exception 'a member could call record_consent';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok: a member reads only their own consent records and cannot write them';
end $$;
reset role;

-- A small fix (not material) asks nobody; a material change asks again; agreeing
-- through the server clears it and a second identical call adds nothing.
insert into public.terms_versions (kind, version, scope, summary, material, published_at)
  values ('terms', 'zz-typo', 'hub', 'test', false, now());
set local role authenticated;
do $$ begin
  if exists (select 1 from public.pending_terms('hub')) then raise exception 'a non-material change asks members again'; end if;
end $$;
reset role;
insert into public.terms_versions (kind, version, scope, summary, material, published_at)
  values ('copyright', 'zz-material', 'hub', 'test', true, now());
set local role authenticated;
do $$ begin
  if (select count(*) from public.pending_terms('hub')) <> 2
     or exists (select 1 from public.pending_terms('hub') where kind not in ('terms', 'copyright')) then
    raise exception 'a material change does not list exactly the Terms and the Copyright Policy';
  end if;
end $$;
reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
declare id1 uuid; id2 uuid; n int;
begin
  begin
    perform public.record_consent('c0000000-0000-4000-8000-00000000000a', 'draft-1', 'draft-1', 'reconsent_after_change', 'en');
    raise exception 'record_consent accepted an old version';
  exception when invalid_parameter_value then null;
  end;
  id1 := public.record_consent('c0000000-0000-4000-8000-00000000000a', 'zz-typo', 'zz-material', 'reconsent_after_change', 'en');
  id2 := public.record_consent('c0000000-0000-4000-8000-00000000000a', 'zz-typo', 'zz-material', 'reconsent_after_change', 'en');
  select count(*) into n from public.consent_records where user_id = 'c0000000-0000-4000-8000-00000000000a';
  if id1 is distinct from id2 or n <> 2 then raise exception 'record_consent is not idempotent (% rows)', n; end if;
  if (select method from public.consent_records where id = id1) <> 'reconsent_after_change' then raise exception 'wrong method stored'; end if;
  raise notice 'ok: material change asks again; record_consent checks versions and is idempotent';
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"c0000000-0000-4000-8000-00000000000a"}', true);
do $$ begin
  if exists (select 1 from public.pending_terms('hub')) then raise exception 'still asked after agreeing'; end if;
end $$;
reset role;

-- Erasing the account keeps the records and stamps the closing day; the purge
-- removes only records closed longer ago than the setting (never under 365 days).
select set_config('request.jwt.claims', '', true);
update public.profiles set account_status = 'deleted', account_status_changed_at = now() - interval '40 days'
 where id = 'c0000000-0000-4000-8000-00000000000b';
delete from auth.users where id = 'c0000000-0000-4000-8000-00000000000b';
insert into public.consent_records (user_id, terms_version, copyright_version, method, account_closed_at) values
  ('c0000000-0000-4000-8000-0000000000c1', 'draft-1', 'draft-1', 'signup', now() - interval '1100 days'),
  ('c0000000-0000-4000-8000-0000000000c2', 'draft-1', 'draft-1', 'signup', now() - interval '400 days'),
  ('c0000000-0000-4000-8000-0000000000c3', 'draft-1', 'draft-1', 'signup', now() - interval '300 days');
do $$
declare r jsonb;
begin
  if (select account_closed_at from public.consent_records where user_id = 'c0000000-0000-4000-8000-00000000000b')
       is distinct from now() - interval '40 days' then
    raise exception 'erasing the account did not keep the record with its closing day';
  end if;
  begin
    perform public.purge_closed_consent_records();
    raise exception 'purge_closed_consent_records ran without the service role';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update public.hub_settings set value = '1095'::jsonb where key = 'consent_retention_after_close_days';
  r := public.purge_closed_consent_records();
  if exists (select 1 from public.consent_records where user_id = 'c0000000-0000-4000-8000-0000000000c1')
     or not exists (select 1 from public.consent_records where user_id = 'c0000000-0000-4000-8000-0000000000c2')
     or not exists (select 1 from public.consent_records where user_id = 'c0000000-0000-4000-8000-00000000000b') then
    raise exception 'a 1095-day purge removed the wrong records: %', r;
  end if;
  update public.hub_settings set value = '0'::jsonb where key = 'consent_retention_after_close_days';
  r := public.purge_closed_consent_records();
  if exists (select 1 from public.consent_records where user_id = 'c0000000-0000-4000-8000-0000000000c2')
     or not exists (select 1 from public.consent_records where user_id = 'c0000000-0000-4000-8000-0000000000c3')
     or (r ->> 'consent_days')::int <> 365 then
    raise exception 'the 365-day floor does not hold: %', r;
  end if;
  perform set_config('request.jwt.claims', '', true);
  raise notice 'ok: erased accounts keep consent records; purge follows the setting with a 365-day floor';
end $$;
rollback;

-- 9. Copyright strikes and ban hashes (policy item 2): members read only their own
--    strikes (not staff columns), nobody but the server writes, ban hashes are server-only.
do $$
begin
  if has_table_privilege('anon', 'public.copyright_strikes', 'select,insert,update,delete')
     or has_table_privilege('anon', 'public.account_ban_hashes', 'select,insert,update,delete')
     or has_table_privilege('authenticated', 'public.account_ban_hashes', 'select,insert,update,delete')
     or has_table_privilege('authenticated', 'public.copyright_strikes', 'select,insert,update,delete,truncate')
     or has_column_privilege('authenticated', 'public.copyright_strikes', 'staff_note', 'select')
     or has_column_privilege('authenticated', 'public.copyright_strikes', 'created_by', 'select')
     or has_column_privilege('authenticated', 'public.copyright_strikes', 'cleared_by', 'select')
     or not has_column_privilege('authenticated', 'public.copyright_strikes', 'cleared_reason', 'select') then
    raise exception 'copyright_strikes / account_ban_hashes rights are wrong';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename in ('copyright_strikes', 'account_ban_hashes') and cmd <> 'SELECT')
     or exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'account_ban_hashes') then
    raise exception 'strike / ban tables have an unexpected policy';
  end if;
  if has_function_privilege('authenticated', 'public.add_copyright_strike(uuid, uuid, uuid, text, uuid, text)', 'execute')
     or has_function_privilege('authenticated', 'public.clear_copyright_strike(uuid, uuid, text)', 'execute')
     or has_function_privilege('authenticated', 'public.close_account_for_infringement(uuid, uuid, text, text, text, timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.is_email_banned(text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.purge_closed_strike_records()', 'execute')
     or not has_function_privilege('service_role', 'public.close_account_for_infringement(uuid, uuid, text, text, text, timestamptz)', 'execute')
     or not has_function_privilege('service_role', 'public.is_email_banned(text, text)', 'execute')
     or not has_function_privilege('authenticated', 'public.copyright_strike_queue()', 'execute')
     or not has_function_privilege('authenticated', 'public.list_copyright_strikes(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.can_manage_copyright_strikes()', 'execute') then
    raise exception 'strike function rights are wrong';
  end if;
  if (select count(*) from public.hub_settings where key in ('copyright_strike_limit', 'copyright_strike_window_days',
        'copyright_strike_retention_after_close_days', 'ban_hash_retention_days', 'ban_email_hash_method')) <> 5 then
    raise exception 'a strike setting is missing from hub_settings';
  end if;
  raise notice 'ok: strike and ban tables, server-only writes, Creator-only reads, settings';
end $$;

-- 9b. The same, with real rows (test data only; everything is rolled back).
begin;
insert into auth.users (id, email, raw_user_meta_data) values
  ('5a000000-0000-4000-8000-00000000000a', 'strike-a@example.com', '{"name":"A","accepted_terms":true,"birth_month":1,"birth_year":1990}'),
  ('5a000000-0000-4000-8000-00000000000b', 'strike-b@example.com', '{"name":"B","accepted_terms":true,"birth_month":1,"birth_year":1990}'),
  ('5a000000-0000-4000-8000-00000000000c', 'strike-c@example.com', '{"name":"C","accepted_terms":true,"birth_month":1,"birth_year":1990}');
insert into public.user_roles (user_id, role) values ('5a000000-0000-4000-8000-00000000000c', 'creator');
insert into public.takedown_notices (id, claimant_name, claimant_email, original_work, infringing_url, good_faith, accuracy_statement, signature)
values ('5a000000-0000-4000-8000-0000000000f1', 'Test Claimant', 'claim@example.com', 'A test work for the check', 'https://example.com/x', true, true, 'Test');
do $$
declare r jsonb; r2 jsonb; s3 uuid;
begin
  begin
    perform public.add_copyright_strike('5a000000-0000-4000-8000-00000000000c', '5a000000-0000-4000-8000-00000000000a', null, null, null, null);
    raise exception 'add_copyright_strike ran without the service role';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  begin
    perform public.add_copyright_strike('5a000000-0000-4000-8000-00000000000b', '5a000000-0000-4000-8000-00000000000a', null, null, null, null);
    raise exception 'a non-Creator could give a strike';
  exception when insufficient_privilege then null;
  end;
  r := public.add_copyright_strike('5a000000-0000-4000-8000-00000000000c', '5a000000-0000-4000-8000-00000000000a', '5a000000-0000-4000-8000-0000000000f1', 'file', null, 'staff only note');
  r2 := public.add_copyright_strike('5a000000-0000-4000-8000-00000000000c', '5a000000-0000-4000-8000-00000000000a', '5a000000-0000-4000-8000-0000000000f1', 'file', null, null);
  if r ->> 'strike_id' is distinct from r2 ->> 'strike_id' or (r2 ->> 'new')::boolean then raise exception 'two strikes for one notice'; end if;
  perform public.add_copyright_strike('5a000000-0000-4000-8000-00000000000c', '5a000000-0000-4000-8000-00000000000a', null, null, null, null);
  r := public.add_copyright_strike('5a000000-0000-4000-8000-00000000000c', '5a000000-0000-4000-8000-00000000000a', null, null, null, null);
  s3 := (r ->> 'strike_id')::uuid;
  if (r ->> 'active_strikes')::int <> 3 or not (r ->> 'limit_reached')::boolean then raise exception 'strike count wrong: %', r; end if;
  if not exists (select 1 from public.notifications where user_id = '5a000000-0000-4000-8000-00000000000c' and kind = 'copyright-strike-limit') then
    raise exception 'the Creator was not told about the strike limit';
  end if;
  perform public.clear_copyright_strike('5a000000-0000-4000-8000-00000000000c', s3, 'appeal_overturned');
  if private.active_strike_count('5a000000-0000-4000-8000-00000000000a') <> 2 then raise exception 'a cleared strike still counts'; end if;
  begin
    perform public.close_account_for_infringement('5a000000-0000-4000-8000-00000000000c', '5a000000-0000-4000-8000-00000000000a',
      'repeat_infringer', repeat('a', 64), 'hmac-sha256-v1', null);
    raise exception 'closed for repeat infringement under the limit';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.close_account_for_infringement('5a000000-0000-4000-8000-00000000000c', '5a000000-0000-4000-8000-00000000000a',
      'deliberate_copying', repeat('a', 64), 'sha256-plain', null);
    raise exception 'a ban hash with another method was accepted';
  exception when invalid_parameter_value then null;
  end;
  perform public.close_account_for_infringement('5a000000-0000-4000-8000-00000000000c', '5a000000-0000-4000-8000-00000000000a',
    'deliberate_copying', repeat('a', 64), 'hmac-sha256-v1', null);
  if (select account_status from public.profiles where id = '5a000000-0000-4000-8000-00000000000a') <> 'deleted'
     or not public.is_email_banned(repeat('a', 64), 'hmac-sha256-v1')
     or public.is_email_banned(repeat('b', 64), 'hmac-sha256-v1') then
    raise exception 'closing did not disable the account or store the ban hash';
  end if;
  perform set_config('request.jwt.claims', '', true);
  begin
    update public.copyright_strikes set user_id = '5a000000-0000-4000-8000-00000000000b' where user_id = '5a000000-0000-4000-8000-00000000000a';
    raise exception 'a strike could be moved to another member';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.account_ban_hashes;
    raise exception 'a ban hash could be deleted outside the purge';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok: server-only strikes (one per notice), clearing, staff-confirmed closing, ban hash, no edits';
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"5a000000-0000-4000-8000-00000000000b"}', true);
do $$
begin
  if exists (select id from public.copyright_strikes) then raise exception 'a member sees strikes of someone else'; end if;
  begin
    perform staff_note from public.copyright_strikes;
    raise exception 'a member can read the staff note column';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.copyright_strikes (user_id) values ('5a000000-0000-4000-8000-00000000000b');
    raise exception 'a member could insert a strike';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.copyright_strike_queue();
    raise exception 'a member could read the strike queue';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.list_copyright_strikes('5a000000-0000-4000-8000-00000000000a');
    raise exception 'a member could list strikes';
  exception when insufficient_privilege then null;
  end;
  if public.can_manage_copyright_strikes() then raise exception 'a member may manage strikes'; end if;
  raise notice 'ok: members cannot see others'' strikes, staff columns, the queue, or write';
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"5a000000-0000-4000-8000-00000000000a"}', true);
do $$ begin
  if (select count(*) from (select id, cleared_reason from public.copyright_strikes) x) <> 3 then raise exception 'a member does not see their own strikes'; end if;
end $$;
reset role;

-- Erasing keeps strikes (clock from the closing day); the purge follows the settings.
select set_config('request.jwt.claims', '', true);
delete from auth.users where id = '5a000000-0000-4000-8000-00000000000a';
insert into public.copyright_strikes (user_id, account_closed_at) values ('5a000000-0000-4000-8000-0000000000d1', now() - interval '1100 days');
insert into public.account_ban_hashes (email_hash, hash_method, reason, closed_at, ban_ends_at) values
  (repeat('1', 64), 'hmac-sha256-v1', 'repeat_infringer', now() - interval '1100 days', null),
  (repeat('2', 64), 'hmac-sha256-v1', 'repeat_infringer', now() - interval '1100 days', now() - interval '200 days');
do $$
declare r jsonb;
begin
  if exists (select 1 from public.copyright_strikes where user_id = '5a000000-0000-4000-8000-00000000000a' and account_closed_at is null)
     or (select count(*) from public.copyright_strikes where user_id = '5a000000-0000-4000-8000-00000000000a') <> 3 then
    raise exception 'erasing the account lost strikes or did not stamp the closing day';
  end if;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  r := public.purge_closed_strike_records();
  if exists (select 1 from public.copyright_strikes where user_id = '5a000000-0000-4000-8000-0000000000d1')
     or exists (select 1 from public.account_ban_hashes where email_hash = repeat('1', 64))
     or not exists (select 1 from public.account_ban_hashes where email_hash = repeat('2', 64))
     or not exists (select 1 from public.account_ban_hashes where email_hash = repeat('a', 64))
     or (select count(*) from public.copyright_strikes where user_id = '5a000000-0000-4000-8000-00000000000a') <> 3 then
    raise exception 'the strike purge removed the wrong rows: %', r;
  end if;
  perform set_config('request.jwt.claims', '', true);
  raise notice 'ok: strikes outlive the erase; purge keeps ban hashes until the later of closing and ban end';
end $$;
rollback;

-- 10. Policy item 3: appeal windows, counter-notices, content states, timers.
do $$
begin
  if has_table_privilege('anon', 'public.counter_notices', 'select')
     or has_table_privilege('anon', 'public.content_states', 'select')
     or has_table_privilege('authenticated', 'public.takedown_notice_decisions', 'select')
     or has_column_privilege('authenticated', 'public.counter_notices', 'handled_by', 'select')
     or has_column_privilege('authenticated', 'public.copyright_appeals', 'decided_by', 'select')
     or has_column_privilege('authenticated', 'public.content_state_events', 'changed_by', 'select')
     or has_table_privilege('authenticated', 'public.counter_notices', 'insert')
     or has_table_privilege('authenticated', 'public.copyright_appeals', 'insert') then
    raise exception 'takedown table rights are too wide';
  end if;
  if has_function_privilege('authenticated', 'public.set_takedown_decision(uuid, uuid, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.file_counter_notice(uuid, uuid, text, text, text, text, text, text, boolean, boolean, boolean, text)', 'execute')
     or has_function_privilege('authenticated', 'public.restore_after_counter_notice(uuid, uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.decide_copyright_appeal(uuid, uuid, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.file_notice_sender_appeal(uuid, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.process_takedown_timers()', 'execute')
     or has_function_privilege('authenticated', 'public.purge_closed_takedown_records()', 'execute')
     or has_function_privilege('authenticated', 'private.business_date_after(timestamptz, integer)', 'execute')
     or has_function_privilege('anon', 'public.takedown_case_queue()', 'execute')
     or not has_function_privilege('authenticated', 'public.takedown_case_queue()', 'execute')
     or not has_function_privilege('authenticated', 'public.file_appeal(text, uuid, text)', 'execute')
     or not has_function_privilege('service_role', 'public.process_takedown_timers()', 'execute') then
    raise exception 'takedown function rights are wrong';
  end if;
  if (select count(*) from public.hub_settings where key in ('appeal_window_months', 'counter_notice_restore_min_business_days',
        'counter_notice_restore_max_business_days', 'business_day_rule', 'business_day_timezone', 'business_day_holidays',
        'sla_receipt_business_days', 'sla_clear_notice_action_business_days', 'sla_review_decision_business_days',
        'sla_appeal_reply_business_days', 'sla_canadian_forward_business_days', 'takedown_record_retention_days')) <> 12 then
    raise exception 'an item 3 setting is missing from hub_settings';
  end if;
  raise notice 'ok: takedown tables and functions are server-only, settings present';
end $$;

-- 10a. Business days (weekends and the holiday list; settings are read live).
begin;
do $$
begin
  if private.business_date_after('2026-12-04 12:00 America/New_York', 10) <> '2026-12-18'
     or private.business_date_after('2026-12-04 12:00 America/New_York', 14) <> '2026-12-24'
     or private.business_date_after('2026-12-18 12:00 America/New_York', 5) <> '2026-12-28' then
    raise exception 'business days are counted wrong';
  end if;
  update public.hub_settings set value = '"mon-fri"' where key = 'business_day_rule';
  if private.business_date_after('2026-12-18 12:00 America/New_York', 5) <> '2026-12-25' then
    raise exception 'the business_day_rule setting is ignored';
  end if;
  update public.hub_settings set value = '3' where key = 'appeal_window_months';
  if private.appeal_window_end('2026-01-01') <> '2026-07-01'::timestamptz then
    raise exception 'the appeal window can be set under 6 months';
  end if;
  raise notice 'ok: business days skip weekends and holidays; the appeal window never drops under 6 months';
end $$;
rollback;

-- 10b. The same with real rows (test data only; everything is rolled back).
begin;
insert into auth.users (id, email, raw_user_meta_data) values
  ('5b000000-0000-4000-8000-00000000000a', 'cn-a@example.com', '{"name":"A","accepted_terms":true,"birth_month":1,"birth_year":1990}'),
  ('5b000000-0000-4000-8000-00000000000b', 'cn-b@example.com', '{"name":"B","accepted_terms":true,"birth_month":1,"birth_year":1990}'),
  ('5b000000-0000-4000-8000-00000000000c', 'cn-c@example.com', '{"name":"C","accepted_terms":true,"birth_month":1,"birth_year":1990}');
insert into public.user_roles (user_id, role) values ('5b000000-0000-4000-8000-00000000000c', 'creator');
insert into public.file_posts (id, author_id, title, description, section, media_type, authorship) values
  ('5b000000-0000-4000-8000-0000000000e1', '5b000000-0000-4000-8000-00000000000a', 'T1', 'D', 'art', 'image', 'original'),
  ('5b000000-0000-4000-8000-0000000000e2', '5b000000-0000-4000-8000-00000000000a', 'T2', 'D', 'art', 'image', 'original'),
  ('5b000000-0000-4000-8000-0000000000e3', '5b000000-0000-4000-8000-00000000000a', 'T3', 'D', 'art', 'image', 'original'),
  ('5b000000-0000-4000-8000-0000000000e4', '5b000000-0000-4000-8000-00000000000a', 'T4', 'D', 'art', 'image', 'original');
insert into public.file_assets (id, file_post_id, label, storage_backend, storage_path) values
  ('5b000000-0000-4000-8000-0000000000b1', '5b000000-0000-4000-8000-0000000000e1', 'f', 'r2', 'test/held.png');
insert into public.takedown_notices (id, claimant_name, claimant_email, original_work, infringing_url, target_type, target_id, good_faith, accuracy_statement, signature) values
  ('5b000000-0000-4000-8000-0000000000f1', 'Test Claimant', 'claim@example.com', 'A test work for the check', 'https://example.com/1', 'file', '5b000000-0000-4000-8000-0000000000e1', true, true, 'Test'),
  ('5b000000-0000-4000-8000-0000000000f2', 'Test Claimant', 'claim@example.com', 'A test work for the check', 'https://example.com/2', 'file', '5b000000-0000-4000-8000-0000000000e2', true, true, 'Test'),
  ('5b000000-0000-4000-8000-0000000000f3', 'Test Claimant', 'claim@example.com', 'A test work for the check', 'https://example.com/3', 'file', '5b000000-0000-4000-8000-0000000000e3', true, true, 'Test'),
  ('5b000000-0000-4000-8000-0000000000f4', 'Test Claimant', 'claim@example.com', 'A test work for the check', 'https://example.com/4', 'file', '5b000000-0000-4000-8000-0000000000e4', true, true, 'Test');
do $$
declare r jsonb; v_cn uuid; v_ap uuid;
  c constant uuid := '5b000000-0000-4000-8000-00000000000c';
  a constant uuid := '5b000000-0000-4000-8000-00000000000a';
  b constant uuid := '5b000000-0000-4000-8000-00000000000b';
begin
  begin
    perform public.set_takedown_decision(c, '5b000000-0000-4000-8000-0000000000f1', 'removed', null);
    raise exception 'set_takedown_decision ran without the service role';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  begin
    perform public.set_takedown_decision(b, '5b000000-0000-4000-8000-0000000000f1', 'removed', null);
    raise exception 'a non-Creator could remove content';
  exception when insufficient_privilege then null;
  end;
  perform public.set_takedown_decision(c, '5b000000-0000-4000-8000-0000000000f1', 'under_review', null);
  perform public.set_takedown_decision(c, '5b000000-0000-4000-8000-0000000000f1', 'removed', 'clear match');
  if (select deleted_reason from public.file_posts where id = '5b000000-0000-4000-8000-0000000000e1') is distinct from 'copyright-notice'
     or (select state from public.content_states where target_id = '5b000000-0000-4000-8000-0000000000e1') <> 'removed'
     or (select count(*) from public.content_state_events where target_id = '5b000000-0000-4000-8000-0000000000e1') <> 2
     or (select status from public.takedown_notices where id = '5b000000-0000-4000-8000-0000000000f1') <> 'removed'
     or not exists (select 1 from public.notifications where user_id = a and kind = 'copyright-removed') then
    raise exception 'removing did not hide the item, record the state, or tell the member';
  end if;
  -- The 30-day trash purge must not destroy an item that may have to be put back.
  delete from public.file_posts where id = '5b000000-0000-4000-8000-0000000000e1';
  if not exists (select 1 from public.file_posts where id = '5b000000-0000-4000-8000-0000000000e1')
     or (select count(*) from public.takedown_held_storage_ids() x where x = '5b000000-0000-4000-8000-0000000000b1') <> 1 then
    raise exception 'a held item could be purged';
  end if;
  perform public.add_copyright_strike(c, a, '5b000000-0000-4000-8000-0000000000f1', 'file', '5b000000-0000-4000-8000-0000000000e1', null);

  begin
    perform public.file_counter_notice(b, '5b000000-0000-4000-8000-0000000000f1', 'Test Member', '1 Test St, Testville', '5550100', 'cn@example.com',
      'My own drawing of a cat', null, true, true, true, 'Test Member');
    raise exception 'someone else could send a counter-notice';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.file_counter_notice(a, '5b000000-0000-4000-8000-0000000000f1', 'Test Member', '1 Test St, Testville', '5550100', 'cn@example.com',
      'My own drawing of a cat', null, false, true, true, 'Test Member');
    raise exception 'a counter-notice without the good-faith statement was accepted';
  exception when invalid_parameter_value then null;
  end;
  r := public.file_counter_notice(a, '5b000000-0000-4000-8000-0000000000f1', 'Test Member', '1 Test St, Testville', '5550100', 'CN@example.com',
    'My own drawing of a cat', 'I drew it.', true, true, true, 'Test Member');
  v_cn := (r ->> 'id')::uuid;
  if (r ->> 'restore_earliest_at')::timestamptz < now() + interval '13 days'
     or (r ->> 'restore_latest_at')::timestamptz < (r ->> 'restore_earliest_at')::timestamptz + interval '3 days' then
    raise exception 'the restore window is wrong: %', r;
  end if;
  begin
    perform public.file_counter_notice(a, '5b000000-0000-4000-8000-0000000000f1', 'Test Member', '1 Test St, Testville', '5550100', 'cn@example.com',
      'My own drawing of a cat', null, true, true, true, 'Test Member');
    raise exception 'two open counter-notices for one notice';
  exception when unique_violation then null;
  end;
  begin
    perform public.restore_after_counter_notice(c, v_cn);
    raise exception 'restored before the counter-notice was forwarded';
  exception when invalid_parameter_value then null;
  end;
  if (public.counter_notice_for_forwarding(c, v_cn) ->> 'claimant_email') <> 'claim@example.com' then
    raise exception 'forwarding data is missing the notice sender address';
  end if;
  perform public.mark_counter_notice_forwarded(c, v_cn);
  begin
    perform public.restore_after_counter_notice(c, v_cn);
    raise exception 'restored before the window opened';
  exception when invalid_parameter_value then null;
  end;
  begin
    update public.counter_notices set full_name = 'Someone Else' where id = v_cn;
    raise exception 'a counter-notice could be edited';
  exception when insufficient_privilege then null;
  end;

  -- Time passes (test only): move the window into the past.
  alter table public.counter_notices disable trigger counter_notices_guard;
  update public.counter_notices set restore_earliest_at = now() - interval '5 days', restore_latest_at = now() - interval '1 hour' where id = v_cn;
  alter table public.counter_notices enable trigger counter_notices_guard;
  r := public.process_takedown_timers();
  if (r ->> 'restore_open')::int <> 1 or (r ->> 'restore_last_day')::int <> 1 then raise exception 'timer reminders missing: %', r; end if;
  r := public.process_takedown_timers();
  if (r ->> 'restore_open')::int <> 0 or (r ->> 'restore_last_day')::int <> 0 then raise exception 'timer reminders repeat: %', r; end if;
  if exists (select 1 from public.notifications where data::text ilike '%Test St%' or data::text ilike '%cn@example%'
               or data::text ilike '%claim@example%' or body ilike '%Test Member%' or body ilike '%Claimant%') then
    raise exception 'a notification carries personal details';
  end if;
  if (select state from public.content_states where target_id = '5b000000-0000-4000-8000-0000000000e1') <> 'removed' then
    raise exception 'the daily job restored by itself';
  end if;
  r := public.restore_after_counter_notice(c, v_cn);
  if not (r ->> 'strike_cleared')::boolean
     or (select deleted_at from public.file_posts where id = '5b000000-0000-4000-8000-0000000000e1') is not null
     or (select state from public.content_states where target_id = '5b000000-0000-4000-8000-0000000000e1') <> 'restored'
     or (select cleared_reason from public.copyright_strikes where notice_id = '5b000000-0000-4000-8000-0000000000f1') <> 'counter_notice_restore' then
    raise exception 'restoring did not put the item back or clear the strike: %', r;
  end if;

  -- A reported court action keeps the item down.
  perform public.set_takedown_decision(c, '5b000000-0000-4000-8000-0000000000f2', 'removed', null);
  r := public.file_counter_notice(a, '5b000000-0000-4000-8000-0000000000f2', 'Test Member', '1 Test St, Testville', '5550100', 'cn@example.com',
    'My own drawing of a dog', null, true, true, true, 'Test Member');
  perform public.mark_counter_notice_forwarded(c, (r ->> 'id')::uuid);
  perform public.report_counter_notice_suit(c, (r ->> 'id')::uuid);
  begin
    perform public.restore_after_counter_notice(c, (r ->> 'id')::uuid);
    raise exception 'restored after a court action was reported';
  exception when invalid_parameter_value then null;
  end;

  -- Member appeal about a removal; winning restores and clears the strike.
  perform public.set_takedown_decision(c, '5b000000-0000-4000-8000-0000000000f3', 'removed', null);
  perform public.add_copyright_strike(c, a, '5b000000-0000-4000-8000-0000000000f3', 'file', '5b000000-0000-4000-8000-0000000000e3', null);
  begin
    perform public.file_copyright_appeal(b, 'removal', '5b000000-0000-4000-8000-0000000000f3', 'This is not my item at all.');
    raise exception 'someone else could appeal a removal';
  exception when invalid_parameter_value then null;
  end;
  r := public.file_copyright_appeal(a, 'removal', '5b000000-0000-4000-8000-0000000000f3', 'I made this myself, see my sketches.');
  v_ap := (r ->> 'id')::uuid;
  begin
    perform public.file_copyright_appeal(a, 'removal', '5b000000-0000-4000-8000-0000000000f3', 'Again, I made this myself.');
    raise exception 'two open appeals about one removal';
  exception when unique_violation then null;
  end;
  begin
    perform public.decide_copyright_appeal(a, v_ap, 'overturned', null);
    raise exception 'a member could decide an appeal';
  exception when insufficient_privilege then null;
  end;
  r := public.decide_copyright_appeal(c, v_ap, 'overturned', 'Sketches show it is original.');
  if not (r ->> 'restored')::boolean or not (r ->> 'strike_cleared')::boolean
     or (select cleared_reason from public.copyright_strikes where notice_id = '5b000000-0000-4000-8000-0000000000f3') <> 'appeal_overturned' then
    raise exception 'winning an appeal did not restore and clear: %', r;
  end if;

  -- Late appeals are refused (6 months from the decision).
  perform public.set_takedown_decision(c, '5b000000-0000-4000-8000-0000000000f4', 'removed', null);
  update public.content_states set changed_at = now() - interval '7 months' where target_id = '5b000000-0000-4000-8000-0000000000e4';
  begin
    perform public.file_copyright_appeal(a, 'removal', '5b000000-0000-4000-8000-0000000000f4', 'I made this myself, see my sketches.');
    raise exception 'a late copyright appeal was accepted';
  exception when invalid_parameter_value then null;
  end;

  -- The notice sender appeals with the one-time link (the server passes its hash).
  perform public.set_takedown_decision(c, '5b000000-0000-4000-8000-0000000000f2', 'rejected', null);
  perform public.record_notice_sender_told(c, '5b000000-0000-4000-8000-0000000000f2', repeat('d', 64));
  begin
    perform public.file_notice_sender_appeal('5b000000-0000-4000-8000-0000000000f2', repeat('e', 64), 'Please look again at the dates.');
    raise exception 'a wrong appeal link was accepted';
  exception when insufficient_privilege then null;
  end;
  perform public.file_notice_sender_appeal('5b000000-0000-4000-8000-0000000000f2', repeat('d', 64), 'Please look again at the dates.');
  update public.takedown_notice_decisions set sender_appeal_ends_at = now() - interval '1 day' where notice_id = '5b000000-0000-4000-8000-0000000000f2';
  update public.copyright_appeals set status = 'upheld', decided_at = now() where notice_id = '5b000000-0000-4000-8000-0000000000f2' and appellant = 'notice_sender';
  begin
    perform public.file_notice_sender_appeal('5b000000-0000-4000-8000-0000000000f2', repeat('d', 64), 'Please look again at the dates.');
    raise exception 'a late notice-sender appeal was accepted';
  exception when invalid_parameter_value then null;
  end;
  perform set_config('request.jwt.claims', '', true);
  begin
    delete from public.content_state_events;
    raise exception 'state history could be deleted';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok: states, hold, counter-notice timers (staff-confirmed restore), suit, appeals with windows, strike clearing';
end $$;

-- Members: own counter-notice and states only; never staff columns or other people.
insert into public.warnings (id, user_id, item_kind, reason_code, level, created_at)
values ('5b000000-0000-4000-8000-0000000000a1', '5b000000-0000-4000-8000-00000000000a', 'file', (select code from public.moderation_reasons limit 1), 'green', now() - interval '7 months'),
       ('5b000000-0000-4000-8000-0000000000a2', '5b000000-0000-4000-8000-00000000000a', 'file', (select code from public.moderation_reasons limit 1), 'green', now() - interval '1 day');
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"5b000000-0000-4000-8000-00000000000a"}', true);
do $$
begin
  if (select count(*) from (select id, full_name, restore_earliest_at, restore_latest_at from public.counter_notices) x) <> 2
     or (select count(*) from (select state from public.content_states) x) <> 4 then
    raise exception 'a member does not see their own counter-notices or item states';
  end if;
  begin
    perform public.file_appeal('warning', '5b000000-0000-4000-8000-0000000000a1', 'This warning was a mistake, please look.');
    raise exception 'a late warning appeal was accepted';
  exception when invalid_parameter_value then null;
  end;
  perform public.file_appeal('warning', '5b000000-0000-4000-8000-0000000000a2', 'This warning was a mistake, please look.');
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"5b000000-0000-4000-8000-00000000000b"}', true);
do $$
begin
  if exists (select id from public.counter_notices) or exists (select state from public.content_states)
     or exists (select id from public.copyright_appeals) then
    raise exception 'a member sees someone else''s takedown records';
  end if;
  begin
    perform handled_by from public.counter_notices;
    raise exception 'a member can read the handled_by column';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.takedown_case_queue();
    raise exception 'a member could read the takedown queue';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok: members read only their own counter-notices and states; late warning appeals refused';
end $$;
reset role;

-- Erasing keeps the records (clock from the closing day); the purge follows the setting.
select set_config('request.jwt.claims', '', true);
delete from auth.users where id = '5b000000-0000-4000-8000-00000000000a';
insert into public.counter_notices (notice_id, user_id, target_type, target_id, full_name, postal_address, phone, email,
  material_description, good_faith_statement, jurisdiction_consent, accepts_service, signature, restore_earliest_at, restore_latest_at, account_closed_at)
values (gen_random_uuid(), '5b000000-0000-4000-8000-0000000000d1', 'file', gen_random_uuid(), 'Old Member', 'Old address 1', '5550101',
  'old@example.com', 'An old counter-notice', true, true, true, 'Old', now(), now(), now() - interval '1100 days');
do $$
declare r jsonb;
begin
  if exists (select 1 from public.file_posts where author_id = '5b000000-0000-4000-8000-00000000000a') then
    raise exception 'erasing the account left held items behind';
  end if;
  if (select count(*) from public.counter_notices where user_id = '5b000000-0000-4000-8000-00000000000a' and account_closed_at is not null) <> 2
     or (select count(*) from public.copyright_appeals where user_id = '5b000000-0000-4000-8000-00000000000a' and account_closed_at is null) <> 0 then
    raise exception 'erasing the account lost takedown records or did not stamp the closing day';
  end if;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  r := public.purge_closed_takedown_records();
  if exists (select 1 from public.counter_notices where user_id = '5b000000-0000-4000-8000-0000000000d1')
     or (select count(*) from public.counter_notices where user_id = '5b000000-0000-4000-8000-00000000000a') <> 2 then
    raise exception 'the takedown purge removed the wrong rows: %', r;
  end if;
  perform set_config('request.jwt.claims', '', true);
  raise notice 'ok: takedown records outlive the erase and are purged after the retention period';
end $$;
rollback;

-- 11. Moderation retention is 1 year by default (Carita, 27 Nov 2026), floor 365.
do $$
begin
  if (select count(*) from public.hub_settings where key in ('consent_retention_after_close_days',
        'copyright_strike_retention_after_close_days', 'ban_hash_retention_days', 'takedown_record_retention_days')
        and value = '365'::jsonb) <> 4 then
    raise exception 'a moderation retention setting is not 365 days';
  end if;
  if private.int_setting('takedown_record_retention_days', 1095, 365, 3650) <> 365 then
    raise exception 'retention setting not read';
  end if;
  raise notice 'ok: moderation retention settings are 365 days';
end $$;

-- 11b. Item 3 records survive the 30-day erase (no foreign keys) and are deleted only
-- a year after the account closed (members) or after our decision (notice senders).
do $$
begin
  if exists (select 1 from pg_constraint where contype = 'f' and conrelid in
       ('public.counter_notices'::regclass, 'public.copyright_appeals'::regclass, 'public.content_states'::regclass,
        'public.content_state_events'::regclass, 'public.takedown_notice_decisions'::regclass)) then
    raise exception 'an item 3 table has a foreign key (the erase could delete it)';
  end if;
end $$;
begin;
insert into auth.users (id, email, raw_user_meta_data) values
  ('5c000000-0000-4000-8000-00000000000a', 'ret-a@example.com', '{"name":"A","accepted_terms":true,"birth_month":1,"birth_year":1990}'),
  ('5c000000-0000-4000-8000-00000000000c', 'ret-c@example.com', '{"name":"C","accepted_terms":true,"birth_month":1,"birth_year":1990}');
insert into public.user_roles (user_id, role) values ('5c000000-0000-4000-8000-00000000000c', 'creator');
insert into public.file_posts (id, author_id, title, description, section, media_type, authorship) values
  ('5c000000-0000-4000-8000-0000000000e1', '5c000000-0000-4000-8000-00000000000a', 'T1', 'D', 'art', 'image', 'original');
insert into public.takedown_notices (id, claimant_name, claimant_email, original_work, infringing_url, target_type, target_id, good_faith, accuracy_statement, signature) values
  ('5c000000-0000-4000-8000-0000000000f1', 'Test Claimant', 'claim@example.com', 'A test work for the check', 'https://example.com/1', 'file', '5c000000-0000-4000-8000-0000000000e1', true, true, 'Test');
-- An old case of someone still a member (ended long ago) and an old notice-sender appeal.
insert into public.counter_notices (notice_id, user_id, target_type, target_id, full_name, postal_address, phone, email,
  material_description, good_faith_statement, jurisdiction_consent, accepts_service, signature, restore_earliest_at, restore_latest_at, status, ended_at)
values (gen_random_uuid(), '5c000000-0000-4000-8000-00000000000a', 'file', gen_random_uuid(), 'Old Member', 'Old address 1', '5550101',
  'old@example.com', 'An old counter-notice', true, true, true, 'Old', now(), now(), 'closed', now() - interval '800 days');
insert into public.copyright_appeals (appellant, subject, notice_id, message, window_ends_at, status, decided_at) values
  ('notice_sender', 'notice_decision', gen_random_uuid(), 'An old sender appeal text', now(), 'upheld', now() - interval '400 days'),
  ('notice_sender', 'notice_decision', gen_random_uuid(), 'A recent sender appeal text', now(), 'upheld', now() - interval '100 days');
do $$
declare r jsonb;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform public.set_takedown_decision('5c000000-0000-4000-8000-00000000000c', '5c000000-0000-4000-8000-0000000000f1', 'removed', null);
  r := public.purge_closed_takedown_records();
  if not exists (select 1 from public.counter_notices where user_id = '5c000000-0000-4000-8000-00000000000a')
     or exists (select 1 from public.copyright_appeals where message = 'An old sender appeal text')
     or not exists (select 1 from public.copyright_appeals where message = 'A recent sender appeal text') then
    raise exception 'the purge ignored the open account or the decision date: %', r;
  end if;
  perform set_config('request.jwt.claims', '', true);
end $$;
-- The account is erased 30 days after closing: the records stay, with the closing day.
update public.profiles set account_status = 'deleted', account_status_changed_at = now() - interval '40 days'
 where id = '5c000000-0000-4000-8000-00000000000a';
delete from auth.users where id = '5c000000-0000-4000-8000-00000000000a';
do $$
declare r jsonb;
begin
  if exists (select 1 from public.profiles where id = '5c000000-0000-4000-8000-00000000000a')
     or (select count(*) from public.content_state_events where author_id = '5c000000-0000-4000-8000-00000000000a'
           and account_closed_at = now() - interval '40 days') <> 1
     or (select count(*) from public.content_states where author_id = '5c000000-0000-4000-8000-00000000000a'
           and account_closed_at is not null) <> 1
     or (select count(*) from public.counter_notices where user_id = '5c000000-0000-4000-8000-00000000000a'
           and account_closed_at is not null) <> 1 then
    raise exception 'the erase deleted item 3 records or did not stamp the closing day';
  end if;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  r := public.purge_closed_takedown_records();
  if not exists (select 1 from public.content_state_events where author_id = '5c000000-0000-4000-8000-00000000000a') then
    raise exception 'records were purged before their year was up: %', r;
  end if;
  begin
    update public.content_state_events set note = 'x', account_closed_at = null where author_id = '5c000000-0000-4000-8000-00000000000a';
    raise exception 'the state history could be edited';
  exception when insufficient_privilege then null;
  end;
  -- A year and a bit later (test only: move the closing day back).
  alter table public.content_state_events disable trigger content_state_events_guard;
  update public.content_state_events set account_closed_at = now() - interval '400 days' where author_id = '5c000000-0000-4000-8000-00000000000a';
  alter table public.content_state_events enable trigger content_state_events_guard;
  update public.content_states set account_closed_at = now() - interval '400 days' where author_id = '5c000000-0000-4000-8000-00000000000a';
  update public.counter_notices set account_closed_at = now() - interval '400 days' where user_id = '5c000000-0000-4000-8000-00000000000a';
  r := public.purge_closed_takedown_records();
  if exists (select 1 from public.content_state_events where author_id = '5c000000-0000-4000-8000-00000000000a')
     or exists (select 1 from public.content_states where author_id = '5c000000-0000-4000-8000-00000000000a')
     or exists (select 1 from public.counter_notices where user_id = '5c000000-0000-4000-8000-00000000000a') then
    raise exception 'records stayed after their year: %', r;
  end if;
  perform set_config('request.jwt.claims', '', true);
  raise notice 'ok: item 3 records have no foreign keys, survive the erase, and go 1 year after closing or decision';
end $$;
rollback;

-- 12. Moderation records outlive the 30-day erase in moderation_archive and go
-- 1 year after the account closed (Leo section 0.5).
do $$
begin
  if has_table_privilege('authenticated', 'public.moderation_archive', 'select')
     or has_table_privilege('anon', 'public.moderation_archive', 'select')
     or has_function_privilege('authenticated', 'public.purge_closed_moderation_records()', 'execute')
     or not has_function_privilege('authenticated', 'public.list_moderation_archive(uuid)', 'execute')
     or (select value from public.hub_settings where key = 'moderation_record_retention_after_close_days') <> '365'::jsonb then
    raise exception 'moderation archive rights or setting are wrong';
  end if;
end $$;
begin;
insert into auth.users (id, email, raw_user_meta_data) values
  ('5d000000-0000-4000-8000-00000000000a', 'mod-a@example.com', '{"name":"A","accepted_terms":true,"birth_month":1,"birth_year":1990}'),
  ('5d000000-0000-4000-8000-00000000000b', 'mod-b@example.com', '{"name":"B","accepted_terms":true,"birth_month":1,"birth_year":1990}');
insert into public.file_posts (id, author_id, title, description, section, media_type, authorship) values
  ('5d000000-0000-4000-8000-0000000000e1', '5d000000-0000-4000-8000-00000000000a', 'T1', 'D', 'art', 'image', 'original');
insert into public.item_notices (item_kind, item_id, body, tier) values ('file', '5d000000-0000-4000-8000-0000000000e1', 'A notice', 'creator');
insert into public.warnings (user_id, item_kind, reason_code, level) values
  ('5d000000-0000-4000-8000-00000000000a', 'file', (select code from public.moderation_reasons limit 1), 'yellow');
insert into public.restrictions (user_id, ends_at) values ('5d000000-0000-4000-8000-00000000000a', now() + interval '3 days');
insert into public.appeals (user_id, kind, message) values ('5d000000-0000-4000-8000-00000000000a', 'other', 'Please look at this again.');
insert into public.reports (target_type, target_id, reason, reported_by) values
  ('user', '5d000000-0000-4000-8000-00000000000a', 'scam', '5d000000-0000-4000-8000-00000000000b'),
  ('user', '5d000000-0000-4000-8000-00000000000b', 'other', '5d000000-0000-4000-8000-00000000000a');
select private.log_activity(null, 'warn', 'user', '5d000000-0000-4000-8000-00000000000a', '5d000000-0000-4000-8000-00000000000a', null, '{}'::jsonb);
update public.profiles set account_status = 'deleted', account_status_changed_at = now() - interval '40 days'
 where id = '5d000000-0000-4000-8000-00000000000a';
do $$
declare r jsonb;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  r := public.purge_expired(30);
  if exists (select 1 from public.profiles where id = '5d000000-0000-4000-8000-00000000000a') then
    raise exception 'the 30-day erase did not run: %', r;
  end if;
  -- Live tables behave as before: the erased account's rows are gone from them.
  if exists (select 1 from public.warnings where user_id = '5d000000-0000-4000-8000-00000000000a')
     or exists (select 1 from public.appeals where user_id = '5d000000-0000-4000-8000-00000000000a')
     or exists (select 1 from public.item_notices where item_id = '5d000000-0000-4000-8000-0000000000e1') then
    raise exception 'the erase left rows in the live tables';
  end if;
  if (select count(distinct source) from public.moderation_archive
       where subject_user_id = '5d000000-0000-4000-8000-00000000000a' and account_closed_at = now() - interval '40 days') <> 6
     or not exists (select 1 from public.moderation_archive where source = 'reports'
                      and record ->> 'reported_by' = '5d000000-0000-4000-8000-00000000000a') then
    raise exception 'the archive is missing a kind of record or the closing day: %',
      (select jsonb_agg(jsonb_build_object('s', source, 'c', account_closed_at)) from public.moderation_archive
        where subject_user_id = '5d000000-0000-4000-8000-00000000000a');
  end if;
  r := public.purge_closed_moderation_records();
  if not exists (select 1 from public.moderation_archive where subject_user_id = '5d000000-0000-4000-8000-00000000000a') then
    raise exception 'archived records went before their year: %', r;
  end if;
  perform set_config('request.jwt.claims', '', true);
  begin
    update public.moderation_archive set record = '{}'::jsonb where subject_user_id = '5d000000-0000-4000-8000-00000000000a';
    raise exception 'an archived record could be changed';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.moderation_archive;
    raise exception 'an archived record could be deleted outside the purge';
  exception when insufficient_privilege then null;
  end;
  alter table public.moderation_archive disable trigger moderation_archive_guard;
  update public.moderation_archive set account_closed_at = now() - interval '400 days' where subject_user_id = '5d000000-0000-4000-8000-00000000000a';
  alter table public.moderation_archive enable trigger moderation_archive_guard;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  r := public.purge_closed_moderation_records();
  if exists (select 1 from public.moderation_archive where subject_user_id = '5d000000-0000-4000-8000-00000000000a')
     or not exists (select 1 from public.moderation_archive where subject_user_id = '5d000000-0000-4000-8000-00000000000b') then
    raise exception 'the moderation purge removed the wrong rows: %', r;
  end if;
  perform set_config('request.jwt.claims', '', true);
  raise notice 'ok: moderation records are archived at the erase and purged 1 year after closing';
end $$;
rollback;

-- 13. Policy item 4: clearly baseless notices (warning, then suspension) and
-- erasing notice senders' details 1 year after our decision.
do $$
begin
  if has_table_privilege('anon', 'public.notifier_misuse_records', 'select')
     or has_column_privilege('authenticated', 'public.notifier_misuse_records', 'sender_email_hash', 'select')
     or has_column_privilege('authenticated', 'public.notifier_misuse_records', 'staff_note', 'select')
     or has_table_privilege('authenticated', 'public.notifier_misuse_records', 'insert')
     or has_function_privilege('authenticated', 'public.record_baseless_notice(uuid, uuid, text, text, text, uuid, text)', 'execute')
     or has_function_privilege('authenticated', 'public.notice_sender_status(text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.purge_notice_sender_records()', 'execute')
     or not has_function_privilege('authenticated', 'public.list_notifier_misuse()', 'execute')
     or (select count(*) from public.hub_settings where key in ('baseless_notice_suspension_days',
           'baseless_notice_record_retention_days', 'notice_sender_record_retention_days')) <> 3
     or (select value from public.hub_settings where key = 'baseless_notice_suspension_days') <> '90'::jsonb then
    raise exception 'notifier misuse rights or settings are wrong';
  end if;
end $$;
begin;
insert into auth.users (id, email, raw_user_meta_data) values
  ('5e000000-0000-4000-8000-00000000000a', 'bn-a@example.com', '{"name":"A","accepted_terms":true,"birth_month":1,"birth_year":1990}'),
  ('5e000000-0000-4000-8000-00000000000b', 'bn-b@example.com', '{"name":"B","accepted_terms":true,"birth_month":1,"birth_year":1990}'),
  ('5e000000-0000-4000-8000-00000000000c', 'bn-c@example.com', '{"name":"C","accepted_terms":true,"birth_month":1,"birth_year":1990}');
insert into public.user_roles (user_id, role) values ('5e000000-0000-4000-8000-00000000000c', 'creator');
insert into public.file_posts (id, author_id, title, description, section, media_type, authorship) values
  ('5e000000-0000-4000-8000-0000000000e1', '5e000000-0000-4000-8000-00000000000a', 'T1', 'D', 'art', 'image', 'original');
insert into public.takedown_notices (id, claimant_name, claimant_email, original_work, infringing_url, target_type, target_id, good_faith, accuracy_statement, signature) values
  ('5e000000-0000-4000-8000-0000000000f1', 'Bad Sender', 'bad@example.com', 'A test work for the check', 'https://example.com/1', 'file', '5e000000-0000-4000-8000-0000000000e1', true, true, 'Bad'),
  ('5e000000-0000-4000-8000-0000000000f2', 'Bad Sender', 'bad@example.com', 'A test work for the check', 'https://example.com/2', 'file', '5e000000-0000-4000-8000-0000000000e1', true, true, 'Bad'),
  ('5e000000-0000-4000-8000-0000000000f3', 'Old Sender', 'old@example.com', 'A test work for the check', 'https://example.com/3', null, null, true, true, 'Old'),
  ('5e000000-0000-4000-8000-0000000000f4', 'Fine Sender', 'fine@example.com', 'A test work for the check', 'https://example.com/4', 'file', '5e000000-0000-4000-8000-0000000000e1', true, true, 'Fine');
insert into public.reports (target_type, target_id, reason, reported_by, details, takedown_id) values
  ('file', '5e000000-0000-4000-8000-0000000000e1', 'copyright', '5e000000-0000-4000-8000-00000000000b',
   'Formal copyright notice from Old Sender.', '5e000000-0000-4000-8000-0000000000f3');
do $$
declare r jsonb; h constant text := repeat('a', 64); c constant uuid := '5e000000-0000-4000-8000-00000000000c';
begin
  begin
    perform public.record_baseless_notice(c, '5e000000-0000-4000-8000-0000000000f1', 'harassment', h, 'hmac-sha256-v1', null, null);
    raise exception 'record_baseless_notice ran without the service role';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  begin
    perform public.record_baseless_notice('5e000000-0000-4000-8000-00000000000b', '5e000000-0000-4000-8000-0000000000f1', 'harassment', h, 'hmac-sha256-v1', null, null);
    raise exception 'a non-Creator could mark a notice baseless';
  exception when insufficient_privilege then null;
  end;
  if (public.notice_sender_status(h, 'hmac-sha256-v1') ->> 'suspended')::boolean then raise exception 'suspended with no record'; end if;
  r := public.record_baseless_notice(c, '5e000000-0000-4000-8000-0000000000f1', 'own_or_allowed_material', h, 'hmac-sha256-v1',
         '5e000000-0000-4000-8000-00000000000b', 'staff only');
  if r ->> 'action' <> 'warning'
     or (select status from public.takedown_notices where id = '5e000000-0000-4000-8000-0000000000f1') <> 'rejected'
     or (public.notice_sender_status(h, 'hmac-sha256-v1') ->> 'suspended')::boolean then
    raise exception 'the first baseless notice was not a warning (or the notice stayed open): %', r;
  end if;
  begin
    perform public.record_baseless_notice(c, '5e000000-0000-4000-8000-0000000000f1', 'other', h, 'hmac-sha256-v1', null, null);
    raise exception 'one notice was marked baseless twice';
  exception when unique_violation then null;
  end;
  r := public.record_baseless_notice(c, '5e000000-0000-4000-8000-0000000000f2', 'repeated_rejected_claim', h, 'hmac-sha256-v1', null, null);
  if r ->> 'action' <> 'suspension' or (r ->> 'suspended_until')::timestamptz not between now() + interval '89 days' and now() + interval '91 days'
     or not (public.notice_sender_status(h, 'hmac-sha256-v1') ->> 'suspended')::boolean then
    raise exception 'the second baseless notice did not suspend the sender: %', r;
  end if;
  perform public.set_takedown_decision(c, '5e000000-0000-4000-8000-0000000000f4', 'removed', null);
  begin
    perform public.record_baseless_notice(c, '5e000000-0000-4000-8000-0000000000f4', 'other', repeat('b', 64), 'hmac-sha256-v1', null, null);
    raise exception 'a notice we acted on was marked baseless';
  exception when invalid_parameter_value then null;
  end;
  perform public.lift_notifier_suspension(c, (r ->> 'id')::uuid);
  if (public.notice_sender_status(h, 'hmac-sha256-v1') ->> 'suspended')::boolean then raise exception 'lifting did not end the suspension'; end if;
  perform set_config('request.jwt.claims', '', true);
  begin
    update public.notifier_misuse_records set reason = 'other';
    raise exception 'a misuse record could be edited';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok: baseless notices give a warning, then a suspension; server-only, Creator-only, no edits';
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"5e000000-0000-4000-8000-00000000000b"}', true);
do $$ begin
  if (select count(*) from (select id, action from public.notifier_misuse_records) x) <> 1 then raise exception 'a member does not see their own notifier record'; end if;
  begin
    perform public.list_notifier_misuse();
    raise exception 'a member could list notifier records';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
-- A year after our decision the records go and the sender's details are erased.
select set_config('request.jwt.claims', '', true);
update public.takedown_notices set status = 'rejected' where id = '5e000000-0000-4000-8000-0000000000f3';
insert into public.takedown_notice_decisions (notice_id, decision, decided_at) values ('5e000000-0000-4000-8000-0000000000f3', 'rejected', now() - interval '400 days');
insert into public.notifier_misuse_records (sender_email_hash, hash_method, notice_id, reason, action, decided_at)
values (repeat('c', 64), 'hmac-sha256-v1', '5e000000-0000-4000-8000-0000000000f3', 'other', 'warning', now() - interval '400 days');
do $$
declare r jsonb;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  r := public.purge_notice_sender_records();
  if exists (select 1 from public.notifier_misuse_records where notice_id = '5e000000-0000-4000-8000-0000000000f3')
     or (select count(*) from public.notifier_misuse_records where sender_email_hash = repeat('a', 64)) <> 2
     or (select claimant_email from public.takedown_notices where id = '5e000000-0000-4000-8000-0000000000f3') <> '[erased]'
     or (select claimant_email from public.takedown_notices where id = '5e000000-0000-4000-8000-0000000000f1') <> 'bad@example.com'
     or exists (select 1 from public.reports where takedown_id = '5e000000-0000-4000-8000-0000000000f3' and details ilike '%Old Sender%') then
    raise exception 'the notice-sender purge did the wrong thing: %', r;
  end if;
  perform set_config('request.jwt.claims', '', true);
  raise notice 'ok: notice-sender details and misuse records go 1 year after our decision';
end $$;
rollback;

-- 14. Sign-up age screen (migration 26): birth month and year, minimum age 13.
do $$
begin
  if has_function_privilege('anon', 'public.minimum_signup_age()', 'execute')
     or has_function_privilege('authenticated', 'public.minimum_signup_age()', 'execute')
     or (select value from public.hub_settings where key = 'minimum_signup_age') <> '13'::jsonb then
    raise exception 'minimum_signup_age rights or setting are wrong';
  end if;
end $$;
begin;
do $$
declare
  v_now integer := extract(year from now() at time zone 'utc')::integer * 12 + extract(month from now() at time zone 'utc')::integer;
  v_edge integer := v_now - 13 * 12;            -- born this month, 13 years ago: old enough
  v_late integer := v_now - 13 * 12 + 1;        -- one month later: not yet
begin
  begin
    insert into auth.users (id, email, raw_user_meta_data) values
      ('5f000000-0000-4000-8000-000000000001', 'oldform@example.com', '{"name":"T","accepted_terms":true,"age_attested_min":18}');
    raise exception 'a sign-up without a birth month and year was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    insert into auth.users (id, email, raw_user_meta_data) values
      ('5f000000-0000-4000-8000-000000000002', 'late@example.com',
       jsonb_build_object('name','T','accepted_terms',true,'birth_month',(v_late - 1) % 12 + 1,'birth_year',(v_late - 1) / 12));
    raise exception 'an under-13 sign-up was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    insert into auth.users (id, email, raw_user_meta_data) values
      ('5f000000-0000-4000-8000-000000000003', 'future@example.com',
       jsonb_build_object('name','T','accepted_terms',true,'birth_month',12,'birth_year',extract(year from now())::integer + 1));
    raise exception 'a future birth date was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data) values
      ('5f000000-0000-4000-8000-000000000004', 'fake@example.com', '{"name":"T"}', '{"aoe_created_by_server":"yes"}');
    raise exception 'a sign-up without a birth date was accepted with a wrong server mark';
  exception when invalid_parameter_value then null;
  end;
  insert into auth.users (id, email, raw_user_meta_data) values
    ('5f000000-0000-4000-8000-000000000005', 'edge@example.com',
     jsonb_build_object('name','T','accepted_terms',true,'birth_month',(v_edge - 1) % 12 + 1,'birth_year',(v_edge - 1) / 12));
  insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data) values
    ('5f000000-0000-4000-8000-000000000006', 'system@example.com', '{"name":"AOEhub"}', '{"aoe_created_by_server":true}');
  if (select age_attested_min from public.profiles where id = '5f000000-0000-4000-8000-000000000005') <> 13
     or (select age_attested_at from public.profiles where id = '5f000000-0000-4000-8000-000000000005') is null
     or not exists (select 1 from public.profiles where id = '5f000000-0000-4000-8000-000000000006') then
    raise exception 'a 13th-birthday-month or server-created account was not created properly';
  end if;
  if (select (raw_user_meta_data ? 'birth_month') or (raw_user_meta_data ? 'birth_year')
        from auth.users where id = '5f000000-0000-4000-8000-000000000005') then
    raise exception 'birth month and year were left in sign-up metadata';
  end if;
  update public.hub_settings set value = '5' where key = 'minimum_signup_age';
  if private.int_setting('minimum_signup_age', 13, 13, 120) <> 13 then raise exception 'the minimum age can be set under 13'; end if;
  update public.hub_settings set value = '21' where key = 'minimum_signup_age';
  begin
    insert into auth.users (id, email, raw_user_meta_data) values
      ('5f000000-0000-4000-8000-000000000007', 'age13@example.com',
       jsonb_build_object('name','T','accepted_terms',true,'birth_month',(v_edge - 1) % 12 + 1,'birth_year',(v_edge - 1) / 12));
    raise exception 'the minimum_signup_age setting is ignored';
  exception when invalid_parameter_value then null;
  end;
  raise notice 'ok: sign-ups need a valid birth month and year at the minimum age (setting, floor 13); server-created accounts are exempt';
end $$;
rollback;

-- 15. Policy item 9: Canadian notice and notice (forwarding + identifying records).
do $$
begin
  if has_table_privilege('anon', 'public.canadian_notice_records', 'select')
     or has_function_privilege('authenticated', 'public.start_canadian_forwarding(uuid, uuid, boolean, text)', 'execute')
     or has_function_privilege('authenticated', 'public.purge_canadian_notice_records()', 'execute')
     or (select value from public.hub_settings where key = 'canadian_notice_retention_months') <> '12'::jsonb
     or (select value from public.hub_settings where key = 'canadian_notice_suit_retention_months') <> '12'::jsonb
     or exists (select 1 from pg_constraint where contype = 'f' and conrelid = 'public.canadian_notice_records'::regclass) then
    raise exception 'canadian notice rights, settings or foreign keys are wrong';
  end if;
end $$;
begin;
insert into auth.users (id, email, raw_user_meta_data) values
  ('5d900000-0000-4000-8000-00000000000a', 'ca-member@example.com', '{"name":"A","accepted_terms":true,"birth_month":1,"birth_year":1990}'),
  ('5d900000-0000-4000-8000-00000000000b', 'ca-other@example.com', '{"name":"B","accepted_terms":true,"birth_month":1,"birth_year":1990}'),
  ('5d900000-0000-4000-8000-00000000000c', 'ca-creator@example.com', '{"name":"C","accepted_terms":true,"birth_month":1,"birth_year":1990}');
insert into public.user_roles (user_id, role) values ('5d900000-0000-4000-8000-00000000000c', 'creator');
insert into public.file_posts (id, author_id, title, description, section, media_type, authorship) values
  ('5d900000-0000-4000-8000-0000000000e1', '5d900000-0000-4000-8000-00000000000a', 'T1', 'D', 'art', 'image', 'original');
insert into public.takedown_notices (id, created_at, claimant_name, claimant_email, original_work, infringing_url, target_type, target_id, good_faith, accuracy_statement, signature) values
  ('5d900000-0000-4000-8000-0000000000f1', now(), 'Ca Claimant', 'ca-claim@example.com', 'A Canadian test work', 'https://example.com/ca1', 'file', '5d900000-0000-4000-8000-0000000000e1', true, true, 'Ca'),
  ('5d900000-0000-4000-8000-0000000000f2', now() - interval '7 months', 'Ca Claimant', 'ca-claim@example.com', 'A Canadian test work', 'https://example.com/ca2', 'file', '5d900000-0000-4000-8000-0000000000e1', true, true, 'Ca'),
  ('5d900000-0000-4000-8000-0000000000f3', now() - interval '13 months', 'Ca Claimant', 'ca-claim@example.com', 'A Canadian test work', 'https://example.com/ca3', 'file', '5d900000-0000-4000-8000-0000000000e1', true, true, 'Ca'),
  ('5d900000-0000-4000-8000-0000000000f4', now() - interval '12 months' - interval '1 day', 'Ca Claimant', 'ca-claim@example.com', 'A Canadian test work', 'https://example.com/ca4', 'file', '5d900000-0000-4000-8000-0000000000e1', true, true, 'Ca'),
  ('5d900000-0000-4000-8000-0000000000f5', now() - interval '12 months' + interval '1 day', 'Ca Claimant', 'ca-claim@example.com', 'A Canadian test work', 'https://example.com/ca5', 'file', '5d900000-0000-4000-8000-0000000000e1', true, true, 'Ca');
do $$
declare
  v_c uuid := '5d900000-0000-4000-8000-00000000000c';
  v_r1 uuid; v_r2 uuid; v_r3 uuid; j jsonb; t timestamptz; n integer;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  begin
    perform public.start_canadian_forwarding(v_c, '5d900000-0000-4000-8000-0000000000f1', false, null);
    raise exception 'a notice with a demand could be forwarded';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.start_canadian_forwarding('5d900000-0000-4000-8000-00000000000b', '5d900000-0000-4000-8000-0000000000f1', true, null);
    raise exception 'a non-Creator started forwarding';
  exception when insufficient_privilege then null;
  end;
  v_r1 := public.start_canadian_forwarding(v_c, '5d900000-0000-4000-8000-0000000000f1', true, 'test');
  begin
    perform public.start_canadian_forwarding(v_c, '5d900000-0000-4000-8000-0000000000f1', true, null);
    raise exception 'the same notice was started twice';
  exception when invalid_parameter_value then null;
  end;
  if (select user_id from public.canadian_notice_records where id = v_r1) <> '5d900000-0000-4000-8000-00000000000a'
     or (select retain_until from public.canadian_notice_records where id = v_r1)
        <> (select created_at + interval '12 months' from public.takedown_notices where id = '5d900000-0000-4000-8000-0000000000f1') then
    raise exception 'the record has the wrong member or period';
  end if;
  j := public.canadian_notice_for_forwarding(v_c, v_r1);
  if j ->> 'uploader_email' <> 'ca-member@example.com' or j ->> 'claimant_name' <> 'Ca Claimant' then raise exception 'forwarding data wrong: %', j; end if;
  begin
    perform public.mark_canadian_claimant_told(v_c, v_r1);
    raise exception 'the sender was marked told before forwarding';
  exception when invalid_parameter_value then null;
  end;
  perform public.mark_canadian_notice_forwarded(v_c, v_r1, j ->> 'uploader_email');
  begin
    perform public.mark_canadian_notice_forwarded(v_c, v_r1, 'x@example.com');
    raise exception 'a record was forwarded twice';
  exception when invalid_parameter_value then null;
  end;
  perform public.mark_canadian_claimant_told(v_c, v_r1);
  t := public.report_canadian_notice_suit(v_c, v_r1);
  if t <> (select created_at + interval '12 months' from public.takedown_notices where id = '5d900000-0000-4000-8000-0000000000f1') then
    raise exception 'a court action did not keep the record 12 months from receipt';
  end if;
  -- A court action reported after the first 6 months does not extend the period.
  v_r2 := public.start_canadian_forwarding(v_c, '5d900000-0000-4000-8000-0000000000f2', true, null);
  begin
    perform public.report_canadian_notice_suit(v_c, v_r2);
    raise exception 'a late court action extended the record';
  exception when invalid_parameter_value then null;
  end;
  n := public.canadian_notice_reminders();
  if n < 1 or (select reminded_at from public.canadian_notice_records where id = v_r2) is null then raise exception 'no forwarding reminder'; end if;
  perform public.mark_canadian_notice_not_forwarded(v_c, v_r2, 'The account no longer exists.');
  -- Settings can't go under the legal minimum.
  update public.hub_settings set value = '1' where key = 'canadian_notice_retention_months';
  if private.canadian_retain_until(now(), false) < now() + interval '6 months' then raise exception 'the period can be set under 6 months'; end if;
  update public.hub_settings set value = '12' where key = 'canadian_notice_retention_months';
  -- The record can't be edited back or deleted by hand.
  begin
    update public.canadian_notice_records set retain_until = now() where id = v_r1;
    raise exception 'the period could be shortened';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.canadian_notice_records where id = v_r1;
    raise exception 'a record could be deleted by hand';
  exception when insufficient_privilege then null;
  end;
  v_r3 := public.start_canadian_forwarding(v_c, '5d900000-0000-4000-8000-0000000000f3', true, null);
  -- Fake time: two notices forwarded (with the email kept as proof) just over and just under 12 months ago.
  v_r1 := public.start_canadian_forwarding(v_c, '5d900000-0000-4000-8000-0000000000f4', true, null);
  perform public.mark_canadian_notice_forwarded(v_c, v_r1, 'ca-member@example.com');
  v_r1 := public.start_canadian_forwarding(v_c, '5d900000-0000-4000-8000-0000000000f5', true, null);
  perform public.mark_canadian_notice_forwarded(v_c, v_r1, 'ca-member@example.com');
  perform set_config('request.jwt.claims', '', true);
end $$;
-- The member's account is erased: the identifying record stays.
update public.profiles set account_status = 'deleted', account_status_changed_at = now() - interval '40 days'
 where id = '5d900000-0000-4000-8000-00000000000a';
delete from auth.users where id = '5d900000-0000-4000-8000-00000000000a';
do $$
declare n integer;
begin
  if (select uploader_email from public.canadian_notice_records where notice_id = '5d900000-0000-4000-8000-0000000000f1') is distinct from 'ca-member@example.com' then
    raise exception 'the account erase removed the Canadian identifying record';
  end if;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  n := public.purge_canadian_notice_records();
  -- 12 months by default (Carita 5:15 PM): f3 (13 months) and f4 (12 months + 1 day) go, with
  -- the email; f1 (court action), f2 (7 months) and f5 (1 day short of 12 months) stay.
  if n <> 2 or exists (select 1 from public.canadian_notice_records where notice_id in ('5d900000-0000-4000-8000-0000000000f3', '5d900000-0000-4000-8000-0000000000f4'))
     or (select count(*) from public.canadian_notice_records where notice_id in ('5d900000-0000-4000-8000-0000000000f1',
           '5d900000-0000-4000-8000-0000000000f2', '5d900000-0000-4000-8000-0000000000f5')) <> 3
     or (select count(*) from public.canadian_notice_records where uploader_email = 'ca-member@example.com') <> 2 then
    raise exception 'the Canadian purge removed the wrong records (%)', n;
  end if;
  perform set_config('request.jwt.claims', '', true);
  raise notice 'ok: Canadian notices are forwarded, kept 12 months from receipt (survive the erase), then purged with the email';
end $$;
rollback;

-- 16. Policy item 10: erasure tombstones, re-applied by hand after a restore.
do $$
begin
  if has_table_privilege('service_role', 'public.erasure_tombstones', 'select')
     or has_table_privilege('authenticated', 'public.erasure_tombstones', 'select')
     or has_function_privilege('service_role', 'private.reapply_erasures(timestamptz, boolean)', 'execute')
     or has_function_privilege('service_role', 'private.import_erasure_tombstones(jsonb)', 'execute')
     or not has_function_privilege('service_role', 'public.purge_erasure_tombstones()', 'execute')
     or (select value from public.hub_settings where key = 'erasure_tombstone_retention_days') <> '365'::jsonb then
    raise exception 'tombstone rights or settings are wrong';
  end if;
end $$;
begin;
insert into auth.users (id, email, raw_user_meta_data) values
  ('5da00000-0000-4000-8000-00000000000a', 'tomb-a@example.com', '{"name":"A","accepted_terms":true,"birth_month":1,"birth_year":1990}'),
  ('5da00000-0000-4000-8000-00000000000b', 'tomb-b@example.com', '{"name":"B","accepted_terms":true,"birth_month":1,"birth_year":1990}');
insert into public.file_posts (id, author_id, title, description, section, media_type, authorship) values
  ('5da00000-0000-4000-8000-0000000000e1', '5da00000-0000-4000-8000-00000000000b', 'T1', 'D', 'art', 'image', 'original'),
  ('5da00000-0000-4000-8000-0000000000e2', '5da00000-0000-4000-8000-00000000000b', 'T2', 'D', 'art', 'image', 'original');
-- "The backup is taken now."
create temp table tomb_backup as select now() - interval '1 second' as taken_at;
do $$
declare v_backup timestamptz := (select taken_at from tomb_backup); j jsonb; n integer; r record;
begin
  -- After the backup: A is erased, B closes the account, B trashes one item, then takes another out of the trash.
  delete from auth.users where id = '5da00000-0000-4000-8000-00000000000a';
  update public.profiles set account_status = 'deleted', account_status_changed_at = now() where id = '5da00000-0000-4000-8000-00000000000b';
  update public.file_posts set deleted_at = now() where id in ('5da00000-0000-4000-8000-0000000000e1', '5da00000-0000-4000-8000-0000000000e2');
  update public.file_posts set deleted_at = null where id = '5da00000-0000-4000-8000-0000000000e2';
  if not exists (select 1 from public.erasure_tombstones where action = 'deleted' and table_name = 'profiles' and row_key = '{"id":"5da00000-0000-4000-8000-00000000000a"}')
     or not exists (select 1 from public.erasure_tombstones where action = 'account_closed' and row_key = '{"id":"5da00000-0000-4000-8000-00000000000b"}')
     or not exists (select 1 from public.erasure_tombstones where action = 'trashed' and row_key = '{"id":"5da00000-0000-4000-8000-0000000000e1"}')
     or exists (select 1 from public.erasure_tombstones where action = 'trashed' and row_key = '{"id":"5da00000-0000-4000-8000-0000000000e2"}') then
    raise exception 'tombstones were not written (or not removed on undo)';
  end if;
  if exists (select 1 from public.erasure_tombstones where row_key::text ~* '@|tomb-') then raise exception 'a tombstone holds personal data'; end if;
  begin
    delete from public.erasure_tombstones;
    raise exception 'tombstones could be deleted by hand';
  exception when insufficient_privilege then null;
  end;
  -- Before the restore: save the tombstones written since the backup.
  j := private.export_erasure_tombstones(v_backup);
  -- "Restore": the old rows come back and the newer tombstones are gone.
  perform set_config('app.tombstone_purge_ok', 'on', true);
  delete from public.erasure_tombstones where erased_at >= v_backup;
  perform set_config('app.tombstone_purge_ok', 'off', true);
  insert into auth.users (id, email, raw_user_meta_data) values
    ('5da00000-0000-4000-8000-00000000000a', 'tomb-a@example.com', '{"name":"A","accepted_terms":true,"birth_month":1,"birth_year":1990}');
  update public.profiles set account_status = 'active' where id = '5da00000-0000-4000-8000-00000000000b';
  update public.file_posts set deleted_at = null where id = '5da00000-0000-4000-8000-0000000000e1';
  -- After the restore: import, try it out, then apply.
  n := private.import_erasure_tombstones(j);
  if n < 3 then raise exception 'import brought back % tombstones', n; end if;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  begin
    perform private.reapply_erasures(v_backup, false);
    raise exception 'the server could re-apply erasures';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', '', true);
  select sum(rows_changed) into n from private.reapply_erasures(v_backup, true);
  if n < 3 or not exists (select 1 from auth.users where id = '5da00000-0000-4000-8000-00000000000a') then
    raise exception 'the dry run changed something or found nothing (%)', n;
  end if;
  perform private.reapply_erasures(v_backup, false);
  if exists (select 1 from auth.users where id = '5da00000-0000-4000-8000-00000000000a')
     or (select account_status from public.profiles where id = '5da00000-0000-4000-8000-00000000000b') <> 'deleted'
     or (select deleted_at from public.file_posts where id = '5da00000-0000-4000-8000-0000000000e1') is null
     or (select deleted_at from public.file_posts where id = '5da00000-0000-4000-8000-0000000000e2') is not null then
    raise exception 'the erasures were not applied again';
  end if;
  -- Running it again changes nothing.
  select sum(rows_changed) into n from private.reapply_erasures(v_backup, false);
  if n <> 0 then raise exception 'a second run changed % rows', n; end if;
  -- Tombstones go by themselves after their time.
  perform set_config('app.tombstone_write_ok', 'on', true);
  update public.erasure_tombstones set keep_until = now() - interval '1 day' where row_key = '{"id":"5da00000-0000-4000-8000-0000000000e1"}';
  perform set_config('app.tombstone_write_ok', 'off', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  n := public.purge_erasure_tombstones();
  perform set_config('request.jwt.claims', '', true);
  if n <> 1 then raise exception 'the tombstone purge removed % rows', n; end if;
  raise notice 'ok: erasures leave id-only tombstones that a person re-applies after a restore; they expire after a year';
end $$;
rollback;

-- 17. Every time-limited penalty or hold ends by itself (Carita 5:04 PM). Time is
-- faked by writing past dates; nothing manual and no daily job runs before the checks.
begin;
insert into auth.users (id, email, raw_user_meta_data) values
  ('5db00000-0000-4000-8000-00000000000a', 'time-a@example.com', '{"name":"A","accepted_terms":true,"birth_month":1,"birth_year":1990}'),
  ('5db00000-0000-4000-8000-00000000000b', 'time-b@example.com', '{"name":"B","accepted_terms":true,"birth_month":1,"birth_year":1990}'),
  ('5db00000-0000-4000-8000-00000000000c', 'time-c@example.com', '{"name":"C","accepted_terms":true,"birth_month":1,"birth_year":1990}');
insert into public.user_roles (user_id, role) values ('5db00000-0000-4000-8000-00000000000c', 'creator');
do $$
declare
  a uuid := '5db00000-0000-4000-8000-00000000000a';
  b uuid := '5db00000-0000-4000-8000-00000000000b';
  h1 text := repeat('1', 64); h2 text := repeat('2', 64); h3 text := repeat('3', 64); h4 text := repeat('4', 64);
  j jsonb; n integer;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  -- Baseless-notice suspension (90 days): ended yesterday -> not suspended; ends tomorrow -> suspended.
  insert into public.notifier_misuse_records (sender_email_hash, hash_method, notice_id, reason, action, decided_at, suspended_until) values
    (h1, 'hmac-sha256-v1', gen_random_uuid(), 'other', 'warning', now() - interval '200 days', null),
    (h1, 'hmac-sha256-v1', gen_random_uuid(), 'other', 'suspension', now() - interval '91 days', now() - interval '1 day'),
    (h2, 'hmac-sha256-v1', gen_random_uuid(), 'other', 'suspension', now() - interval '89 days', now() + interval '1 day');
  if (public.notice_sender_status(h1, 'hmac-sha256-v1') ->> 'suspended')::boolean
     or not (public.notice_sender_status(h2, 'hmac-sha256-v1') ->> 'suspended')::boolean then
    raise exception 'a baseless-notice suspension did not end by itself';
  end if;
  -- Strikes: 3 strikes older than the 12-month window no longer count; 3 recent ones do.
  insert into public.copyright_strikes (user_id, created_at) select a, now() - interval '400 days' from generate_series(1, 3);
  insert into public.copyright_strikes (user_id, created_at) select b, now() - interval '10 days' from generate_series(1, 3);
  if private.active_strike_count(a) <> 0 or private.active_strike_count(b) <> 3 then raise exception 'strikes did not expire by themselves'; end if;
  -- Ban hash: no end date given -> ends 365 days after closing; an end date in the past -> ended.
  insert into public.account_ban_hashes (email_hash, hash_method, reason, closed_at, ban_ends_at) values
    (h1, 'hmac-sha256-v1', 'repeat_infringer', now() - interval '366 days', null),
    (h2, 'hmac-sha256-v1', 'repeat_infringer', now() - interval '10 days', null),
    (h3, 'hmac-sha256-v1', 'repeat_infringer', now() - interval '10 days', now() - interval '1 day'),
    (h4, 'hmac-sha256-v1', 'repeat_infringer', now() - interval '10 days', now() + interval '1 day');
  if public.is_email_banned(h1, 'hmac-sha256-v1') or not public.is_email_banned(h2, 'hmac-sha256-v1')
     or public.is_email_banned(h3, 'hmac-sha256-v1') or not public.is_email_banned(h4, 'hmac-sha256-v1') then
    raise exception 'a ban hash did not end by itself';
  end if;
  -- Restrictions (existing feature): end at ends_at.
  insert into public.restrictions (user_id, started_at, ends_at) values (a, now() - interval '8 days', now() - interval '1 day');
  insert into public.restrictions (user_id, started_at, ends_at) values (b, now() - interval '1 day', now() + interval '6 days');
  if private.is_restricted(a) or not private.is_restricted(b) then raise exception 'a restriction did not end by itself'; end if;
  -- Takedown hold (6-month appeal window): a removal 7 months ago is no longer held; 1 month ago is.
  insert into public.content_states (target_type, target_id, state, author_id, changed_at) values
    ('file', '5db00000-0000-4000-8000-0000000000e1', 'removed', a, now() - interval '7 months'),
    ('file', '5db00000-0000-4000-8000-0000000000e2', 'removed', a, now() - interval '1 month');
  if private.takedown_hold_active('file', '5db00000-0000-4000-8000-0000000000e1')
     or not private.takedown_hold_active('file', '5db00000-0000-4000-8000-0000000000e2') then
    raise exception 'the appeal-window hold did not end by itself';
  end if;
  if private.appeal_window_end(now() - interval '7 months') > now() then raise exception 'the appeal window did not close'; end if;
  -- Decisions stay with the Creator, with automatic reminders: the strike limit and an overdue restore.
  insert into public.counter_notices (notice_id, user_id, target_type, target_id, full_name, postal_address, phone, email,
    material_description, good_faith_statement, jurisdiction_consent, accepts_service, signature, restore_earliest_at, restore_latest_at, status)
  values (gen_random_uuid(), b, 'file', gen_random_uuid(), 'B Member', 'Addr 1', '5550101', 'time-b@example.com', 'A counter-notice for the timer test',
    true, true, true, 'B Member', now() - interval '6 days', now() - interval '1 day', 'forwarded');
  j := public.process_takedown_timers();
  if (j ->> 'restore_open')::int < 1 or (j ->> 'restore_last_day')::int < 1 then raise exception 'restore reminders were not sent: %', j; end if;
  j := public.policy_decision_reminders();
  if (j ->> 'strike_limit_reminders')::int < 1 or (j ->> 'restore_overdue_reminders')::int < 1 then raise exception 'decision reminders were not sent: %', j; end if;
  j := public.policy_decision_reminders();
  if (j ->> 'strike_limit_reminders')::int <> 0 or (j ->> 'restore_overdue_reminders')::int <> 0 then raise exception 'reminders were sent twice in a week: %', j; end if;
  if (select account_status from public.profiles where id = b) <> 'active'
     or (select status from public.counter_notices where user_id = b) <> 'forwarded' then
    raise exception 'a decision was taken automatically';
  end if;
  perform set_config('request.jwt.claims', '', true);
  raise notice 'ok: suspensions, strikes, bans, restrictions and holds end by themselves; decisions only get reminders';
end $$;
rollback;

begin;
do $$
begin
  if array_length(public.signup_blocked_countries(), 1) is distinct from 43 then
    raise exception 'default list is not 43 codes';
  end if;
  if not ('FR' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing FR';
  end if;
  if not ('DE' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing DE';
  end if;
  if not ('GB' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing GB';
  end if;
  if not ('IE' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing IE';
  end if;
  if not ('IS' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing IS';
  end if;
  if not ('NO' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing NO';
  end if;
  if not ('IM' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing IM';
  end if;
  if not ('JE' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing JE';
  end if;
  if not ('GG' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing GG';
  end if;
  if not ('CH' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing CH';
  end if;
  if not ('GI' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing GI';
  end if;
  if not ('AX' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing AX';
  end if;
  if not ('GF' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing GF';
  end if;
  if not ('GP' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing GP';
  end if;
  if not ('MQ' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing MQ';
  end if;
  if not ('RE' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing RE';
  end if;
  if not ('YT' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing YT';
  end if;
  if not ('MF' = any(public.signup_blocked_countries())) then
    raise exception 'default list is missing MF';
  end if;
  if ('UK' = any(public.signup_blocked_countries())) then
    raise exception 'default list contains UK (must be GB)';
  end if;
  if ('US' = any(public.signup_blocked_countries())) then
    raise exception 'default list contains US';
  end if;
  if ('CA' = any(public.signup_blocked_countries())) then
    raise exception 'default list contains CA';
  end if;

  update public.hub_settings set value = '["fr"," de ","X","USA","fr",5]'::jsonb where key = 'signup_blocked_countries';
  if public.signup_blocked_countries() is distinct from '{DE,FR}'::text[] then
    raise exception 'messy list did not normalise to {DE,FR}';
  end if;

  insert into public.hub_settings (key, value) values ('signup_blocked_countries', '["AT","BE","BG","HR","CY","CZ","DK","EE","FI","FR","DE","GR","HU","IE","IT","LV","LT","LU","MT","NL","PL","PT","RO","SK","SI","ES","SE","IS","LI","NO","GB"]'::jsonb)
  on conflict (key) do nothing;
  if public.signup_blocked_countries() is distinct from '{DE,FR}'::text[] then
    raise exception 're-running the insert overwrote a changed list';
  end if;

  update public.hub_settings set value = '"FR"'::jsonb where key = 'signup_blocked_countries';
  if public.signup_blocked_countries() is distinct from '{}'::text[] then
    raise exception 'non-array setting did not return an empty array';
  end if;

  insert into public.hub_settings (key, value) values ('signup_blocked_countries', '["AT","BE","BG","HR","CY","CZ","DK","EE","FI","FR","DE","GR","HU","IE","IT","LV","LT","LU","MT","NL","PL","PT","RO","SK","SI","ES","SE","IS","LI","NO","GB"]'::jsonb)
  on conflict (key) do nothing;
  if public.signup_blocked_countries() is distinct from '{}'::text[] then
    raise exception 're-running the insert overwrote a changed list';
  end if;

  if has_function_privilege('anon', 'public.signup_blocked_countries()', 'execute') then
    raise exception 'anon can execute signup_blocked_countries';
  end if;
  if has_function_privilege('authenticated', 'public.signup_blocked_countries()', 'execute') then
    raise exception 'authenticated can execute signup_blocked_countries';
  end if;
  if not has_function_privilege('service_role', 'public.signup_blocked_countries()', 'execute') then
    raise exception 'service_role cannot execute signup_blocked_countries';
  end if;

  raise notice 'ok: signup_blocked_countries tests passed';
end $$;
rollback;

begin;
do $$
begin
  if to_regprocedure('public.copyright_appeal_window_months()') is null then
    raise exception 'copyright_appeal_window_months() does not exist';
  end if;
  delete from public.hub_settings where key = 'appeal_window_months';
  if public.copyright_appeal_window_months() <> 6 then
    raise exception 'expected 6 when the setting is missing';
  end if;
  insert into public.hub_settings (key, value) values ('appeal_window_months', '9'::jsonb) on conflict (key) do update set value = excluded.value;
  if public.copyright_appeal_window_months() <> 9 then
    raise exception 'expected 9 after setting 9';
  end if;
  insert into public.hub_settings (key, value) values ('appeal_window_months', '99'::jsonb) on conflict (key) do update set value = excluded.value;
  if public.copyright_appeal_window_months() <> 24 then
    raise exception 'expected 24 for a stored 99';
  end if;
  insert into public.hub_settings (key, value) values ('appeal_window_months', '2'::jsonb) on conflict (key) do update set value = excluded.value;
  if public.copyright_appeal_window_months() <> 6 then
    raise exception 'expected 6 for a stored 2';
  end if;
  if has_function_privilege('anon', 'public.copyright_appeal_window_months()', 'execute') then
    raise exception 'anon can execute copyright_appeal_window_months()';
  end if;
  if not has_function_privilege('authenticated', 'public.copyright_appeal_window_months()', 'execute') then
    raise exception 'authenticated cannot execute copyright_appeal_window_months()';
  end if;
  raise notice 'ok: appeal window checks passed';
end $$;
rollback;


-- 18. AOE-SIGNUP-01: a sign-up without accepted_terms as true (boolean or the
--     exact string "true") is refused; missing, false, 1 and "True" do not pass.
--     Server-created accounts still skip the check. The normal form value works.
begin;
do $$
begin
  begin
    insert into auth.users (id, email, raw_user_meta_data) values
      ('5f100000-0000-4000-8000-000000000001', 'noterms@example.com', '{"name":"T","birth_month":1,"birth_year":1990}');
    raise exception 'a sign-up without accepted_terms was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    insert into auth.users (id, email, raw_user_meta_data) values
      ('5f100000-0000-4000-8000-000000000002', 'termsfalse@example.com', '{"name":"T","accepted_terms":false,"birth_month":1,"birth_year":1990}');
    raise exception 'a sign-up with accepted_terms false was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    insert into auth.users (id, email, raw_user_meta_data) values
      ('5f100000-0000-4000-8000-000000000003', 'terms1@example.com', '{"name":"T","accepted_terms":1,"birth_month":1,"birth_year":1990}');
    raise exception 'a sign-up with accepted_terms 1 was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    insert into auth.users (id, email, raw_user_meta_data) values
      ('5f100000-0000-4000-8000-000000000004', 'termstruecase@example.com', '{"name":"T","accepted_terms":"True","birth_month":1,"birth_year":1990}');
    raise exception 'a sign-up with accepted_terms "True" was accepted';
  exception when invalid_parameter_value then null;
  end;
  insert into auth.users (id, email, raw_user_meta_data) values
    ('5f100000-0000-4000-8000-000000000005', 'termstrue@example.com', '{"name":"T","accepted_terms":true,"birth_month":1,"birth_year":1990}');
  insert into auth.users (id, email, raw_user_meta_data) values
    ('5f100000-0000-4000-8000-000000000006', 'termstruestr@example.com', '{"name":"T","accepted_terms":"true","birth_month":1,"birth_year":1990}');
  insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data) values
    ('5f100000-0000-4000-8000-000000000007', 'terms-system@example.com', '{"name":"AOEhub"}', '{"aoe_created_by_server":true}');
  if not exists (select 1 from public.profiles where id = '5f100000-0000-4000-8000-000000000005')
     or not exists (select 1 from public.profiles where id = '5f100000-0000-4000-8000-000000000006')
     or not exists (select 1 from public.profiles where id = '5f100000-0000-4000-8000-000000000007') then
    raise exception 'a valid or server-created sign-up was not created properly';
  end if;
  if not exists (select 1 from public.consent_records where user_id = '5f100000-0000-4000-8000-000000000005' and method = 'signup')
     or not exists (select 1 from public.consent_records where user_id = '5f100000-0000-4000-8000-000000000006' and method = 'signup') then
    raise exception 'a valid sign-up did not write a consent record';
  end if;
  if exists (select 1 from public.consent_records where user_id = '5f100000-0000-4000-8000-000000000007') then
    raise exception 'a server-created account unexpectedly wrote a consent record';
  end if;
  raise notice 'ok: sign-ups need accepted_terms true (boolean or the string "true"); server-created accounts are exempt';
end $$;
rollback;

\echo ALL HARD CHECKS PASSED
