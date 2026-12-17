-- Migration 51 (Dec 17, 2026): tester's signed-in round, part 2.
--  (10) Authors can delete their own comments: delete_my_comment(id) moves the
--       comment to the trash (soft delete), the same way posts are kept when
--       they are reported. Only the author may do it.
--  (12) A report must point at something that exists: a trigger refuses a
--       report about a made-up file, post, comment, user or profile picture.
--  (14) file_copyright_appeal: a removal appeal about anything that is not the
--       member's own removed item gets one generic answer.
--       dismiss_report: a person who may not dismiss reports is refused before
--       the function says whether the report exists.
-- Safe to run more than once. Mirrors the end of supabase/schema.sql.

-- (10) ------------------------------------------------------------------
create or replace function public.delete_my_comment(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_author uuid;
begin
  if v_uid is null then raise exception 'Sign in required.' using errcode = '42501'; end if;
  select author_id into v_author from public.comments where id = p_id and deleted_at is null;
  -- Same answer for "not there" and "not yours".
  if v_author is null or v_author <> v_uid then
    raise exception 'That is not yours.' using errcode = '42501';
  end if;
  -- Same rule as writing: an account that is suspended or restricted cannot act.
  if not private.can_participate(v_uid) then
    raise exception 'This account cannot do that right now.' using errcode = '42501';
  end if;
  update public.comments
     set deleted_at = now(), deleted_by = v_uid, deleted_reason = 'author-deleted'
   where id = p_id and author_id = v_uid and deleted_at is null;
  perform private.drop_kb_for_comment(p_id);
end;
$$;
revoke execute on function public.delete_my_comment(uuid) from public, anon;
grant execute on function public.delete_my_comment(uuid) to authenticated;

-- (12) ------------------------------------------------------------------
create or replace function private.report_target_exists()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ok boolean;
begin
  if new.target_type = 'file' then
    select exists (select 1 from public.file_posts where id = new.target_id) into v_ok;
  elsif new.target_type = 'experience-post' then
    select exists (select 1 from public.experience_posts where id = new.target_id) into v_ok;
  elsif new.target_type = 'comment' then
    select exists (select 1 from public.comments where id = new.target_id) into v_ok;
  elsif new.target_type in ('user', 'profile-picture') then
    select exists (select 1 from public.profiles where id = new.target_id) into v_ok;
  else
    v_ok := false;
  end if;
  if not v_ok then
    raise exception 'That item does not exist.' using errcode = '23503';
  end if;
  return new;
end;
$$;
revoke execute on function private.report_target_exists() from public, anon, authenticated;
drop trigger if exists reports_target_exists on public.reports;
create trigger reports_target_exists
  before insert on public.reports
  for each row execute function private.report_target_exists();

-- (14) ------------------------------------------------------------------
create or replace function public.file_copyright_appeal(p_user uuid, p_subject text, p_subject_id uuid, p_message text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from timestamptz;
  v_notice uuid;
  v_strike uuid;
  v_end timestamptz;
  v_id uuid;
begin
  perform private.require_server();
  if p_user is null then raise exception 'Sign in required.' using errcode = '42501'; end if;
  if p_message is null or char_length(btrim(p_message)) not between 10 and 3000 then
    raise exception 'Please explain in 10 to 3,000 characters.' using errcode = '22023';
  end if;
  if (select count(*) from public.copyright_appeals where user_id = p_user and created_at > now() - interval '1 day') >= 3 then
    raise exception 'You have sent several appeals today. Please wait a day.' using errcode = '22023';
  end if;
  if p_subject = 'strike' then
    select created_at, notice_id, id into v_from, v_notice, v_strike from public.copyright_strikes
     where id = p_subject_id and user_id = p_user and cleared_at is null;
    if v_from is null then raise exception 'That strike is not on your record.' using errcode = '22023'; end if;
  elsif p_subject = 'removal' then
    -- The ownership check is part of this lookup. Whatever the reason (no such
    -- notice, not removed, someone else's item), the answer is the same.
    select s.changed_at, s.notice_id into v_from, v_notice from public.content_states s
      join public.takedown_notices n on n.id = s.notice_id
     where s.notice_id = p_subject_id and s.state = 'removed' and s.target_type = n.target_type and s.target_id = n.target_id
       and private.item_author(case n.target_type when 'experience-post' then 'post' else n.target_type end, n.target_id) = p_user;
    if v_from is null then raise exception 'This appeal cannot be sent for that item.' using errcode = '22023'; end if;
  else
    raise exception 'Unknown kind of appeal.' using errcode = '22023';
  end if;
  v_end := private.appeal_window_end(v_from);
  if now() > v_end then raise exception 'The time to appeal this decision has ended.' using errcode = '22023'; end if;
  begin
    insert into public.copyright_appeals (appellant, user_id, subject, notice_id, strike_id, message, window_ends_at)
    values ('member', p_user, p_subject, v_notice, v_strike, btrim(p_message), v_end) returning id into v_id;
  exception when unique_violation then
    raise exception 'You already have an appeal open for this.' using errcode = '23505';
  end;
  perform private.notify_creators('A copyright appeal arrived.', 'copyright-appeal', jsonb_build_object('appeal_id', v_id));
  return jsonb_build_object('id', v_id, 'window_ends_at', v_end);
end;
$$;

create or replace function public.dismiss_report(p_report_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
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
  if v_author = v_uid then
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
