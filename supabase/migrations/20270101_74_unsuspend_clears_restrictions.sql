-- Owner decision: lifting a suspension also ends the posting restrictions that are still active.
-- Only the active limit ends. Warnings, restrictions and moderation history stay recorded,
-- and warning counts used for escalation are not changed.
-- A trigger covers every unsuspend path: public.lift_suspension, public.set_account_status
-- (Creator panel) and public.undo_activity. It runs in the same transaction.
-- Restoring a deleted account does not change its restrictions.
-- Safe to run twice. Apply only with the owner's yes, after a backup.

begin;
set local lock_timeout = '5s';

create or replace function private.clear_restrictions_on_unsuspend()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.restrictions;
begin
  for r in
    select * from public.restrictions
     where user_id = new.id and lifted_at is null and ends_at > now()
     order by started_at, id
     for update
  loop
    update public.restrictions
       set ends_at = now(),
           lifted_at = now(),
           lifted_reason = 'restriction cleared on unsuspend'
     where id = r.id;

    perform private.log_activity(
      coalesce(auth.uid(), new.account_status_by),
      'restriction-cleared',
      'user', new.id, new.id, null,
      jsonb_build_object(
        'note', 'restriction cleared on unsuspend',
        'restriction_id', r.id,
        'original_ends_at', r.ends_at,
        'ended_at', now()
      )
    );
  end loop;
  return new;
end;
$$;

revoke all on function private.clear_restrictions_on_unsuspend() from public, anon, authenticated;

drop trigger if exists profiles_clear_restrictions_on_unsuspend on public.profiles;
create trigger profiles_clear_restrictions_on_unsuspend
  after update of account_status on public.profiles
  for each row
  when (old.account_status = 'suspended' and new.account_status = 'active')
  execute function private.clear_restrictions_on_unsuspend();

commit;
