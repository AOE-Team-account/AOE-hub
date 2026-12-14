-- Watchers can lift suspensions (owner's choice, Dec 14 2026: "Make it that the watcher can also lift a suspension").
--
-- New function public.lift_suspension(p_user_id, p_note). Allowed for a reviewer whose role has the new
-- permission ('user', 'lift'): Watchers and the Creator (Deacons cannot). Same rules as suspend_account:
--   * two-step sign-in for Watchers (private.reviewer_can), an unlocked panel for the Creator,
--   * never on staff accounts (Watcher, Deacon, Creator) and never on yourself,
--   * at most 5 lifts per hour per person,
--   * only an account that is suspended now (not deleted, not active).
-- A Watcher cannot lift a suspension that the Creator put on (the Creator decides those).
-- Everything else in set_account_status (restore a deleted account, delete) stays Creator-only and unchanged.
-- The lift is logged as the undo of the suspension, so the activity log and undo history stay correct.
-- Safe to run twice.

alter table public.reviewer_permissions drop constraint if exists reviewer_permissions_action_check;
alter table public.reviewer_permissions add constraint reviewer_permissions_action_check
  check (action in ('view', 'notice', 'warn', 'delete', 'dismiss', 'suspend', 'lift'));

insert into public.reviewer_permissions (role, kind, action) values
  ('watcher', 'user', 'lift'),
  ('creator', 'user', 'lift')
on conflict do nothing;

create or replace function public.lift_suspension(p_user_id uuid, p_note text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_status text;
  v_by uuid;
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

  select account_status, account_status_by into v_status, v_by from public.profiles where id = p_user_id for update;
  if v_status is null then raise exception 'That person does not exist.'; end if;
  if v_status <> 'suspended' then raise exception 'That account is not suspended.'; end if;
  if not private.has_role(v_uid, 'creator') and v_by is not null and private.has_role(v_by, 'creator') then
    raise exception 'The Creator suspended this account, so only the Creator can lift it.';
  end if;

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
    perform private.notify_creators('A Watcher lifted a suspension. Open the Creator panel → Activity log to see it.',
                                    'suspension-lifted', jsonb_build_object('user_id', p_user_id));
  end if;
end;
$$;
revoke execute on function public.lift_suspension(uuid, text) from public, anon;
grant execute on function public.lift_suspension(uuid, text) to authenticated;
