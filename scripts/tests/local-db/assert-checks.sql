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

-- 8b. The same, with real rows (test data only; everything is rolled back).
begin;
insert into auth.users (id, email, raw_user_meta_data) values
  ('c0000000-0000-4000-8000-00000000000a', 'consent-a@example.com', '{"name":"A","accepted_terms":true,"ui_language":"zh-CN"}'),
  ('c0000000-0000-4000-8000-00000000000b', 'consent-b@example.com', '{"name":"B","accepted_terms":true,"ui_language":"<script>"}');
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
  r := public.purge_closed_consent_records();
  if exists (select 1 from public.consent_records where user_id = 'c0000000-0000-4000-8000-0000000000c1')
     or not exists (select 1 from public.consent_records where user_id = 'c0000000-0000-4000-8000-0000000000c2')
     or not exists (select 1 from public.consent_records where user_id = 'c0000000-0000-4000-8000-00000000000b') then
    raise exception 'the 3-year purge removed the wrong records: %', r;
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

\echo ALL HARD CHECKS PASSED
