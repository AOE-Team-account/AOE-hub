-- Migration 20261217_43: unpinning says why it did not work (Dec 17, 2026, item 15).
-- Before: when the Creator tried to unpin someone else's pin while the Creator panel had locked (30 minutes
-- without use), unpin_my_item quietly deleted nothing, so the pin looked impossible to remove.
-- Now: the person who pinned it can always unpin it; the Creator can unpin anyone's pin when the panel is
-- unlocked and gets "Unlock the Creator panel first." when it is not; anyone else gets a clear refusal.
-- Unpinning everything on a board (no item id) is unchanged.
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
  elsif private.has_role(v_uid, 'creator') then
    if not private.creator_unlocked(true) then
      raise exception 'Unlock the Creator panel first.';
    end if;
    delete from public.verified_pins where board = p_board and item_id = p_item_id;
  else
    raise exception 'Only the person who pinned it or the Creator can unpin it.';
  end if;
end;
$$;
revoke execute on function public.unpin_my_item(text, uuid) from public, anon;
grant execute on function public.unpin_my_item(text, uuid) to authenticated;
