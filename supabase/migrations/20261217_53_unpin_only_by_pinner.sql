-- Migration 20261217_53: only the person who pinned an item can unpin it (Dec 17, 2026).
-- Before: migration 43 let the Creator unpin anyone's pin (when the Creator panel was unlocked).
-- Now: only the pinner can unpin their own pin. The Creator, reviewers and moderators have no override.
-- Unpinning everything on a board (no item id) still removes only the caller's own pins.
-- Safe to run more than once.
-- Mirrors the end of supabase/schema.sql.
create or replace function public.unpin_my_item(p_board text, p_item_id uuid default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Not signed in.'; end if;
  if p_item_id is null then
    delete from public.verified_pins where user_id = v_uid and board = p_board;
    return;
  end if;
  if not exists (select 1 from public.verified_pins where board = p_board and item_id = p_item_id) then
    return;  -- already unpinned: nothing to do
  end if;
  if exists (select 1 from public.verified_pins where user_id = v_uid and board = p_board and item_id = p_item_id) then
    delete from public.verified_pins where user_id = v_uid and board = p_board and item_id = p_item_id;
  else
    raise exception 'Only the person who pinned it can unpin it.';
  end if;
end;
$$;
revoke execute on function public.unpin_my_item(text, uuid) from public, anon;
grant execute on function public.unpin_my_item(text, uuid) to authenticated;

-- The table itself has no insert, update or delete policy (only public select), so a member
-- cannot remove a pin directly through the API; pins change only through the two functions above.
