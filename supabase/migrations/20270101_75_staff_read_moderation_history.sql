-- Owner decision: the Creator, Watchers and Deacons can read an account's moderation record.
-- Read-only RPCs return only moderation fields. They hide who the staff members were and do not
-- expose the Creator's full activity log or private profile data.
-- Existing table grants and RLS policies stay unchanged.
-- Safe to run twice. Apply only with the owner's yes, after a backup.

begin;
set local lock_timeout = '5s';

create or replace function private.can_read_moderation_history()
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then return false; end if;
  if private.has_role(v_uid, 'creator') then
    return coalesce(private.creator_unlocked(false), false);
  end if;
  if private.has_role(v_uid, 'watcher') or private.has_role(v_uid, 'deacon') then
    if not private.author_is_active(v_uid) then return false; end if;
    if private.setting_true('require_2fa_staff') and not private.is_aal2() then return false; end if;
    return true;
  end if;
  return false;
end;
$$;
revoke all on function private.can_read_moderation_history() from public, anon, authenticated;

create or replace function public.staff_find_moderation_accounts(p_query text default '')
returns table (user_id uuid, user_name text, account_status text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_query text := btrim(coalesce(p_query, ''));
begin
  if not private.can_read_moderation_history() then
    raise exception 'Not allowed to read moderation records.' using errcode = '42501';
  end if;
  return query
    select p.id, coalesce(nullif(btrim(p.display_name), ''), p.name, '')::text, p.account_status::text
      from public.profiles p
     where (
       v_query <> ''
       and (strpos(lower(coalesce(p.display_name, '')), lower(v_query)) > 0
            or strpos(lower(coalesce(p.name, '')), lower(v_query)) > 0
            or p.id::text = lower(v_query))
     ) or (
       v_query = ''
       and (
         exists (select 1 from public.warnings w where w.user_id = p.id)
         or exists (select 1 from public.restrictions r where r.user_id = p.id)
         or exists (select 1 from public.activity_log l where l.subject_user_id = p.id
                      and l.action in ('warn','restrict','suspend','lift-suspension','restriction-cleared'))
         or exists (select 1 from public.moderation_archive a where a.subject_user_id = p.id
                      and a.source in ('warnings','restrictions','activity_log'))
       )
     )
     order by 2, 1
     limit 50;
end;
$$;

create or replace function public.staff_moderation_history(p_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if not private.can_read_moderation_history() then
    raise exception 'Not allowed to read moderation records.' using errcode = '42501';
  end if;

  with
  w as (
    select to_jsonb(x) as j, false as archived from public.warnings x where x.user_id = p_user_id
    union all
    select a.record, true from public.moderation_archive a where a.subject_user_id = p_user_id and a.source = 'warnings'
  ),
  r as (
    select to_jsonb(x) as j, false as archived from public.restrictions x where x.user_id = p_user_id
    union all
    select a.record, true from public.moderation_archive a where a.subject_user_id = p_user_id and a.source = 'restrictions'
  ),
  l as (
    select to_jsonb(x) as j, false as archived from public.activity_log x where x.subject_user_id = p_user_id
    union all
    select a.record, true from public.moderation_archive a where a.subject_user_id = p_user_id and a.source = 'activity_log'
  ),
  events as (
    select 'warning'::text as kind, 'warning'::text as action, w.j ->> 'created_at' as at,
           jsonb_build_object(
             'level', w.j ->> 'level',
             'reason', coalesce(m.label, w.j ->> 'reason_code'),
             'reason_code', w.j ->> 'reason_code',
             'role', w.j ->> 'issued_role',
             'ended_at', w.j ->> 'undone_at',
             'status', case when w.j ->> 'undone_at' is not null then 'removed' else 'recorded' end,
             'archived', w.archived
           ) as info
      from w left join public.moderation_reasons m on m.code = w.j ->> 'reason_code'
    union all
    select 'restriction', 'restriction', r.j ->> 'started_at',
           jsonb_build_object(
             'ends_at', r.j ->> 'ends_at',
             'ended_at', r.j ->> 'lifted_at',
             'note', r.j ->> 'lifted_reason',
             'status', case when r.j ->> 'lifted_at' is null and (r.j ->> 'ends_at')::timestamptz > now()
                            then 'active' else 'ended' end,
             'archived', r.archived
           )
      from r
    union all
    select 'history', l.j ->> 'action', l.j ->> 'created_at',
           jsonb_build_object(
             'reason', coalesce(m.label, l.j ->> 'reason_code', l.j -> 'details' ->> 'reason_label'),
             'reason_code', l.j ->> 'reason_code',
             'role', l.j ->> 'actor_role',
             'note', l.j -> 'details' ->> 'note',
             'undid_action', l.j -> 'details' ->> 'undid_action',
             'original_ends_at', l.j -> 'details' ->> 'original_ends_at',
             'archived', l.archived
           )
      from l left join public.moderation_reasons m on m.code = l.j ->> 'reason_code'
     where l.j ->> 'action' in (
       'warn','restrict','suspend','lift-suspension','restriction-cleared','remove-warning',
       'report-to-creator','dismiss-referral','appeal-decided','delete-account','restore-account',
       'copyright-strike','copyright-strike-cleared','close-for-infringement'
     )
        or (l.j ->> 'action' = 'undo'
            and l.j -> 'details' ->> 'undid_action' in ('warn','restrict','suspend','delete-account'))
  )
  select jsonb_build_object(
    'warnings', (select to_jsonb(c) from private.warning_counts(p_user_id) c),
    'account_status', (select p.account_status from public.profiles p where p.id = p_user_id),
    'restricted', private.is_restricted(p_user_id),
    'events', coalesce((
      select jsonb_agg(e.info || jsonb_build_object('kind', e.kind, 'action', e.action, 'at', e.at)
                       order by e.at::timestamptz desc nulls last,
                                case e.kind when 'history' then 0 when 'restriction' then 1 else 2 end)
        from events e
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

revoke all on function public.staff_find_moderation_accounts(text) from public, anon;
revoke all on function public.staff_moderation_history(uuid) from public, anon;
grant execute on function public.staff_find_moderation_accounts(text) to authenticated, service_role;
grant execute on function public.staff_moderation_history(uuid) to authenticated, service_role;

commit;
