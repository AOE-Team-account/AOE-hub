-- Timers end by themselves (Carita, 27 Nov 2026 5:04 PM): ban hash end without the
-- daily job, and weekly reminders for decisions that wait for the Creator.
-- Must run AFTER 12 (strikes), 13 (counter-notices) and 19. Safe to run more than once.
-- Mirrors supabase/schema.sql ("Every time-limited penalty or hold ends by itself").

alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public grant execute on functions to service_role;
alter default privileges for role postgres in schema private revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema private grant execute on functions to service_role;

-- ============================================================================
-- Every time-limited penalty or hold ends by itself (Carita, 27 Nov 2026 5:04 PM).
-- Each one has a stored end time (or a stored start time + a hub setting) and every
-- check compares it with now(). The daily job only tidies up (deletes old rows) and
-- sends reminders; it is never needed for a penalty to end.
--  * Ban hash: a ban with no end date given now ends ban_hash_retention_days (365)
--    after the account was closed. Before, it lasted until the daily purge deleted
--    the row.
--  * Decisions that stay with Carita (closing an account at the strike limit;
--    putting an item back after a counter-notice) are never automatic. The daily
--    job reminds the Creator every 7 days while they wait (policy_decision_reminders).
-- ============================================================================
create or replace function public.is_email_banned(p_email_hash text, p_hash_method text)
returns boolean
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  perform private.require_server();
  return exists (select 1 from public.account_ban_hashes
                  where email_hash = p_email_hash and hash_method = p_hash_method
                    and coalesce(ban_ends_at,
                                 closed_at + make_interval(days => private.int_setting('ban_hash_retention_days', 1095, 365, 36500)))
                        > now());
end;
$$;

-- Server only (daily job): reminders for decisions that wait for the Creator. Sent
-- again every 7 days while still waiting. No personal details in the text.
create or replace function public.policy_decision_reminders()
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  r record;
  v_strikes integer := 0;
  v_restore integer := 0;
  v_limit integer := private.int_setting('copyright_strike_limit', 3, 1, 100);
begin
  perform private.require_server();
  for r in select p.id, private.active_strike_count(p.id) as n
             from public.profiles p
            where p.account_status <> 'deleted'
              and private.active_strike_count(p.id) >= v_limit
              and not exists (select 1 from public.notifications x
                               where x.kind = 'copyright-strike-limit' and x.data ->> 'user_id' = p.id::text
                                 and x.created_at > now() - interval '7 days') loop
    perform private.notify_creators('A member is at the copyright strike limit and waits for your decision. Open the Creator panel.',
      'copyright-strike-limit', jsonb_build_object('user_id', r.id, 'active_strikes', r.n));
    v_strikes := v_strikes + 1;
  end loop;
  for r in select c.id, c.notice_id, c.restore_latest_at from public.counter_notices c
            where c.status = 'forwarded' and now() > c.restore_latest_at
              and not exists (select 1 from public.notifications x
                               where x.kind = 'counter-notice-restore-overdue' and x.data ->> 'counter_notice_id' = c.id::text
                                 and x.created_at > now() - interval '7 days') loop
    perform private.notify_creators('A counter-notice restore date has passed. Check for a court action, then put the item back or close the case.',
      'counter-notice-restore-overdue', jsonb_build_object('counter_notice_id', r.id, 'notice_id', r.notice_id, 'restore_latest_at', r.restore_latest_at));
    v_restore := v_restore + 1;
  end loop;
  return jsonb_build_object('strike_limit_reminders', v_strikes, 'restore_overdue_reminders', v_restore);
end;
$$;

revoke execute on function public.is_email_banned(text, text) from public, anon, authenticated;
grant execute on function public.is_email_banned(text, text) to service_role;
revoke execute on function public.policy_decision_reminders() from public, anon, authenticated;
grant execute on function public.policy_decision_reminders() to service_role;


-- Check (expect f): select has_function_privilege('authenticated', 'public.policy_decision_reminders()', 'execute');
