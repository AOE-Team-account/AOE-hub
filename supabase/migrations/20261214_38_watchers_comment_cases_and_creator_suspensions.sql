-- Watchers: copyright cases about comments, and lifting suspensions the Creator put on (owner's choice, Dec 14 2026).
--
-- 1. Takedown cases: a Watcher may now also handle cases about COMMENTS (before: files and posts only).
--    private.require_takedown_staff, takedown_case_queue and list_copyright_appeals are the migration 34/37
--    versions with the "files and posts only" test relaxed to "the notice points at an item". A notice that
--    points nowhere (no target) is still the Creator's alone.
-- 2. lift_suspension: a Watcher may also lift a suspension that the Creator put on. Still never on staff or
--    yourself, at most 5 lifts per hour, logged as the undo of the suspension, and the Creator is told.
-- Needs migrations 34, 36 and 37. Safe to run twice.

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
  if v_type is null then
    raise exception 'Only the Creator can handle this case.' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.takedown_case_queue()
 RETURNS TABLE(notice_id uuid, notice_status text, notice_received_at timestamp with time zone, target_type text, target_id uuid, content_state text, state_changed_at timestamp with time zone, decided_at timestamp with time zone, sender_told_at timestamp with time zone, sender_appeal_ends_at timestamp with time zone, counter_notice_id uuid, counter_notice_status text, counter_notice_received_at timestamp with time zone, restore_earliest_at timestamp with time zone, restore_latest_at timestamp with time zone, sent_to_claimant_at timestamp with time zone, suit_reported_at timestamp with time zone, open_appeals integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_all boolean := private.creator_unlocked(true);
begin
  -- The Creator sees every case. A Watcher (after two-step sign-in) sees cases about files and posts.
  if auth.uid() is null or not (v_all or private.watcher_ready(auth.uid())) then
    raise exception 'Only the Creator or a Watcher can see takedown cases.' using errcode = '42501';
  end if;
  return query
    select n.id, n.status, n.created_at, n.target_type, n.target_id,
           coalesce(s.state, 'live'), s.changed_at, d.decided_at, d.sender_told_at, d.sender_appeal_ends_at,
           c.id, c.status, c.received_at, c.restore_earliest_at, c.restore_latest_at, c.sent_to_claimant_at, c.suit_reported_at,
           (select count(*)::integer from public.copyright_appeals a where a.notice_id = n.id and a.status = 'open')
      from public.takedown_notices n
      left join public.content_states s on s.target_type = n.target_type and s.target_id = n.target_id
      left join public.takedown_notice_decisions d on d.notice_id = n.id
      left join lateral (select * from public.counter_notices c0 where c0.notice_id = n.id
                          order by c0.received_at desc limit 1) c on true
     where (v_all or n.target_type is not null)
       and (n.status = 'open' or c.status in ('received', 'forwarded', 'suit_reported')
        or exists (select 1 from public.copyright_appeals a where a.notice_id = n.id and a.status = 'open'))
     order by coalesce(c.restore_latest_at, n.created_at);
end;
$function$;

create or replace function public.list_copyright_appeals()
 RETURNS TABLE(id uuid, appellant text, subject text, notice_id uuid, strike_id uuid, message text, created_at timestamp with time zone, window_ends_at timestamp with time zone, reply_due_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_all boolean := private.creator_unlocked(true);
begin
  -- The Creator sees every appeal. A Watcher sees appeals about notices on files and posts.
  if auth.uid() is null or not (v_all or private.watcher_ready(auth.uid())) then
    raise exception 'Only the Creator or a Watcher can see copyright appeals.' using errcode = '42501';
  end if;
  return query
    select a.id, a.appellant, a.subject, a.notice_id, a.strike_id, a.message, a.created_at, a.window_ends_at,
           (private.business_day_bounds(private.business_date_after(a.created_at,
              private.int_setting('sla_appeal_reply_business_days', 14, 1, 60)))).ends_at
      from public.copyright_appeals a
     where a.status = 'open'
       and (v_all or exists (select 1 from public.takedown_notices n0
                              where n0.id = a.notice_id and n0.target_type is not null))
     order by a.created_at;
end;
$function$;

create or replace function public.lift_suspension(p_user_id uuid, p_note text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_status text;
  v_prior bigint;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if not private.reviewer_can(v_uid, 'user', 'lift') then raise exception 'You are not allowed to lift suspensions.'; end if;
  if p_user_id = v_uid then raise exception 'You cannot change your own account here.'; end if;
  if private.is_reviewer(p_user_id) then
    raise exception 'Staff accounts cannot be changed here. Ask the Creator.';
  end if;
  if v_note is not null and char_length(v_note) > 500 then raise exception 'Keep the note under 500 characters.'; end if;

  if (select count(*) from public.activity_log
       where actor_id = v_uid and action = 'lift-suspension' and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'Too many suspensions lifted in the last hour. Ask the Creator.';
  end if;

  select account_status into v_status from public.profiles where id = p_user_id for update;
  if v_status is null then raise exception 'That person does not exist.'; end if;
  if v_status <> 'suspended' then raise exception 'That account is not suspended.'; end if;

  perform private.apply_account_status(v_uid, p_user_id, 'active', null);

  -- Logged as the undo of the suspension it lifts (like the Creator's lift in set_account_status).
  select l.id into v_prior from public.activity_log l
   where l.target_kind = 'user' and l.target_id = p_user_id and l.action = 'suspend'
     and not exists (select 1 from public.activity_log u where u.undoes = l.id)
   order by l.id desc limit 1;
  perform private.log_activity(v_uid, 'lift-suspension', 'user', p_user_id, p_user_id, null,
                               jsonb_build_object('note', v_note), v_prior);

  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id, 'Your suspension was lifted. You can use your account again.', 'account-restored',
          jsonb_build_object('from', 'suspended'));
  if not private.has_role(v_uid, 'creator') then
    perform private.notify_creators('A Watcher lifted a suspension. Open the Creator panel → Activity log to see it. You can suspend the account again there.',
                                    'suspension-lifted', jsonb_build_object('user_id', p_user_id));
  end if;
end;
$$;
