-- Watchers can handle formal copyright cases about FILES and POSTS (owner's choice, Dec 14 2026).
--
-- Before: every takedown case action was Creator-only (private.require_creator_staff).
-- Now a Watcher may also, for a notice whose target is a file or an experience post:
--   see the case queue and the open copyright appeals (takedown_case_queue, list_copyright_appeals),
--   decide the notice (set_takedown_decision), tell the notice sender (record_notice_sender_told),
--   forward a counter-notice, report a court action, restore after a counter-notice, end a counter-notice,
--   and decide a copyright appeal.
-- Still Creator-only:
--   * cases about comments (and anything about accounts),
--   * any case that has an active copyright strike (giving and clearing strikes stays with the Creator,
--     so a restore or an overturned appeal that would clear a strike must be done by the Creator),
--   * strikes themselves, Canadian notices, baseless-notice / notifier-misuse records, blocked emails.
-- The server route checks the signed-in person with public.can_handle_takedown_cases() (Creator panel
-- unlocked, or a Watcher who finished two-step sign-in); the server-only functions then check the role again.
-- The function bodies below are the live ones (read Dec 14 2026) with only the role check changed.
-- Safe to run twice.

-- A Watcher who may act right now: holds the role and, while the hub setting require_2fa_staff is on,
-- finished two-step sign-in (same rule as private.reviewer_can).
create or replace function private.watcher_ready(p_user uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if p_user is null or not private.has_role(p_user, 'watcher') then return false; end if;
  if private.setting_true('require_2fa_staff') then
    return p_user = auth.uid() and private.is_aal2();
  end if;
  return true;
end;
$$;

-- For the server route: may the signed-in person handle takedown cases?
create or replace function public.can_handle_takedown_cases()
returns boolean
language sql
security definer
set search_path = public
as $$
  select auth.uid() is not null and (private.creator_unlocked(true) or private.watcher_ready(auth.uid()));
$$;
revoke execute on function public.can_handle_takedown_cases() from public, anon;
grant execute on function public.can_handle_takedown_cases() to authenticated;

-- The role check for case actions (called by the server-only functions with the staff id).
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
  if exists (select 1 from public.copyright_strikes where notice_id = p_notice and cleared_at is null) then
    raise exception 'This case has a copyright strike, so only the Creator can handle it.' using errcode = '22023';
  end if;
end;
$$;
revoke execute on function private.require_takedown_staff(uuid, uuid) from public, anon, authenticated;
revoke execute on function private.watcher_ready(uuid) from public, anon;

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
     where (v_all or n.target_type in ('file', 'experience-post'))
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
                              where n0.id = a.notice_id and n0.target_type in ('file', 'experience-post')))
     order by a.created_at;
end;
$function$;

create or replace function public.set_takedown_decision(p_staff uuid, p_notice uuid, p_decision text, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_n public.takedown_notices%rowtype;
  v_old text;
  v_author uuid;
  v_kind text;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, p_notice);
  if p_decision not in ('under_review', 'removed', 'rejected') then raise exception 'Unknown decision.' using errcode = '22023'; end if;
  select * into v_n from public.takedown_notices where id = p_notice for update;
  if not found then raise exception 'No such notice.' using errcode = '22023'; end if;
  v_kind := case v_n.target_type when 'experience-post' then 'post' else v_n.target_type end;
  v_author := private.item_author(v_kind, v_n.target_id);
  if p_decision = 'under_review' then
    if exists (select 1 from public.content_states where target_type = v_n.target_type and target_id = v_n.target_id and state = 'removed') then
      raise exception 'This item is already removed.' using errcode = '22023';
    end if;
    v_old := private.apply_content_state(v_n.target_type, v_n.target_id, 'under_review', p_notice, p_staff, 'notice_review', p_note);
  elsif p_decision = 'removed' then
    v_old := private.apply_content_state(v_n.target_type, v_n.target_id, 'removed', p_notice, p_staff, 'notice_removed', p_note);
    update public.takedown_notices set status = 'removed' where id = p_notice;
  else
    select state into v_old from public.content_states where target_type = v_n.target_type and target_id = v_n.target_id;
    if v_old in ('under_review', 'removed') then
      perform private.apply_content_state(v_n.target_type, v_n.target_id, 'restored', p_notice, p_staff, 'notice_rejected', p_note);
    end if;
    update public.takedown_notices set status = 'rejected' where id = p_notice;
  end if;
  if p_decision in ('removed', 'rejected') then
    insert into public.takedown_notice_decisions (notice_id, decision, decided_at, decided_by)
    values (p_notice, p_decision, now(), p_staff)
    on conflict (notice_id) do update set decision = excluded.decision, decided_at = now(), decided_by = p_staff,
      sender_told_at = null, sender_appeal_token_hash = null, sender_appeal_ends_at = null;
  end if;
  if p_decision = 'removed' and v_author is not null then
    insert into public.notifications (user_id, body, kind, data)
    values (v_author, 'Something you shared was hidden after a copyright notice. You can send a counter-notice or an appeal.',
            'copyright-removed', jsonb_build_object('notice_id', p_notice, 'target_type', v_n.target_type, 'target_id', v_n.target_id,
              'appeal_until', private.appeal_window_end(now())));
  end if;
  perform private.log_activity(p_staff, 'takedown-' || p_decision, 'user', v_author, v_author, null,
    jsonb_build_object('notice_id', p_notice, 'from_state', coalesce(v_old, 'live')));
  return jsonb_build_object('notice_id', p_notice, 'decision', p_decision, 'previous_state', coalesce(v_old, 'live'));
end;
$function$;

create or replace function public.record_notice_sender_told(p_staff uuid, p_notice uuid, p_token_hash text)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_end timestamptz := private.appeal_window_end(now());
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, p_notice);
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then raise exception 'Bad link hash.' using errcode = '22023'; end if;
  update public.takedown_notice_decisions
     set sender_told_at = now(), sender_appeal_token_hash = p_token_hash, sender_appeal_ends_at = v_end
   where notice_id = p_notice;
  if not found then raise exception 'Decide the notice first.' using errcode = '22023'; end if;
  return v_end;
end;
$function$;

create or replace function public.counter_notice_for_forwarding(p_staff uuid, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v jsonb;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select c0.notice_id from public.counter_notices c0 where c0.id = p_id));
  select to_jsonb(c) - 'handled_by' - 'reminded_unsent_at' - 'reminded_open_at' - 'reminded_last_call_at' - 'account_closed_at'
         || jsonb_build_object('claimant_email', n.claimant_email, 'claimant_name', n.claimant_name, 'infringing_url', n.infringing_url)
    into v
    from public.counter_notices c join public.takedown_notices n on n.id = c.notice_id
   where c.id = p_id and c.status in ('received', 'forwarded');
  if v is null then raise exception 'No counter-notice waiting to be forwarded.' using errcode = '22023'; end if;
  return v;
end;
$function$;

create or replace function public.mark_counter_notice_forwarded(p_staff uuid, p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_user uuid;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select c0.notice_id from public.counter_notices c0 where c0.id = p_id));
  update public.counter_notices set status = 'forwarded', sent_to_claimant_at = coalesce(sent_to_claimant_at, now()), handled_by = p_staff
   where id = p_id and status in ('received', 'forwarded') returning user_id into v_user;
  if v_user is null then raise exception 'No counter-notice waiting to be forwarded.' using errcode = '22023'; end if;
  insert into public.notifications (user_id, body, kind, data)
  values (v_user, 'Your counter-notice was sent on. The timer to put your item back is running.', 'counter-notice-forwarded',
          jsonb_build_object('counter_notice_id', p_id));
end;
$function$;

create or replace function public.report_counter_notice_suit(p_staff uuid, p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_user uuid;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select c0.notice_id from public.counter_notices c0 where c0.id = p_id));
  update public.counter_notices set status = 'suit_reported', suit_reported_at = now(), handled_by = p_staff
   where id = p_id and status in ('received', 'forwarded') and restored_at is null returning user_id into v_user;
  if v_user is null then raise exception 'This counter-notice is not waiting for its timer.' using errcode = '22023'; end if;
  insert into public.notifications (user_id, body, kind, data)
  values (v_user, 'The notice sender reported a court action, so your item stays hidden for now.', 'counter-notice-suit',
          jsonb_build_object('counter_notice_id', p_id));
  perform private.log_activity(p_staff, 'counter-notice-suit-reported', 'user', v_user, v_user, null, jsonb_build_object('counter_notice_id', p_id));
end;
$function$;

create or replace function public.restore_after_counter_notice(p_staff uuid, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c public.counter_notices%rowtype;
  v_cleared boolean;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select c0.notice_id from public.counter_notices c0 where c0.id = p_id));
  select * into c from public.counter_notices where id = p_id for update;
  if not found then raise exception 'No such counter-notice.' using errcode = '22023'; end if;
  if c.status <> 'forwarded' then raise exception 'Only a forwarded counter-notice without a reported court action can lead to a restore.' using errcode = '22023'; end if;
  if now() < c.restore_earliest_at then raise exception 'Too early: the item can be put back from %.', c.restore_earliest_at using errcode = '22023'; end if;
  perform private.apply_content_state(c.target_type, c.target_id, 'restored', c.notice_id, p_staff, 'counter_notice_restore', null);
  update public.counter_notices set status = 'restored', restored_at = now(), ended_at = now(), handled_by = p_staff where id = p_id;
  v_cleared := private.clear_strike_for_notice(p_staff, c.notice_id, 'counter_notice_restore');
  insert into public.notifications (user_id, body, kind, data)
  values (c.user_id, 'Your item is back after your counter-notice.', 'counter-notice-restored', jsonb_build_object('counter_notice_id', p_id));
  return jsonb_build_object('restored', true, 'strike_cleared', v_cleared, 'late', now() > c.restore_latest_at);
end;
$function$;

create or replace function public.end_counter_notice(p_staff uuid, p_id uuid, p_status text, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_user uuid;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select c0.notice_id from public.counter_notices c0 where c0.id = p_id));
  if p_status not in ('rejected', 'closed') then raise exception 'Unknown status.' using errcode = '22023'; end if;
  if p_status = 'rejected' and (p_reason is null or p_reason not in ('incomplete', 'not_the_member', 'duplicate', 'other')) then
    raise exception 'Pick a reason.' using errcode = '22023';
  end if;
  update public.counter_notices
     set status = p_status, ended_at = now(), handled_by = p_staff,
         rejected_reason = case when p_status = 'rejected' then p_reason end
   where id = p_id and status in ('received', 'forwarded', 'suit_reported')
         and (p_status = 'closed' or status = 'received')
  returning user_id into v_user;
  if v_user is null then raise exception 'This counter-notice cannot be ended that way now.' using errcode = '22023'; end if;
  insert into public.notifications (user_id, body, kind, data)
  values (v_user, case p_status when 'rejected' then 'Your counter-notice could not be accepted. Check the reason and try again.'
                  else 'Your counter-notice case is closed.' end,
          'counter-notice-' || p_status, jsonb_build_object('counter_notice_id', p_id, 'reason', p_reason));
end;
$function$;

create or replace function public.decide_copyright_appeal(p_staff uuid, p_id uuid, p_outcome text, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  a public.copyright_appeals%rowtype;
  n public.takedown_notices%rowtype;
  v_state text;
  v_cleared boolean := false;
  v_restored boolean := false;
  v_removed boolean := false;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select a0.notice_id from public.copyright_appeals a0 where a0.id = p_id));
  if p_outcome not in ('upheld', 'overturned') then raise exception 'Unknown outcome.' using errcode = '22023'; end if;
  select * into a from public.copyright_appeals where id = p_id for update;
  if not found or a.status <> 'open' then raise exception 'No open appeal with that id.' using errcode = '22023'; end if;
  if a.user_id = p_staff then raise exception 'You cannot decide your own appeal.' using errcode = '42501'; end if;
  update public.copyright_appeals set status = p_outcome, decided_at = now(), decided_by = p_staff,
         decision_note = nullif(btrim(coalesce(p_note, '')), '') where id = p_id;
  if p_outcome = 'overturned' then
    select * into n from public.takedown_notices where id = a.notice_id;
    if a.appellant = 'member' then
      if a.strike_id is not null then
        if exists (select 1 from public.copyright_strikes where id = a.strike_id and cleared_at is null) then
          perform public.clear_copyright_strike(p_staff, a.strike_id, 'appeal_overturned');
          v_cleared := true;
        end if;
      elsif a.notice_id is not null then
        v_cleared := private.clear_strike_for_notice(p_staff, a.notice_id, 'appeal_overturned');
      end if;
      if n.id is not null then
        select state into v_state from public.content_states where target_type = n.target_type and target_id = n.target_id;
        if v_state = 'removed' then
          perform private.apply_content_state(n.target_type, n.target_id, 'restored', n.id, p_staff, 'appeal_overturned', p_note);
          v_restored := true;
        end if;
      end if;
    elsif n.id is not null and n.target_id is not null then
      perform private.apply_content_state(n.target_type, n.target_id, 'removed', n.id, p_staff, 'appeal_overturned', p_note);
      update public.takedown_notices set status = 'removed' where id = n.id;
      v_removed := true;
    end if;
  end if;
  if a.user_id is not null then
    insert into public.notifications (user_id, body, kind, data)
    values (a.user_id, 'Your copyright appeal has a decision.', 'copyright-appeal-decided',
            jsonb_build_object('appeal_id', p_id, 'outcome', p_outcome));
  end if;
  return jsonb_build_object('outcome', p_outcome, 'strike_cleared', v_cleared, 'restored', v_restored, 'removed', v_removed,
    'notice_sender_appeal', a.appellant = 'notice_sender');
end;
$function$;

