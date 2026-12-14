-- Watchers can give and remove copyright strikes for normal members (owner's choice, Dec 14 2026).
--
-- Before: add_copyright_strike and clear_copyright_strike were Creator-only, and a Watcher could not act on a
-- takedown case that had an active strike (migration 34).
-- Now a Watcher may:
--   * give a strike (add_copyright_strike) and remove one (clear_copyright_strike, which the case
--     functions also call when a restore or an overturned appeal clears the strike),
--   * see the strike list of a member and the members at the strike limit (staff are left out for a Watcher),
--   * act on takedown cases that have an active strike (the check in require_takedown_staff is gone).
-- Rules for a Watcher: never on staff accounts (Watcher, Deacon, Creator), never on yourself, at most 10 strike
-- changes (given or removed) per hour, every change is logged, and the Creator gets a notification.
-- Still Creator-only: closing an account for infringement (close_account_for_infringement) and strikes of staff.
-- The server route checks the signed-in person (can_handle_takedown_cases from migration 34) and the
-- database functions check the role again. Function bodies are the live ones (read Dec 14 2026) with only
-- the role check changed. Needs migration 34 (watcher_ready, can_handle_takedown_cases). Safe to run twice.

create or replace function private.require_strike_staff(p_staff uuid, p_user uuid, p_action text)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if p_staff is not null and private.has_role(p_staff, 'creator') then return; end if;
  if p_staff is null or not private.has_role(p_staff, 'watcher') then
    raise exception 'Only the Creator or a Watcher can do this.' using errcode = '42501';
  end if;
  if p_user is null or p_user = p_staff then raise exception 'Choose another member.' using errcode = '22023'; end if;
  if private.is_reviewer(p_user) then
    raise exception 'Only the Creator can change the strikes of a staff account.' using errcode = '42501';
  end if;
  if (select count(*) from public.activity_log
       where actor_id = p_staff and action in ('copyright-strike', 'copyright-strike-cleared')
         and created_at > now() - interval '1 hour') >= 10 then
    raise exception 'Too many strike changes in the last hour. Ask the Creator.' using errcode = '22023';
  end if;
end;
$$;
revoke execute on function private.require_strike_staff(uuid, uuid, text) from public, anon, authenticated;

create or replace function public.add_copyright_strike(p_staff uuid, p_user uuid, p_notice_id uuid, p_target_type text, p_target_id uuid, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id uuid;
  v_new boolean := false;
  v_count integer;
  v_limit integer := private.int_setting('copyright_strike_limit', 3, 1, 100);
begin
  perform private.require_server();
  perform private.require_strike_staff(p_staff, p_user, 'copyright-strike');
  if p_user is null or p_user = p_staff then raise exception 'Choose another member.' using errcode = '22023'; end if;
  if not exists (select 1 from public.profiles where id = p_user and account_status <> 'deleted') then
    raise exception 'No open account.' using errcode = '22023';
  end if;
  if p_notice_id is not null and not exists (select 1 from public.takedown_notices where id = p_notice_id) then
    raise exception 'Unknown notice.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('strike:' || p_user::text, 0));
  if p_notice_id is not null then
    select id into v_id from public.copyright_strikes where notice_id = p_notice_id;
    if v_id is not null and (select user_id from public.copyright_strikes where id = v_id) <> p_user then
      raise exception 'That notice already gave a strike to another member.' using errcode = '22023';
    end if;
  end if;
  if v_id is null then
    insert into public.copyright_strikes (user_id, notice_id, target_type, target_id, staff_note, created_by)
    values (p_user, p_notice_id, p_target_type, p_target_id, nullif(left(trim(coalesce(p_note, '')), 1000), ''), p_staff)
    returning id into v_id;
    v_new := true;
    perform private.log_activity(p_staff, 'copyright-strike', 'user', p_user, p_user, null,
      jsonb_build_object('strike_id', v_id, 'notice_id', p_notice_id));
  end if;
  v_count := private.active_strike_count(p_user);
  if v_new and not private.has_role(p_staff, 'creator') then
    perform private.notify_creators('A Watcher gave a member a copyright strike. Open the Creator panel → Activity log to see it.',
      'copyright-strike-by-watcher', jsonb_build_object('user_id', p_user, 'strike_id', v_id, 'active_strikes', v_count));
  end if;
  if v_new and v_count >= v_limit then
    perform private.notify_creators('A member reached the copyright strike limit. Open the Creator panel to review the account.',
      'copyright-strike-limit', jsonb_build_object('user_id', p_user, 'active_strikes', v_count));
  end if;
  return jsonb_build_object('strike_id', v_id, 'new', v_new, 'active_strikes', v_count, 'strike_limit', v_limit, 'limit_reached', v_count >= v_limit);
end;
$function$;

create or replace function public.clear_copyright_strike(p_staff uuid, p_strike_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_user uuid;
begin
  perform private.require_server();
  if p_reason is null or p_reason not in ('counter_notice_restore', 'appeal_overturned', 'notice_withdrawn', 'staff_error') then
    raise exception 'Unknown reason.' using errcode = '22023';
  end if;
  select user_id into v_user from public.copyright_strikes where id = p_strike_id and cleared_at is null;
  if v_user is null then raise exception 'No such strike, or it is already cleared.' using errcode = '22023'; end if;
  perform private.require_strike_staff(p_staff, v_user, 'copyright-strike-cleared');
  update public.copyright_strikes set cleared_at = now(), cleared_by = p_staff, cleared_reason = p_reason
   where id = p_strike_id and cleared_at is null
  returning user_id into v_user;
  if v_user is null then raise exception 'No such strike, or it is already cleared.' using errcode = '22023'; end if;
  perform private.log_activity(p_staff, 'copyright-strike-cleared', 'user', v_user, v_user, null,
    jsonb_build_object('strike_id', p_strike_id, 'reason', p_reason));
  if not private.has_role(p_staff, 'creator') then
    perform private.notify_creators('A Watcher removed a copyright strike. Open the Creator panel → Activity log to see it.',
      'copyright-strike-cleared-by-watcher', jsonb_build_object('user_id', v_user, 'strike_id', p_strike_id, 'reason', p_reason));
  end if;
end;
$function$;

create or replace function public.list_copyright_strikes(p_user uuid)
 RETURNS SETOF copyright_strikes
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- The Creator sees any member. A Watcher (after two-step sign-in) sees members who are not staff.
  if auth.uid() is null or not (private.creator_unlocked(true)
       or (private.watcher_ready(auth.uid()) and not private.is_reviewer(p_user))) then
    raise exception 'Only the Creator or a Watcher can do this.' using errcode = '42501';
  end if;
  return query select * from public.copyright_strikes where user_id = p_user order by created_at desc;
end;
$function$;

create or replace function public.copyright_strike_queue()
 RETURNS TABLE(user_id uuid, name text, active_strikes integer, strike_limit integer, last_strike_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_all boolean := private.creator_unlocked(true);
begin
  -- The Creator sees every member at the limit. A Watcher (after two-step sign-in) sees the ones who are not staff.
  if auth.uid() is null or not (v_all or private.watcher_ready(auth.uid())) then
    raise exception 'Only the Creator or a Watcher can do this.' using errcode = '42501';
  end if;
  return query
  select p.id, coalesce(nullif(p.display_name, ''), p.name), private.active_strike_count(p.id),
         private.int_setting('copyright_strike_limit', 3, 1, 100),
         (select max(s.created_at) from public.copyright_strikes s where s.user_id = p.id)
    from public.profiles p
   where p.account_status <> 'deleted'
     and (v_all or not private.is_reviewer(p.id))
     and private.active_strike_count(p.id) >= private.int_setting('copyright_strike_limit', 3, 1, 100)
   order by 5 desc;
end;
$function$;

-- Case actions no longer stop at a strike (strikes can now be handled by a Watcher too).
create or replace function private.require_takedown_staff(p_staff uuid, p_notice uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_type text;
begin
  if p_staff is not null and private.has_role(p_staff, 'creator') then return; end if;
  if p_staff is null or not private.has_role(p_staff, 'watcher') then
    raise exception 'Only the Creator can do this.' using errcode = '42501';
  end if;
  select target_type into v_type from public.takedown_notices where id = p_notice;
  if v_type is null or v_type not in ('file', 'experience-post') then
    raise exception 'Only the Creator can handle this case.' using errcode = '42501';
  end if;
end;
$$;
