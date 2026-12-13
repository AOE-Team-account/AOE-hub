-- Two-step sign-in (and an unlocked Creator panel) for three reviewer actions.
--
-- report_to_creator, warning_summaries and decide_appeal only checked that the
-- caller was a reviewer. They now follow the same rule as private.reviewer_can:
-- a Watcher or Deacon must have finished two-step sign-in (while the hub setting
-- require_2fa_staff is on, which is the default), and the Creator must have
-- unlocked the Creator panel. Nothing else in the three functions changes.
-- create or replace keeps the existing grants. Safe to run twice.

create or replace function public.report_to_creator(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_red integer;
begin
  if v_uid is null or not (private.has_role(v_uid, 'watcher') or private.has_role(v_uid, 'deacon')) then
    raise exception 'Only a Watcher or Deacon can report an account to the Creator.';
  end if;
  -- Two-step sign-in for staff (same rule as private.reviewer_can).
  if private.setting_true('require_2fa_staff') and not private.is_aal2() then
    raise exception 'Finish two-step sign-in first.';
  end if;
  if p_user_id = v_uid then raise exception 'You cannot report yourself.'; end if;
  select red into v_red from private.warning_counts(p_user_id);
  if v_red < 5 then raise exception 'An account can be reported to the Creator once it has 5 red warnings.'; end if;
  if exists (select 1 from public.account_referrals where user_id = p_user_id and status = 'open') then
    raise exception 'This account has already been reported.';
  end if;

  insert into public.account_referrals (user_id, reported_by) values (p_user_id, v_uid);
  perform private.log_activity(v_uid, 'report-to-creator', 'user', p_user_id, p_user_id, null,
                               jsonb_build_object('record', private.record_text(p_user_id)));
  perform private.notify_creators('An account was reported to you at 5 red warnings. Open the Creator panel → Accounts.',
                                  'account-referral', jsonb_build_object('user_id', p_user_id));
end;
$$;

create or replace function public.warning_summaries(p_user_ids uuid[])
returns table (user_id uuid, green integer, yellow integer, red integer, restricted boolean, account_status text)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.is_reviewer(auth.uid()) then raise exception 'Reviewers only.'; end if;
  -- Two-step sign-in for staff, and an unlocked Creator panel (same rules as private.reviewer_can).
  if private.has_role(auth.uid(), 'creator') then
    if not private.creator_unlocked(false) then raise exception 'Unlock the Creator panel first.'; end if;
  elsif private.setting_true('require_2fa_staff') and not private.is_aal2() then
    raise exception 'Finish two-step sign-in first.';
  end if;
  return query
    select p.id, c.green, c.yellow, c.red, private.is_restricted(p.id), p.account_status
      from public.profiles p, lateral private.warning_counts(p.id) c
     where p.id = any (p_user_ids);
end;
$$;

create or replace function public.decide_appeal(p_id uuid, p_decision text, p_note text)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_a public.appeals;
  v_log bigint;
  v_creator boolean := false;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_uid is null or not private.is_reviewer(v_uid) then raise exception 'Not allowed.'; end if;
  -- Two-step sign-in for staff, and an unlocked Creator panel (same rules as private.reviewer_can).
  if private.has_role(v_uid, 'creator') then
    if not private.creator_unlocked(false) then raise exception 'Unlock the Creator panel first.'; end if;
  elsif private.setting_true('require_2fa_staff') and not private.is_aal2() then
    raise exception 'Finish two-step sign-in first.';
  end if;
  if p_decision not in ('uphold', 'recommend', 'overturn') then raise exception 'Unknown decision.'; end if;
  if v_note is not null and char_length(v_note) > 500 then raise exception 'Keep the note under 500 characters.'; end if;
  select * into v_a from public.appeals where id = p_id and status in ('open', 'recommend-overturn') for update;
  if not found then raise exception 'That appeal is already decided.'; end if;
  if not private.can_handle_appeal(v_uid, v_a.kind, v_a.user_id, v_a.subject_id) then raise exception 'You cannot handle this appeal.'; end if;
  v_creator := private.creator_unlocked(true);

  if p_decision = 'recommend' then
    if v_creator then raise exception 'The Creator decides directly.'; end if;
    if v_a.kind = 'other' then raise exception 'Only the Creator handles this kind of appeal.'; end if;
    update public.appeals set status = 'recommend-overturn', decided_by = v_uid, decided_role = private.top_reviewer_role(v_uid), decided_at = now(), decision_note = v_note where id = p_id;
    perform private.log_activity(v_uid, 'appeal-decided', 'user', v_a.user_id, v_a.user_id, null, jsonb_build_object('appeal_id', p_id, 'decision', 'recommend'));
    return;
  end if;

  if p_decision = 'overturn' then
    if not v_creator then raise exception 'Only the Creator can overturn a decision.'; end if;
    if v_a.kind = 'warning' then
      select l.id into v_log from public.activity_log l
       where l.action = 'warn' and (l.details ->> 'warning_id') = v_a.subject_id::text
         and not exists (select 1 from public.activity_log u where u.undoes = l.id)
       order by l.id desc limit 1;
      if v_log is null then raise exception 'That warning was already undone.'; end if;
      perform public.undo_activity(v_log);
    elsif v_a.kind = 'restriction' then
      update public.restrictions set lifted_at = now(), lifted_reason = 'Appeal accepted by the Creator' where id = v_a.subject_id and lifted_at is null;
      insert into public.notifications (user_id, body, kind, data) values (v_a.user_id, 'Your restriction was lifted.', 'restriction-lifted', '{}'::jsonb);
    end if;
  elsif not (v_creator or private.is_reviewer(v_uid)) then
    raise exception 'Not allowed.';
  end if;

  update public.appeals
     set status = case p_decision when 'overturn' then 'overturned' else 'upheld' end,
         decided_by = v_uid, decided_role = private.top_reviewer_role(v_uid), decided_at = now(), decision_note = v_note
   where id = p_id;
  insert into public.notifications (user_id, body, kind, data)
  values (v_a.user_id,
          case p_decision when 'overturn' then 'Your appeal was accepted.' else 'Your appeal was reviewed and the decision stands.' end
            || coalesce(' ' || v_note, ''),
          'appeal-decided', jsonb_build_object('appeal_id', p_id, 'decision', p_decision));
  perform private.log_activity(v_uid, 'appeal-decided', 'user', v_a.user_id, v_a.user_id, null, jsonb_build_object('appeal_id', p_id, 'decision', p_decision));
end;
$$;
