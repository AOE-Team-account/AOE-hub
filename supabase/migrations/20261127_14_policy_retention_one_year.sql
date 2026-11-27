-- Moderation retention to 1 year (Carita, 27 Nov 2026, 16:34; Leo's rules section
-- 0.5). Run AFTER 11, 12 and 13. Changes their retention settings from 1095 to 365
-- days (never overwrites a value Carita already changed), and makes item 3's
-- records count their year from the account's closing day (members) or our
-- decision (notice senders). Safe to run more than once. Mirrors
-- supabase/schema.sql (the two sections after the item 3 section).

-- ============================================================================
-- Moderation retention: 1 year after the account closes (Carita's decision,
-- 27 Nov 2026, 16:34). Sets the four retention settings from the old default
-- 1095 days to 365. A value Carita already changed by hand is left alone. The
-- 365-day floor in the purge functions stays. (If a setting row is missing, the
-- purge functions fall back to 1095, so nothing is ever deleted too early.)
-- ============================================================================
update public.hub_settings set value = '365'::jsonb
 where key in ('consent_retention_after_close_days', 'copyright_strike_retention_after_close_days',
               'ban_hash_retention_days', 'takedown_record_retention_days')
   and value = '1095'::jsonb;

-- Leo's rules, section 0.5 (27 Nov 2026): notice and decision records are kept while
-- the member's account is open and for 1 year after it closes; for people without
-- an account (notice senders), 1 year after our decision. The item 3 tables have no
-- foreign key to profiles or auth.users, so the 30-day account erase never deletes
-- them; it only stamps the closing day. Item states and their history now carry
-- that closing day too, and the purge counts only from it (never from an old
-- event date while the account is still open).
alter table public.content_states add column if not exists account_closed_at timestamptz;
alter table public.content_state_events add column if not exists account_closed_at timestamptz;
create index if not exists content_states_closed_idx on public.content_states (account_closed_at) where account_closed_at is not null;
create index if not exists content_state_events_closed_idx on public.content_state_events (account_closed_at) where account_closed_at is not null;

-- The history stays append-only; the only change allowed is stamping the closing day once.
create or replace function private.takedown_records_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('app.takedown_purge_ok', true) = 'on' then return old; end if;
    raise exception 'These records are kept for the retention period and cannot be deleted.' using errcode = '42501';
  end if;
  if tg_table_name = 'content_state_events' then
    if old.account_closed_at is null and new.account_closed_at is not null
       and (to_jsonb(new) - 'account_closed_at') = (to_jsonb(old) - 'account_closed_at') then
      return new;
    end if;
    raise exception 'The state history cannot be changed.' using errcode = '42501';
  elsif tg_table_name = 'counter_notices' then
    if (new.notice_id, new.user_id, new.target_type, new.target_id, new.full_name, new.postal_address, new.phone, new.email,
        new.material_description, new.explanation, new.signature, new.received_at, new.restore_earliest_at, new.restore_latest_at)
       is distinct from
       (old.notice_id, old.user_id, old.target_type, old.target_id, old.full_name, old.postal_address, old.phone, old.email,
        old.material_description, old.explanation, old.signature, old.received_at, old.restore_earliest_at, old.restore_latest_at) then
      raise exception 'A counter-notice cannot be edited after it is sent.' using errcode = '42501';
    end if;
  elsif tg_table_name = 'copyright_appeals' then
    if (new.appellant, new.user_id, new.subject, new.notice_id, new.strike_id, new.message, new.created_at, new.window_ends_at)
       is distinct from
       (old.appellant, old.user_id, old.subject, old.notice_id, old.strike_id, old.message, old.created_at, old.window_ends_at)
       or (old.status <> 'open' and new.status is distinct from old.status) then
      raise exception 'An appeal cannot be edited after it is sent or decided.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create or replace function private.stamp_takedown_records_on_account_erase()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_at timestamptz := case when old.account_status = 'deleted' and old.account_status_changed_at is not null
                           then old.account_status_changed_at else now() end;
begin
  update public.counter_notices set account_closed_at = v_at where user_id = old.id and account_closed_at is null;
  update public.copyright_appeals set account_closed_at = v_at where user_id = old.id and account_closed_at is null;
  update public.content_states set account_closed_at = v_at where author_id = old.id and account_closed_at is null;
  update public.content_state_events set account_closed_at = v_at where author_id = old.id and account_closed_at is null;
  return old;
end;
$$;

-- Server only (daily job): delete case records whose year is up. Members' records:
-- takedown_record_retention_days after the account closed (never while it is open).
-- Notice senders' appeals: the same number of days after our decision.
create or replace function public.purge_closed_takedown_records()
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_days integer := private.int_setting('takedown_record_retention_days', 1095, 365, 3650);
  v_cut timestamptz := now() - make_interval(days => v_days);
  v_stamped integer;
  v_cn integer;
  v_ap integer;
  v_ev integer;
  v_st integer;
begin
  perform private.require_server();
  -- Start the clock for any account that was removed without the trigger (defensive).
  update public.counter_notices c set account_closed_at = now()
   where account_closed_at is null and not exists (select 1 from public.profiles p where p.id = c.user_id);
  get diagnostics v_stamped = row_count;
  update public.copyright_appeals a set account_closed_at = now()
   where user_id is not null and account_closed_at is null and not exists (select 1 from public.profiles p where p.id = a.user_id);
  update public.content_states s set account_closed_at = now()
   where account_closed_at is null and not exists (select 1 from public.profiles p where p.id = s.author_id);
  update public.content_state_events e set account_closed_at = now()
   where account_closed_at is null and not exists (select 1 from public.profiles p where p.id = e.author_id);
  perform set_config('app.takedown_purge_ok', 'on', true);
  delete from public.counter_notices where account_closed_at < v_cut;
  get diagnostics v_cn = row_count;
  delete from public.copyright_appeals
   where (appellant = 'member' and account_closed_at < v_cut)
      or (appellant = 'notice_sender' and decided_at < v_cut);
  get diagnostics v_ap = row_count;
  delete from public.content_state_events where account_closed_at < v_cut;
  get diagnostics v_ev = row_count;
  perform set_config('app.takedown_purge_ok', 'off', true);
  delete from public.content_states where account_closed_at < v_cut;
  get diagnostics v_st = row_count;
  return jsonb_build_object('closed_stamped', v_stamped, 'counter_notices', v_cn, 'appeals', v_ap, 'events', v_ev, 'states', v_st);
end;
$$;

revoke execute on function private.takedown_records_guard() from public, anon, authenticated;
revoke execute on function private.stamp_takedown_records_on_account_erase() from public, anon, authenticated;
revoke execute on function public.purge_closed_takedown_records() from public, anon, authenticated;
grant execute on function public.purge_closed_takedown_records() to service_role;

-- Checks (expect 4 rows, each 365 unless changed by hand before; then 0):
--   select key, value from public.hub_settings
--    where key in ('consent_retention_after_close_days', 'copyright_strike_retention_after_close_days',
--                  'ban_hash_retention_days', 'takedown_record_retention_days') order by key;
--   select count(*) from pg_constraint where contype = 'f' and conrelid in
--     ('public.counter_notices'::regclass, 'public.copyright_appeals'::regclass, 'public.content_states'::regclass,
--      'public.content_state_events'::regclass, 'public.takedown_notice_decisions'::regclass);
