-- Migration 20261218_56: the Creator account can comment, post and upload (owner decision, Dec 18, 2026).
-- Before, private.can_participate() refused the Creator ("The Creator never posts").
-- Only that role check is removed. The account must still be active and not restricted.
-- Watcher and Deacon accounts were never blocked by this function or by any other policy or trigger.
-- Rate limits, blocked-link checks and moderation stay as they are.

create or replace function private.can_participate(p_user uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select p_user is not null
     and private.author_is_active(p_user)
     and not private.is_restricted(p_user);
$$;
