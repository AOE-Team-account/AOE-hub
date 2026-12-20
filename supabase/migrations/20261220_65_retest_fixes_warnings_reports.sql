-- Migration 65: Live retest fixes for warnings & reports (1f4c92b follow-up)
-- 1. Account reports (target_type = 'user') notify Creator ONLY (exclude Watchers).
-- 2. Warning bell notifications include href = '/appeal'.
-- 3. Reaching 5 Red warnings automatically creates an open account_referral and notifies Creator.

create or replace function private.notify_report_filed()
returns trigger
language plpgsql
security definer
set search_path = public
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
  v_data jsonb := jsonb_build_object(
    'report_id', new.id,
    'target_type', new.target_type,
    'item_kind', v_kind,
    'reason', new.reason,
    'urgent', v_urgent,
    'report_status', v_status,
    'href', case when new.target_type = 'user' then '/creator' else '/watcher' end
  );
begin
  insert into public.notifications (user_id, body, kind, data)
  select distinct r.user_id, v_body, 'report-filed', v_data
    from public.user_roles r
    join public.profiles p on p.id = r.user_id
   where p.account_status = 'active'
     and (
       r.role = 'creator'
       or (r.role = 'watcher' and new.target_type <> 'user')
       or (r.role = 'deacon' and new.target_type in ('experience-post', 'comment', 'profile-picture'))
     );
  return new;
end;
$$;
revoke execute on function private.notify_report_filed() from public, anon, authenticated;

drop trigger if exists reports_urgent_notify on public.reports;
drop trigger if exists reports_filed_notify on public.reports;
create trigger reports_filed_notify
  after insert on public.reports
  for each row execute function private.notify_report_filed();


create or replace function public.warn_user(p_kind text, p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_author uuid;
  v_row jsonb;
  v_reason public.moderation_reasons;
  v_before integer;
  v_after integer;
  v_warning uuid;
  v_reports uuid[];
  v_restricted boolean := false;
  v_body text;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if p_kind not in ('file', 'post', 'comment') then raise exception 'Unknown kind of item.'; end if;
  if not private.reviewer_can(v_uid, p_kind, 'warn') then raise exception 'You are not allowed to warn about this kind of item.'; end if;

  select * into v_reason from public.moderation_reasons
   where code = p_reason and active and 'warn' = any (applies_to) and level is not null;
  if not found then raise exception 'Pick a reason from the list.'; end if;

  select o_author, o_row into v_author, v_row from private.item_snapshot(p_kind, p_id);
  if v_author = v_uid then raise exception 'This one is yours. Another reviewer will handle it.'; end if;

  select red into v_before from private.warning_counts(v_author);

  insert into public.warnings (user_id, item_kind, item_id, reason_code, level, issued_by, issued_role, snapshot)
  values (v_author, p_kind, p_id, p_reason, v_reason.level, v_uid, private.top_reviewer_role(v_uid), v_row)
  returning id into v_warning;

  select red into v_after from private.warning_counts(v_author);
  v_reports := private.settle_reports(p_kind, p_id);
  perform private.clear_pins_for_item(p_kind, p_id);

  -- Crossing 3 red starts the one-week restriction, once.
  if coalesce(v_before, 0) < 3 and v_after >= 3 then
    insert into public.restrictions (user_id, caused_by_warning, set_by, ends_at)
    values (v_author, v_warning, v_uid, now() + interval '7 days');
    v_restricted := true;
  end if;

  -- Crossing 5 red automatically refers the account to the Creator and alerts Creator.
  if coalesce(v_before, 0) < 5 and v_after >= 5 then
    if not exists (select 1 from public.account_referrals where user_id = v_author and status = 'open') then
      insert into public.account_referrals (user_id, reported_by) values (v_author, v_uid);
    end if;
    perform private.notify_creators(
      'An account reached 5 red warnings. Open the Creator panel → Accounts.',
      'account-referral',
      jsonb_build_object('user_id', v_author, 'red_count', v_after, 'href', '/creator')
    );
  end if;

  perform private.log_activity(
    v_uid, 'warn', p_kind, p_id, v_author, p_reason,
    jsonb_build_object('warning_id', v_warning, 'level', v_reason.level, 'reason_label', v_reason.label,
                       'resolved_reports', to_jsonb(v_reports), 'snapshot', v_row,
                       'record_after', private.record_text(v_author), 'restriction_started', v_restricted)
  );

  v_body := format('You received a %s warning: %s. Your record: %s. Repeated warnings lead to restrictions.',
                   v_reason.level, v_reason.label, private.record_text(v_author));
  if v_restricted then
    v_body := v_body || ' Your account is restricted for one week: you can read and download, but not post, upload or comment.';
  end if;
  insert into public.notifications (user_id, body, kind, data)
  values (
    v_author,
    v_body,
    'warning',
    jsonb_build_object('level', v_reason.level, 'reason', p_reason, 'restricted', v_restricted, 'href', '/appeal')
  );
end;
$$;
