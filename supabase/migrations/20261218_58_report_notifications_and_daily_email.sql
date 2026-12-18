-- Migration 20261218_58: In-app report notifications (with Open/Done sync & Deacon scope)
-- and daily unresolved-reports email recipients RPC.
--
-- Rules:
--   1. Every submitted report notifies Creator, Watchers, and Deacons
--      (Deacons receive posts, comments, and profile pictures ONLY — never files or accounts).
--   2. Each report notification carries report_status ('open' | 'done') in data and body,
--      and stays automatically in sync whenever public.reports.status changes
--      (resolved, dismissed, or reopened on undo).
--   3. public.staff_report_email_targets() is service_role-only for the daily cron email.

create index if not exists notifications_report_id_idx
  on public.notifications ((data ->> 'report_id'))
  where kind = 'report-filed';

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
    'report_status', v_status
  );
begin
  insert into public.notifications (user_id, body, kind, data)
  select distinct r.user_id, v_body, 'report-filed', v_data
    from public.user_roles r
    join public.profiles p on p.id = r.user_id
   where p.account_status = 'active'
     and (
       r.role in ('creator', 'watcher')
       or (r.role = 'deacon' and new.target_type in ('experience-post', 'comment', 'profile-picture'))
     );
  return new;
end;
$$;
revoke execute on function private.notify_report_filed() from public, anon, authenticated;

-- Replace the older urgent-only trigger so urgent reports produce one unified report-filed
-- notification (with urgent: true and Open/Done status) instead of duplicates for the Creator.
drop trigger if exists reports_urgent_notify on public.reports;
drop trigger if exists reports_filed_notify on public.reports;
create trigger reports_filed_notify
  after insert on public.reports
  for each row execute function private.notify_report_filed();

create or replace function private.sync_report_notification_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text := case when new.status = 'open' then 'open' else 'done' end;
  v_status_label text := case when new.status = 'open' then '(Open)' else '(Done)' end;
begin
  update public.notifications
     set data = jsonb_set(coalesce(data, '{}'::jsonb), '{report_status}', to_jsonb(v_status), true),
         body = regexp_replace(body, '\((Open|Done)\)', v_status_label)
   where kind = 'report-filed'
     and data ->> 'report_id' = new.id::text;
  return new;
end;
$$;
revoke execute on function private.sync_report_notification_status() from public, anon, authenticated;

drop trigger if exists reports_status_sync_notify on public.reports;
create trigger reports_status_sync_notify
  after update of status on public.reports
  for each row
  when (old.status is distinct from new.status)
  execute function private.sync_report_notification_status();

-- Active staff recipients for the daily unresolved-reports email (service_role only).
-- Returns each staff member once with their highest reviewer role (creator > watcher > deacon).
create or replace function public.staff_report_email_targets()
returns table (user_id uuid, email text, language text, top_role text)
language sql
stable
security definer
set search_path = public
as $$
  select distinct on (p.id)
         p.id as user_id,
         u.email::text as email,
         p.language as language,
         r.role as top_role
    from public.user_roles r
    join public.profiles p on p.id = r.user_id
    join auth.users u on u.id = p.id
   where r.role in ('creator', 'watcher', 'deacon')
     and p.account_status = 'active'
     and u.email is not null
     and u.email_confirmed_at is not null
   order by p.id,
            case r.role when 'creator' then 1 when 'watcher' then 2 else 3 end;
$$;
revoke execute on function public.staff_report_email_targets() from public, anon, authenticated;
grant execute on function public.staff_report_email_targets() to service_role;
