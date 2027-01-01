\set ON_ERROR_STOP 1
-- Throwaway local database only. Everything is rolled back.
begin;

insert into auth.users (id, email, raw_user_meta_data)
select ('d0000000-0000-4000-8000-00000000000' || n)::uuid,
       'mod83-' || n || '@example.test',
       jsonb_build_object('name', 'Mod83 user ' || n, 'birth_month', 5, 'birth_year', 1990, 'accepted_terms', true)
  from generate_series(1, 8) n;
update public.profiles set onboarded_at = now() where id::text like 'd0000000-%';

insert into public.user_roles (user_id, role) values
 ('d0000000-0000-4000-8000-000000000001', 'creator'),
 ('d0000000-0000-4000-8000-000000000002', 'watcher'),
 ('d0000000-0000-4000-8000-000000000003', 'deacon');
insert into public.creator_sessions (session_id, user_id, via)
values ('d0000000-0000-4000-8000-000000000101', 'd0000000-0000-4000-8000-000000000001', 'code');
insert into public.hub_settings (key, value) values ('require_2fa_staff', 'true'::jsonb)
 on conflict (key) do update set value = excluded.value;

create function pg_temp.u(n integer) returns uuid language sql immutable as
 $$ select ('d0000000-0000-4000-8000-00000000000' || n)::uuid $$;

create function pg_temp.act(n integer, aal text default 'aal2') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    case when n = 0 then '{"role":"anon"}'
    else jsonb_build_object('sub', pg_temp.u(n), 'role', 'authenticated', 'aal', aal,
                            'session_id', 'd0000000-0000-4000-8000-000000000101')::text end, true);
end $$;

create function pg_temp.expect_error(stmt text) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    return;
  end;
  raise exception 'Expected this statement to fail: %', stmt;
end $$;
grant execute on function pg_temp.u(integer), pg_temp.act(integer, text), pg_temp.expect_error(text) to public;

-- Three subjects: 4 is lifted by a Watcher, 5 by the Creator, 6 through undo.
insert into public.experience_posts (id, author_id, category, title, body)
select ('d0000000-0000-4000-8000-00000000020' || n)::uuid, pg_temp.u(n), 'reflections',
       'Test post ' || n, 'Our family reads together every evening and talks about the story.'
  from generate_series(4, 6) n;

select pg_temp.act(1);
select public.restrict_account(pg_temp.u(n), 'inappropriate') from generate_series(4, 6) n;
select public.warn_user('post', ('d0000000-0000-4000-8000-00000000020' || n)::uuid, 'off-topic') from generate_series(4, 6) n;

-- An already ended restriction must stay exactly as it was.
insert into public.restrictions (id, user_id, started_at, ends_at, lifted_at, lifted_reason)
values ('d0000000-0000-4000-8000-000000000301', pg_temp.u(4), now() - interval '20 days',
        now() - interval '13 days', now() - interval '15 days', 'Earlier restriction ended');
-- Another member's restriction must not be affected.
insert into public.restrictions (user_id, ends_at) values (pg_temp.u(8), now() + interval '7 days');

select public.suspend_account(pg_temp.u(n), 'inappropriate') from generate_series(4, 6) n;

create temp table before_state as
select n as subject_n,
       (select to_jsonb(c) from private.warning_counts(pg_temp.u(n)) c) as counts,
       (select jsonb_agg(to_jsonb(w) order by w.id) from public.warnings w where w.user_id = pg_temp.u(n)) as warnings,
       (select jsonb_agg(to_jsonb(r) order by r.id) from public.restrictions r where r.user_id = pg_temp.u(n)) as restrictions,
       (select jsonb_agg(to_jsonb(l) order by l.id) from public.activity_log l where l.subject_user_id = pg_temp.u(n)) as activity
  from generate_series(4, 6) n;

do $$
declare n integer; l bigint;
begin
  for n in 4..6 loop
    assert not private.can_participate(pg_temp.u(n)), 'suspended user can participate';
    assert private.is_restricted(pg_temp.u(n)), 'restriction missing before unsuspend';
  end loop;

  -- A member and a Deacon cannot lift a suspension, and the restriction stays.
  perform pg_temp.act(7);
  perform pg_temp.expect_error($q$select public.lift_suspension(pg_temp.u(4))$q$);
  perform pg_temp.act(3);
  perform pg_temp.expect_error($q$select public.lift_suspension(pg_temp.u(4))$q$);
  assert private.is_restricted(pg_temp.u(4)), 'refused unsuspend cleared a restriction';

  perform pg_temp.act(4);
  set local role authenticated;
  perform pg_temp.expect_error($q$insert into public.experience_posts (author_id, category, title, body)
    values (pg_temp.u(4), 'reflections', 'Blocked post', 'This post should not be allowed while the account is suspended.')$q$);
  reset role;

  perform pg_temp.act(2);
  set local role authenticated;
  perform public.lift_suspension(pg_temp.u(4), 'Welcome back');
  reset role;

  perform pg_temp.act(1);
  set local role authenticated;
  perform public.set_account_status(pg_temp.u(5), 'active', null);
  select id into l from public.activity_log where subject_user_id = pg_temp.u(6) and action = 'suspend';
  perform public.undo_activity(l);
  reset role;

  for n in 4..6 loop
    assert private.can_participate(pg_temp.u(n)), 'user cannot participate after unsuspend: ' || n;
    assert not private.is_restricted(pg_temp.u(n)), 'restriction still active: ' || n;
    assert (select to_jsonb(c) from private.warning_counts(pg_temp.u(n)) c) = (select counts from before_state b where b.subject_n = n), 'warning counts changed';
    assert (select jsonb_agg(to_jsonb(w) order by w.id) from public.warnings w where w.user_id = pg_temp.u(n))
           = (select warnings from before_state b where b.subject_n = n), 'warnings changed';
    assert (select count(*) from public.restrictions r where r.user_id = pg_temp.u(n))
           = (select jsonb_array_length(restrictions) from before_state b where b.subject_n = n), 'restriction rows deleted';
    assert not exists (
      select 1 from before_state b, jsonb_array_elements(b.activity) a
       where b.subject_n = n and not exists (
         select 1 from public.activity_log x where to_jsonb(x) = a
       )
    ), 'earlier activity changed or deleted';
    assert (select count(*) from public.activity_log x
             where x.subject_user_id = pg_temp.u(n) and x.action = 'restriction-cleared'
               and x.details ->> 'note' = 'restriction cleared on unsuspend')
           = (select count(*) from public.restrictions r
               where r.user_id = pg_temp.u(n) and r.lifted_reason = 'restriction cleared on unsuspend'
                 and r.lifted_at = now() and r.ends_at = now()), 'missing history entry';
    assert exists (select 1 from public.activity_log x
                    where x.subject_user_id = pg_temp.u(n) and x.action = 'restriction-cleared'), 'no cleared entry';
  end loop;

  assert exists (select 1 from public.restrictions
                  where id = 'd0000000-0000-4000-8000-000000000301'
                    and lifted_reason = 'Earlier restriction ended'
                    and lifted_at = now() - interval '15 days'
                    and ends_at = now() - interval '13 days'), 'earlier ended restriction changed';
  assert private.is_restricted(pg_temp.u(8)), 'another member restriction changed';
end $$;

-- The unsuspended members can post again, through the member's own permissions.
select pg_temp.act(4);
set local role authenticated;
insert into public.experience_posts (author_id, category, title, body)
values (pg_temp.u(4), 'reflections', 'Post after unsuspend', 'Our family went outside today and looked at the spring flowers.');
reset role;
select pg_temp.act(5);
set local role authenticated;
insert into public.experience_posts (author_id, category, title, body)
values (pg_temp.u(5), 'reflections', 'Post after Creator unsuspend', 'Our family went outside today and looked at the spring flowers.');
reset role;
select pg_temp.act(6);
set local role authenticated;
insert into public.experience_posts (author_id, category, title, body)
values (pg_temp.u(6), 'reflections', 'Post after undo', 'Our family went outside today and looked at the spring flowers.');
reset role;

-- Every unsuspend path writes the updated notification; restoring a deleted account keeps its own.
do $$
declare n integer;
begin
  for n in 4..6 loop
    assert exists (select 1 from public.notifications
      where user_id = pg_temp.u(n) and kind = 'account-restored'
        and body = 'Your suspension was lifted. You can use your account again. Past warnings stay on your record.'),
      'updated notification missing for ' || n;
  end loop;
end $$;

-- An archived warning is part of the retained history too.
insert into public.moderation_archive (source, source_id, subject_user_id, record)
values ('warnings', 'archived-test', pg_temp.u(4),
        jsonb_build_object('level','yellow','reason_code','ads','created_at',now() - interval '30 days'));

do $$
declare
  n integer;
  h jsonb;
  k integer;
begin
  foreach n in array array[1,2,3] loop
    perform pg_temp.act(n);
    set local role authenticated;
    h := public.staff_moderation_history(pg_temp.u(4));
    assert exists (select 1 from jsonb_array_elements(h -> 'events') e where e ->> 'kind' = 'warning' and (e ->> 'archived')::boolean = false), 'warning missing for ' || n;
    assert exists (select 1 from jsonb_array_elements(h -> 'events') e where e ->> 'kind' = 'warning' and (e ->> 'archived')::boolean = true), 'archived warning missing';
    assert (select count(*) from jsonb_array_elements(h -> 'events') e where e ->> 'kind' = 'restriction' and e ->> 'status' = 'ended') >= 2, 'ended restrictions missing';
    assert exists (select 1 from jsonb_array_elements(h -> 'events') e where e ->> 'action' = 'suspend'), 'suspension missing';
    assert exists (select 1 from jsonb_array_elements(h -> 'events') e where e ->> 'action' = 'lift-suspension'), 'unsuspend missing';
    assert exists (select 1 from jsonb_array_elements(h -> 'events') e where e ->> 'action' = 'restriction-cleared'), 'clearing entry missing';
    assert (select count(*) from public.staff_find_moderation_accounts('Mod83 user 4')) = 1, 'account search failed';
    assert (h ->> 'restricted')::boolean = false, 'history says still restricted';

    if n in (2,3) then
      perform pg_temp.expect_error($q$select public.person_evidence(pg_temp.u(4))$q$);
      perform pg_temp.expect_error($q$update public.warnings set undone_at = now() where user_id = pg_temp.u(4)$q$);
      perform pg_temp.expect_error($q$delete from public.warnings where user_id = pg_temp.u(4)$q$);
      perform pg_temp.expect_error($q$insert into public.restrictions (user_id, ends_at) values (pg_temp.u(4), now() + interval '1 day')$q$);
      perform pg_temp.expect_error($q$update public.restrictions set lifted_at = null where user_id = pg_temp.u(4)$q$);
      perform pg_temp.expect_error($q$delete from public.restrictions where user_id = pg_temp.u(4)$q$);
      perform pg_temp.expect_error($q$update public.activity_log set action = 'warn' where subject_user_id = pg_temp.u(4)$q$);
      perform pg_temp.expect_error($q$delete from public.activity_log where subject_user_id = pg_temp.u(4)$q$);
      perform pg_temp.expect_error($q$select public.restrict_account(pg_temp.u(4), 'inappropriate')$q$);
      perform pg_temp.expect_error($q$select public.set_account_status(pg_temp.u(5), 'deleted', null)$q$);

      perform pg_temp.act(n, 'aal1');
      perform pg_temp.expect_error($q$select public.staff_moderation_history(pg_temp.u(4))$q$);
      perform pg_temp.expect_error($q$select * from public.staff_find_moderation_accounts('')$q$);
    end if;
    reset role;
  end loop;

  -- Locked Creator panel.
  perform set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.u(1), 'role','authenticated','aal','aal2')::text, true);
  set local role authenticated;
  perform pg_temp.expect_error($q$select public.staff_moderation_history(pg_temp.u(4))$q$);
  reset role;

  -- Subject and another ordinary member.
  foreach n in array array[4,7] loop
    perform pg_temp.act(n);
    set local role authenticated;
    perform pg_temp.expect_error($q$select public.staff_moderation_history(pg_temp.u(4))$q$);
    perform pg_temp.expect_error($q$select public.staff_moderation_history(pg_temp.u(5))$q$);
    perform pg_temp.expect_error($q$select * from public.staff_find_moderation_accounts('')$q$);
    perform pg_temp.expect_error($q$select public.person_evidence(pg_temp.u(4))$q$);
    select count(*) into k from public.activity_log;
    assert k = 0, 'member can read activity log';
    select count(*) into k from public.restrictions where user_id <> pg_temp.u(n);
    assert k = 0, 'member can read another restriction';
    reset role;
  end loop;

  perform pg_temp.act(0);
  set local role anon;
  perform pg_temp.expect_error($q$select public.staff_moderation_history(pg_temp.u(4))$q$);
  perform pg_temp.expect_error($q$select * from public.staff_find_moderation_accounts('')$q$);
  perform pg_temp.expect_error($q$select * from public.restrictions$q$);
  perform pg_temp.expect_error($q$select * from public.warnings$q$);
  reset role;

  -- Deleted-account restoration is not an unsuspend and keeps an existing restriction.
  perform pg_temp.act(1);
  perform public.set_account_status(pg_temp.u(8), 'deleted', null);
  perform public.set_account_status(pg_temp.u(8), 'active', null);
  assert private.is_restricted(pg_temp.u(8)), 'restoring a deleted account cleared a restriction';
  assert exists (select 1 from public.notifications where user_id = pg_temp.u(8)
    and kind = 'account-restored' and body = 'Your account was restored.'), 'deleted-account restoration notification changed';
end $$;

-- The next warning counts together with the earlier ones.
select pg_temp.act(1);
do $$
declare before_green integer; after_green integer; p uuid;
begin
  select green_raw into before_green from private.warning_counts(pg_temp.u(4));
  select id into p from public.experience_posts where author_id = pg_temp.u(4) and title = 'Post after unsuspend';
  perform public.warn_user('post', p, 'off-topic');
  select green_raw into after_green from private.warning_counts(pg_temp.u(4));
  assert before_green >= 1 and after_green = before_green + 1, 'later warning did not add to earlier warnings';
end $$;

rollback;
