-- Answerer and Verified pins (Carita via Robin, 14 Dec 2026).
-- NOT APPLIED to any database. Needs Carita's yes. Goes live TOGETHER with the code of this branch
-- (pin tick-box on the new post and new file pages, the pins card on the profile, the pinned area on the boards).
-- Safe to run more than once. Mirrors nothing in supabase/schema.sql yet: append this file there when the branch is merged.
--  * Before: only Verified members could pin, ONE post and ONE file (table verified_pins, key user + board).
--  * Now: Answerers AND Verified members can pin their own posts and files, up to the cap below IN TOTAL
--    (setting member_pins_max in hub_settings, default 3, between 1 and 10). Key is user + board + item.
--  * Unpin: members unpin their own pins; the Creator (unlocked) can unpin anyone's pin.
--  * When someone loses their LAST badge role (Answerer or Verified), all their pins are removed.
--  * RLS is unchanged: everyone can read the pins; nobody can write them except through these functions.

alter table public.verified_pins drop constraint if exists verified_pins_pkey;
alter table public.verified_pins add constraint verified_pins_pkey primary key (user_id, board, item_id);
create index if not exists verified_pins_board_pinned_at_idx on public.verified_pins (board, pinned_at desc);

create or replace function public.pin_my_item(p_board text, p_item_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_max integer := private.int_setting('member_pins_max', 3, 1, 10);
begin
  if v_uid is null or not (private.has_role(v_uid, 'verified') or private.has_role(v_uid, 'answerer')) then
    raise exception 'Only Answerers and Verified members can pin here.';
  end if;
  if p_board not in ('file', 'post') then raise exception 'Unknown board.'; end if;
  if private.item_author(p_board, p_item_id) is distinct from v_uid then raise exception 'You can only pin your own items.'; end if;
  if (p_board = 'file' and not exists (select 1 from public.file_posts where id = p_item_id and deleted_at is null))
     or (p_board = 'post' and not exists (select 1 from public.experience_posts where id = p_item_id and deleted_at is null and board = 'experience')) then
    raise exception 'That item is not available.';
  end if;
  if exists (select 1 from public.item_notices where item_kind = p_board and item_id = p_item_id) then
    raise exception 'An item with a notice cannot be pinned.';
  end if;
  if exists (select 1 from public.warnings where item_kind = p_board and item_id = p_item_id and undone_at is null) then
    raise exception 'An item that received a warning cannot be pinned.';
  end if;

  -- One pin at a time per person (two quick taps cannot get past the cap).
  perform pg_advisory_xact_lock(hashtext('verified_pins:' || v_uid::text));
  if exists (select 1 from public.verified_pins where user_id = v_uid and board = p_board and item_id = p_item_id) then
    return;  -- already pinned: nothing to do
  end if;
  if (select count(*) from public.verified_pins where user_id = v_uid) >= v_max then
    raise exception 'You can pin up to % items. Unpin one first.', v_max;
  end if;
  insert into public.verified_pins (user_id, board, item_id) values (v_uid, p_board, p_item_id);
end;
$$;

-- p_item_id null = remove all of the caller's own pins on that board (the old one-argument behaviour).
-- The Creator (unlocked) can remove anyone's pin on a given item.
drop function if exists public.unpin_my_item(text);
create or replace function public.unpin_my_item(p_board text, p_item_id uuid default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  if p_item_id is null then
    delete from public.verified_pins where user_id = v_uid and board = p_board;
  elsif private.creator_unlocked(true) then
    delete from public.verified_pins where board = p_board and item_id = p_item_id;
  else
    delete from public.verified_pins where user_id = v_uid and board = p_board and item_id = p_item_id;
  end if;
end;
$$;

revoke execute on function public.pin_my_item(text, uuid) from public, anon;
revoke execute on function public.unpin_my_item(text, uuid) from public, anon;
grant execute on function public.pin_my_item(text, uuid) to authenticated;
grant execute on function public.unpin_my_item(text, uuid) to authenticated;

-- Losing the last badge role (Answerer or Verified) removes every pin the person had.
create or replace function private.clear_pins_when_badge_lost()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.user_roles where user_id = old.user_id and role in ('answerer', 'verified')) then
    delete from public.verified_pins where user_id = old.user_id;
  end if;
  return old;
end;
$$;
revoke execute on function private.clear_pins_when_badge_lost() from public, anon, authenticated;

drop trigger if exists user_roles_clear_pins on public.user_roles;
create trigger user_roles_clear_pins after delete on public.user_roles
  for each row when (old.role in ('answerer', 'verified')) execute function private.clear_pins_when_badge_lost();

-- The Creator's "take a role away" used to delete the person's pins whenever the Verified role was removed,
-- even if they were still an Answerer. Replaced: same function, only that deletion is removed; pins now
-- clear only when the person has lost BOTH badge roles (trigger above).
create or replace function public.revoke_role(p_user_id uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_def public.role_definitions;
  v_n integer;
begin
  if v_uid is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can take roles away.';
  end if;
  select * into v_def from public.role_definitions where code = p_role;
  if not found or p_role = 'creator' then raise exception 'That role cannot be removed here.'; end if;

  delete from public.user_roles where user_id = p_user_id and role = p_role;
  get diagnostics v_n = row_count;
  if v_n = 0 then return; end if;

  -- (Changed in migration 40: pins are NOT cleared here. The trigger user_roles_clear_pins clears them
  --  only when the person no longer holds either the Answerer or the Verified badge.)
  -- Their answers stop feeding the AI at once; if they still hold the other
  -- badge role, the next index run puts them back.
  if p_role in ('answerer', 'verified') then
    perform private.drop_kb_answers_by(p_user_id);
  end if;
  perform private.log_activity(v_uid, 'role-revoked', 'user', p_user_id, p_user_id, null, jsonb_build_object('role', p_role));
  insert into public.notifications (user_id, body, kind, data)
  values (p_user_id, format('The Creator has removed your %s role. Your account stays as it is.', v_def.label),
          'role-revoked', jsonb_build_object('role', p_role));
end;
$$;
