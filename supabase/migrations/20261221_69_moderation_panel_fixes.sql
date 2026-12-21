-- Migration 69: Moderation panel fixes (Dec 21, 2026).
--   1. public.dismiss_report: allow the Creator to dismiss reports on their own
--      posts, files, comments, profile picture, or account, while keeping the
--      self-report lock for Watchers and Deacons.
--   2. private.notify_report_filed: link report notifications to /creator?report=<id>
--      (for Creator and account reports) or /mod?report=<id> (for Watchers/Deacons)
--      instead of the 404 /watcher route, and rewrite existing /watcher rows in
--      public.notifications.
--   3. public.list_user_warnings & public.remove_warning: direct Creator-only
--      RPCs to inspect and remove active warnings (recalculating warning counts,
--      lifting active restrictions when red < 3, logging to activity_log, and
--      notifying the member).
--   4. public.remove_notice: allow the Creator to remove a notice on their own
--      item too (e.g. if another reviewer added one), keeping the self-review
--      lock for Watchers and Deacons.
--
-- Safe to run more than once (idempotent).

create or replace function public.dismiss_report(p_report_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_report public.reports;
  v_kind text;
  v_author uuid;
  v_reason public.moderation_reasons;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;

  -- Permission first: someone who may not dismiss any kind of report is refused
  -- before learning whether the report exists.
  if not (private.reviewer_can(v_uid, 'file', 'dismiss')
          or private.reviewer_can(v_uid, 'post', 'dismiss')
          or private.reviewer_can(v_uid, 'comment', 'dismiss')
          or private.reviewer_can(v_uid, 'user', 'dismiss')
          or private.reviewer_can(v_uid, 'picture', 'dismiss')) then
    raise exception 'You are not allowed to dismiss this kind of report.';
  end if;

  select * into v_report from public.reports where id = p_report_id and status = 'open';
  if not found then raise exception 'That report does not exist or is already settled.'; end if;

  v_kind := private.report_kind(v_report.target_type);
  if not private.reviewer_can(v_uid, v_kind, 'dismiss') then
    raise exception 'You are not allowed to dismiss this kind of report.';
  end if;

  select * into v_reason from public.moderation_reasons
   where code = p_reason and active and 'dismiss' = any (applies_to);
  if not found then raise exception 'Pick a reason from the list.'; end if;

  v_author := private.item_author(v_kind, v_report.target_id);
  if v_author = v_uid and private.top_reviewer_role(v_uid) <> 'creator' then
    raise exception 'This one is yours. Another reviewer will handle it.';
  end if;

  update public.reports set status = 'dismissed' where id = p_report_id;

  perform private.log_activity(
    v_uid, 'dismiss-report', 'report', p_report_id, v_author, p_reason,
    jsonb_build_object('reason_label', v_reason.label, 'report_target_type', v_report.target_type,
                       'report_target_id', v_report.target_id, 'report_reason', v_report.reason)
  );
end;
$$;
revoke execute on function public.dismiss_report(uuid, text) from public, anon;
grant execute on function public.dismiss_report(uuid, text) to authenticated;


create or replace function private.notify_report_filed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kind text := private.report_kind(new.target_type);
  v_status text := case when new.status = 'open' then 'open' else 'done' end;
  v_status_label text := case when new.status = 'open' then 'Open' else 'Done' end;
  v_urgent boolean := coalesce(new.urgent, false);
  v_body text := format(
    '%s (%s): a %s was reported (%s).',
    case when v_urgent then 'Urgent report' else 'New report' end,
    v_status_label,
    v_kind,
    new.reason
  );
  v_base_data jsonb := jsonb_build_object(
    'report_id', new.id,
    'target_type', new.target_type,
    'item_kind', v_kind,
    'reason', new.reason,
    'urgent', v_urgent,
    'report_status', v_status
  );
begin
  insert into public.notifications (user_id, body, kind, data)
  select
    recip.user_id,
    v_body,
    'report-filed',
    v_base_data || jsonb_build_object(
      'href',
      case
        when recip.top_role = 'creator' or new.target_type = 'user' then '/creator?report=' || new.id::text
        else '/mod?report=' || new.id::text
      end
    )
  from (
    select distinct on (r.user_id)
      r.user_id,
      r.role as top_role
    from public.user_roles r
    join public.profiles p on p.id = r.user_id
    where p.account_status = 'active'
      and (
        r.role = 'creator'
        or (r.role = 'watcher' and new.target_type <> 'user')
        or (r.role = 'deacon' and new.target_type in ('experience-post', 'comment', 'profile-picture'))
      )
    order by
      r.user_id,
      case r.role when 'creator' then 1 when 'watcher' then 2 else 3 end
  ) recip;
  return new;
end;
$$;
revoke execute on function private.notify_report_filed() from public, anon, authenticated;

drop trigger if exists reports_urgent_notify on public.reports;
drop trigger if exists reports_filed_notify on public.reports;
create trigger reports_filed_notify
  after insert on public.reports
  for each row execute function private.notify_report_filed();

-- Rewrite any existing report notifications that pointed to the old /watcher 404 route.
update public.notifications n
   set data = jsonb_set(
     n.data,
     '{href}',
     to_jsonb(
       case
         when n.data ->> 'target_type' = 'user'
           or exists (
             select 1 from public.user_roles ur
              where ur.user_id = n.user_id and ur.role = 'creator'
           )
         then '/creator'
         else '/mod'
       end
     )
   )
 where n.data ->> 'href' = '/watcher';


create or replace function public.list_user_warnings(p_user_id uuid)
returns table (
  id uuid,
  item_kind text,
  item_id uuid,
  reason_code text,
  level text,
  issued_role text,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can view account warnings.';
  end if;

  return query
  select w.id, w.item_kind, w.item_id, w.reason_code, w.level, w.issued_role, w.created_at
    from public.warnings w
   where w.user_id = p_user_id
     and w.undone_at is null
   order by w.created_at desc;
end;
$$;
revoke execute on function public.list_user_warnings(uuid) from public, anon;
grant execute on function public.list_user_warnings(uuid) to authenticated;


create or replace function public.remove_warning(p_warning_id uuid, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_warning public.warnings;
  v_red integer;
  v_log_id bigint;
begin
  if v_uid is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can remove warnings.';
  end if;

  select * into v_warning from public.warnings where id = p_warning_id for update;
  if not found or v_warning.undone_at is not null then
    raise exception 'That warning was already undone.';
  end if;

  update public.warnings
     set undone_at = now(), undone_by = v_uid
   where id = v_warning.id;

  select red into v_red from private.warning_counts(v_warning.user_id);
  if coalesce(v_red, 0) < 3 then
    update public.restrictions
       set lifted_at = now(), lifted_reason = 'A warning was withdrawn'
     where user_id = v_warning.user_id and lifted_at is null and ends_at > now();
  end if;

  select l.id into v_log_id
    from public.activity_log l
   where l.action = 'warn'
     and l.details ->> 'warning_id' = v_warning.id::text
     and l.undoes is null
     and not exists (select 1 from public.activity_log u where u.undoes = l.id)
   order by l.id desc
   limit 1;

  perform private.log_activity(
    v_uid,
    case when v_log_id is not null then 'undo' else 'remove-warning' end,
    v_warning.item_kind,
    v_warning.item_id,
    v_warning.user_id,
    v_warning.reason_code,
    jsonb_build_object(
      'undid_action', 'warn',
      'warning_id', v_warning.id,
      'level', v_warning.level,
      'note', nullif(btrim(coalesce(p_reason, '')), ''),
      'record_after', private.record_text(v_warning.user_id)
    ),
    v_log_id
  );

  insert into public.notifications (user_id, body, kind, data)
  values (
    v_warning.user_id,
    format('A warning was withdrawn. Your record is now: %s.', private.record_text(v_warning.user_id)),
    'warning-withdrawn',
    jsonb_build_object('warning_id', v_warning.id)
  );
end;
$$;
revoke execute on function public.remove_warning(uuid, text) from public, anon;
grant execute on function public.remove_warning(uuid, text) to authenticated;


create or replace function public.remove_notice(p_kind text, p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_tier text;
  v_prev public.item_notices;
  v_author uuid;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if p_kind not in ('file', 'post', 'comment') then raise exception 'Unknown kind of item.'; end if;
  if not private.reviewer_can(v_uid, p_kind, 'notice') then raise exception 'You are not allowed to change notices here.'; end if;

  select * into v_prev from public.item_notices where item_kind = p_kind and item_id = p_id;
  if not found then raise exception 'There is no notice to remove.'; end if;

  v_tier := private.top_reviewer_role(v_uid);
  if v_prev.tier = 'creator' and v_tier <> 'creator' then raise exception 'Only the Creator can remove this notice.'; end if;

  v_author := private.item_author(p_kind, p_id);
  if v_author = v_uid and v_tier <> 'creator' then
    raise exception 'This one is yours. Another reviewer will handle it.';
  end if;

  delete from public.item_notices where item_kind = p_kind and item_id = p_id;

  perform private.log_activity(
    v_uid, 'notice-removed', p_kind, p_id, v_author, null,
    jsonb_build_object('previous', jsonb_build_object('body', v_prev.body, 'tier', v_prev.tier, 'set_at', v_prev.set_at))
  );
end;
$$;
revoke execute on function public.remove_notice(text, uuid) from public, anon;
grant execute on function public.remove_notice(text, uuid) to authenticated;
