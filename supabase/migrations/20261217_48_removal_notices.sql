-- Migration 20261217_48: neutral removal notices and the appeal route (Dec 17, 2026).
-- A removed post, comment or file: the author is told it was removed under the AOEhub Terms of Use, how to
-- contact us, and how to appeal (reply or email within 6 months, Terms 8.3). The reason is no longer named.
-- An account closed by the Creator: the person gets a notice (they cannot sign in any more, so it is kept for
-- the record and for any later contact). Copyright removals keep the existing copyright flow.

create or replace function public.soft_delete_item(p_kind text, p_id uuid, p_reason text)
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
  v_reports uuid[];
  v_report_type text;
  v_label text;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if p_kind not in ('file', 'post', 'comment') then raise exception 'Unknown kind of item.'; end if;
  if not private.reviewer_can(v_uid, p_kind, 'delete') then
    raise exception 'You are not allowed to delete this kind of item.';
  end if;

  select * into v_reason from public.moderation_reasons
   where code = p_reason and active and 'delete' = any (applies_to);
  if not found then raise exception 'Pick a reason from the list.'; end if;

  if p_kind = 'file' then
    select author_id, to_jsonb(t) into v_author, v_row from public.file_posts t where id = p_id and deleted_at is null;
  elsif p_kind = 'post' then
    select author_id, to_jsonb(t) into v_author, v_row from public.experience_posts t where id = p_id and deleted_at is null;
  else
    select author_id, to_jsonb(t) into v_author, v_row from public.comments t where id = p_id and deleted_at is null;
  end if;
  if v_row is null then raise exception 'That item does not exist or is already deleted.'; end if;

  -- No self-review: you may see reports about your own item but never act on it.
  if v_author = v_uid then
    raise exception 'This one is yours. Another reviewer will handle it.';
  end if;

  if p_kind = 'file' then
    update public.file_posts set deleted_at = now(), deleted_by = v_uid, deleted_reason = p_reason where id = p_id;
    delete from public.kb_documents where source_type = 'file-post' and source_id = p_id;
  elsif p_kind = 'post' then
    update public.experience_posts set deleted_at = now(), deleted_by = v_uid, deleted_reason = p_reason where id = p_id;
    delete from public.kb_documents where source_type = 'experience-post' and source_id = p_id;
  else
    update public.comments set deleted_at = now(), deleted_by = v_uid, deleted_reason = p_reason where id = p_id;
  end if;

  -- Reports about it are settled by this deletion; remember which, so undoing
  -- the deletion can reopen exactly those.
  perform private.clear_pins_for_item(p_kind, p_id);
  if p_kind = 'comment' then perform private.drop_kb_for_comment(p_id); end if;
  if p_kind = 'post' then perform private.drop_kb_answers_on_post(p_id); end if;
  v_report_type := case p_kind when 'file' then 'file' when 'post' then 'experience-post' else 'comment' end;
  select coalesce(array_agg(id), '{}') into v_reports
    from public.reports where target_type = v_report_type and target_id = p_id and status = 'open';
  update public.reports set status = 'resolved' where id = any (v_reports);

  perform private.log_activity(
    v_uid, 'delete', p_kind, p_id, v_author, p_reason,
    jsonb_build_object('reason_label', v_reason.label, 'resolved_reports', to_jsonb(v_reports), 'snapshot', v_row)
  );

  v_label := case p_kind when 'file' then 'file' when 'post' then 'post' else 'comment' end;
  insert into public.notifications (user_id, body, kind, data)
  values (
    v_author,
    'Your content was removed under the AOEhub Terms of Use. If you have questions, contact info@aoe.name. You may ask us to review this by replying to this message or emailing info@aoe.name within 6 months (Terms of Use, section 8.3).',
    'content-removed',
    jsonb_build_object('item_kind', p_kind, 'reason', p_reason)
  );
end;
$$;

-- Account closed by the Creator: neutral notice about repeated spam.
create or replace function public.set_account_status(p_user_id uuid, p_status text, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_old text;
  v_profile jsonb;
  v_prior bigint;
begin
  if v_uid is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.'; end if;
  if p_status not in ('active', 'deleted') then raise exception 'Unknown status.'; end if;
  if p_user_id = v_uid then raise exception 'You cannot change your own account here.'; end if;
  if p_status = 'deleted' and private.has_role(p_user_id, 'creator') then raise exception 'The Creator account cannot be deleted here.'; end if;

  select to_jsonb(p) into v_profile from public.profiles p where id = p_user_id;
  v_old := private.apply_account_status(v_uid, p_user_id, p_status, p_reason);
  if v_old = p_status then return; end if;

  if p_status = 'deleted' then
    perform private.log_activity(v_uid, 'delete-account', 'user', p_user_id, p_user_id, null,
                                 jsonb_build_object('from', v_old, 'by', 'creator', 'profile', v_profile));
    insert into public.notifications (user_id, body, kind, data)
    values (p_user_id,
            'Your account was closed under the AOEhub Terms of Use because of repeated spam. If you have questions, contact info@aoe.name. You may ask us to review this by replying to this message or emailing info@aoe.name within 6 months (Terms of Use, section 8.3).',
            'account-closed-spam', '{}'::jsonb);
  else
    -- Lifting a suspension or restoring a deleted account IS the undo of it.
    select l.id into v_prior from public.activity_log l
     where l.target_kind = 'user' and l.target_id = p_user_id and l.action in ('suspend', 'delete-account')
       and not exists (select 1 from public.activity_log u where u.undoes = l.id)
     order by l.id desc limit 1;
    if v_prior is not null then
      perform private.log_activity(v_uid, 'undo', 'user', p_user_id, p_user_id, null,
                                   jsonb_build_object('undid_action', (select action from public.activity_log where id = v_prior)), v_prior);
    else
      perform private.log_activity(v_uid, 'restore-account', 'user', p_user_id, p_user_id, null, jsonb_build_object('from', v_old));
    end if;
    insert into public.notifications (user_id, body, kind, data)
    values (p_user_id, case when v_old = 'suspended' then 'Your suspension was lifted. You can use your account again.'
                            else 'Your account was restored.' end,
            'account-restored', jsonb_build_object('from', v_old));
  end if;
end;
$$;

-- The author of an item hidden after a copyright notice can read a copy of that notice (the work named, the
-- address reported, and the claimant's name; never the claimant's email, address or phone).
create or replace function public.my_copyright_notice_copy(p_notice uuid)
returns table (claimant_name text, rights_holder text, original_work text, infringing_url text, received_at timestamptz)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null then return; end if;
  return query
    select n.claimant_name, n.rights_holder, n.original_work, n.infringing_url, n.created_at
      from public.takedown_notices n
     where n.id = p_notice
       and exists (select 1 from public.notifications f
                    where f.user_id = auth.uid() and f.kind = 'copyright-removed' and f.data ->> 'notice_id' = p_notice::text);
end;
$$;
revoke execute on function public.my_copyright_notice_copy(uuid) from public, anon;
grant execute on function public.my_copyright_notice_copy(uuid) to authenticated;
