-- Policy item 2 (Leo's rules, 27 Nov 2026): repeat-infringer copyright strikes and
-- banned-account identifiers. See the section comment below for the rules.
-- Can run before or after the code deploy (the new code only calls these functions
-- from the Creator panel, the cron job and the sign-up hook). Does not need 02, 05
-- or 07. Must run AFTER 03 and 08 (require_server, private default privileges) and
-- after 11. Safe to run more than once; never overwrites a setting Carita changed.
-- Mirrors supabase/schema.sql (the "Copyright strikes" section near the end).
-- The server needs BAN_HASH_SECRET (32+ random characters) to close an account for
-- infringement and to check sign-ups; see .env.example. Never put it in the database.

-- Same default privileges as migrations 03 and 08: new functions are server-only.
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public grant execute on functions to service_role;
alter default privileges for role postgres in schema private revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema private grant execute on functions to service_role;

-- ============================================================================
-- Copyright strikes and banned-account identifiers (policy item 2; Leo's rules
-- of 27 Nov 2026, Terms section 13 = Copyright Policy section 5).
--  * One strike per copyright notice the hub acts on (at most one per notice).
--    A strike is cleared, never deleted, when the material is restored after a
--    counter-notice or an appeal shows the notice was wrong.
--  * Strikes are counted separately from the green/yellow/red warnings.
--  * copyright_strike_limit (3) uncleared strikes within copyright_strike_window_days
--    (365) put the account in the Creator's review queue. Closing it is a staff
--    action (close_account_for_infringement), never automatic. Staff may also
--    close at once for deliberate or large-scale copying.
--  * Closing stores a keyed hash (HMAC) of the email, never the email, so a new
--    sign-up with it can be refused. The hash is made by the hub's server with the
--    BAN_HASH_SECRET setting; the database never sees the secret. The method name
--    is the hub setting ban_email_hash_method (UNDECIDED: Coco/lawyer).
--  * Strike rows outlive the 30-day erase (no foreign keys) and are purged
--    copyright_strike_retention_after_close_days (1095) after the account closed;
--    ban hashes ban_hash_retention_days (1095) after the closing or the end of the
--    ban, whichever is later. Both never under 365 days. The lawyer review may
--    change moderation retention to 1 year: change the settings, not the code.
--  * Members read their own strikes (not who gave them or staff notes). Staff use
--    the Creator functions below; every write goes through the hub's server.
-- ============================================================================
create table if not exists public.copyright_strikes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  notice_id uuid,
  target_type text check (target_type is null or target_type in ('file', 'experience-post', 'comment')),
  target_id uuid,
  staff_note text check (staff_note is null or char_length(staff_note) <= 1000),
  created_at timestamptz not null default now(),
  created_by uuid,
  cleared_at timestamptz,
  cleared_by uuid,
  cleared_reason text check (cleared_reason is null or cleared_reason in ('counter_notice_restore', 'appeal_overturned', 'notice_withdrawn', 'staff_error')),
  account_closed_at timestamptz,
  check ((cleared_at is null) = (cleared_reason is null))
);
create unique index if not exists copyright_strikes_one_per_notice on public.copyright_strikes (notice_id) where notice_id is not null;
create index if not exists copyright_strikes_user_idx on public.copyright_strikes (user_id, created_at desc);
create index if not exists copyright_strikes_closed_idx on public.copyright_strikes (account_closed_at) where account_closed_at is not null;

create table if not exists public.account_ban_hashes (
  id uuid primary key default gen_random_uuid(),
  email_hash text not null check (email_hash ~ '^[0-9a-f]{64}$'),
  hash_method text not null check (hash_method ~ '^[a-z0-9-]{1,40}$'),
  user_id uuid,
  reason text not null check (reason in ('repeat_infringer', 'deliberate_copying')),
  strike_count integer not null default 0 check (strike_count >= 0),
  closed_at timestamptz not null default now(),
  ban_ends_at timestamptz,
  created_by uuid,
  unique (hash_method, email_hash)
);

-- Evidence is not edited: a strike may be cleared once and get its closing date
-- once; a ban hash may only be renewed by a later closing. Rows are deleted only
-- by purge_closed_strike_records().
create or replace function private.strike_records_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('app.strike_purge_ok', true) = 'on' then return old; end if;
    raise exception 'Strike and ban records are kept as evidence and cannot be deleted.' using errcode = '42501';
  end if;
  if tg_table_name = 'copyright_strikes' then
    if (new.id, new.user_id, new.notice_id, new.target_type, new.target_id, new.staff_note, new.created_at, new.created_by)
         is distinct from (old.id, old.user_id, old.notice_id, old.target_type, old.target_id, old.staff_note, old.created_at, old.created_by)
       or (old.cleared_at is not null and (new.cleared_at, new.cleared_by, new.cleared_reason) is distinct from (old.cleared_at, old.cleared_by, old.cleared_reason))
       or (old.account_closed_at is not null and new.account_closed_at is distinct from old.account_closed_at) then
      raise exception 'Strike records cannot be changed.' using errcode = '42501';
    end if;
  else
    if (new.id, new.email_hash, new.hash_method) is distinct from (old.id, old.email_hash, old.hash_method)
       or new.closed_at < old.closed_at then
      raise exception 'Ban records cannot be changed.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists copyright_strikes_no_change on public.copyright_strikes;
create trigger copyright_strikes_no_change before update or delete on public.copyright_strikes
  for each row execute function private.strike_records_guard();
drop trigger if exists account_ban_hashes_no_change on public.account_ban_hashes;
create trigger account_ban_hashes_no_change before update or delete on public.account_ban_hashes
  for each row execute function private.strike_records_guard();

-- When an account is erased, its strikes stay and start their retention clock
-- from the day the account was closed.
create or replace function private.stamp_strikes_on_account_erase()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.copyright_strikes
     set account_closed_at = case when old.account_status = 'deleted' and old.account_status_changed_at is not null
                                  then old.account_status_changed_at else now() end
   where user_id = old.id and account_closed_at is null;
  return old;
end;
$$;
drop trigger if exists profiles_stamp_strikes_on_erase on public.profiles;
create trigger profiles_stamp_strikes_on_erase after delete on public.profiles
  for each row execute function private.stamp_strikes_on_account_erase();

alter table public.copyright_strikes enable row level security;
alter table public.account_ban_hashes enable row level security;
revoke all on public.copyright_strikes, public.account_ban_hashes from public, anon, authenticated, service_role;
grant select on public.copyright_strikes, public.account_ban_hashes to service_role;
-- Members: their own strikes, without who gave them or the staff note.
grant select (id, user_id, notice_id, target_type, target_id, created_at, cleared_at, cleared_reason, account_closed_at)
  on public.copyright_strikes to authenticated;
drop policy if exists "members read their own copyright strikes" on public.copyright_strikes;
create policy "members read their own copyright strikes" on public.copyright_strikes
  for select to authenticated using (auth.uid() = user_id);

insert into public.hub_settings (key, value) values
  ('copyright_strike_limit', '3'::jsonb),
  ('copyright_strike_window_days', '365'::jsonb),
  ('copyright_strike_retention_after_close_days', '1095'::jsonb),
  ('ban_hash_retention_days', '1095'::jsonb),
  ('ban_email_hash_method', '"hmac-sha256-v1"'::jsonb)
on conflict (key) do nothing;

-- A whole-number hub setting, clamped to [p_min, p_max]; p_default when missing.
create or replace function private.int_setting(p_key text, p_default integer, p_min integer, p_max integer)
returns integer
language sql
stable
set search_path = public
as $$
  select coalesce((select least(greatest(trunc((value)::numeric), p_min), p_max)::integer
                     from public.hub_settings where key = p_key and jsonb_typeof(value) = 'number'),
                  p_default);
$$;

-- Uncleared strikes of a member inside the rolling window.
create or replace function private.active_strike_count(p_user uuid)
returns integer
language sql
stable
set search_path = public
as $$
  select count(*)::integer from public.copyright_strikes
   where user_id = p_user and cleared_at is null
     and created_at > now() - make_interval(days => private.int_setting('copyright_strike_window_days', 365, 1, 3650));
$$;
revoke execute on function private.strike_records_guard() from public, anon, authenticated;
revoke execute on function private.stamp_strikes_on_account_erase() from public, anon, authenticated;
revoke execute on function private.int_setting(text, integer, integer, integer) from public, anon, authenticated;
revoke execute on function private.active_strike_count(uuid) from public, anon, authenticated;

-- The server asks this (as the signed-in person) before any strike action.
create or replace function public.can_manage_copyright_strikes()
returns boolean
language sql
security definer
volatile
set search_path = public
as $$
  select private.creator_unlocked(true);
$$;

-- Creator: members at or over the strike limit whose account is still open.
create or replace function public.copyright_strike_queue()
returns table (user_id uuid, name text, active_strikes integer, strike_limit integer, last_strike_at timestamptz)
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.' using errcode = '42501'; end if;
  return query
  select p.id, coalesce(nullif(p.display_name, ''), p.name), private.active_strike_count(p.id),
         private.int_setting('copyright_strike_limit', 3, 1, 100),
         (select max(s.created_at) from public.copyright_strikes s where s.user_id = p.id)
    from public.profiles p
   where p.account_status <> 'deleted'
     and private.active_strike_count(p.id) >= private.int_setting('copyright_strike_limit', 3, 1, 100)
   order by 5 desc;
end;
$$;

-- Creator: every strike of one member, with the staff details.
create or replace function public.list_copyright_strikes(p_user uuid)
returns setof public.copyright_strikes
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then raise exception 'Only the Creator can do this.' using errcode = '42501'; end if;
  return query select * from public.copyright_strikes where user_id = p_user order by created_at desc;
end;
$$;

-- Server only (POST /api/moderation/copyright-strikes, after it has checked the
-- Creator): one strike for a notice acted on. A second call for the same notice
-- returns the existing strike. Tells the Creator (no personal details) when the
-- member reaches the limit.
create or replace function public.add_copyright_strike(
  p_staff uuid, p_user uuid, p_notice_id uuid, p_target_type text, p_target_id uuid, p_note text
)
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_id uuid;
  v_new boolean := false;
  v_count integer;
  v_limit integer := private.int_setting('copyright_strike_limit', 3, 1, 100);
begin
  perform private.require_server();
  if p_staff is null or not private.has_role(p_staff, 'creator') then raise exception 'Only the Creator can do this.' using errcode = '42501'; end if;
  if p_user is null or p_user = p_staff then raise exception 'Choose another member.' using errcode = '22023'; end if;
  if not exists (select 1 from public.profiles where id = p_user and account_status <> 'deleted') then
    raise exception 'No open account.' using errcode = '22023';
  end if;
  if p_notice_id is not null and not exists (select 1 from public.takedown_notices where id = p_notice_id) then
    raise exception 'Unknown notice.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('strike:' || p_user::text, 0));
  if p_notice_id is not null then
    select id into v_id from public.copyright_strikes where notice_id = p_notice_id;
    if v_id is not null and (select user_id from public.copyright_strikes where id = v_id) <> p_user then
      raise exception 'That notice already gave a strike to another member.' using errcode = '22023';
    end if;
  end if;
  if v_id is null then
    insert into public.copyright_strikes (user_id, notice_id, target_type, target_id, staff_note, created_by)
    values (p_user, p_notice_id, p_target_type, p_target_id, nullif(left(trim(coalesce(p_note, '')), 1000), ''), p_staff)
    returning id into v_id;
    v_new := true;
    perform private.log_activity(p_staff, 'copyright-strike', 'user', p_user, p_user, null,
      jsonb_build_object('strike_id', v_id, 'notice_id', p_notice_id));
  end if;
  v_count := private.active_strike_count(p_user);
  if v_new and v_count >= v_limit then
    perform private.notify_creators('A member reached the copyright strike limit. Open the Creator panel to review the account.',
      'copyright-strike-limit', jsonb_build_object('user_id', p_user, 'active_strikes', v_count));
  end if;
  return jsonb_build_object('strike_id', v_id, 'new', v_new, 'active_strikes', v_count, 'strike_limit', v_limit, 'limit_reached', v_count >= v_limit);
end;
$$;

-- Server only: clears a strike (restored after a counter-notice, appeal upheld,
-- notice withdrawn, or a staff mistake). The row stays as evidence.
create or replace function public.clear_copyright_strike(p_staff uuid, p_strike_id uuid, p_reason text)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_user uuid;
begin
  perform private.require_server();
  if p_staff is null or not private.has_role(p_staff, 'creator') then raise exception 'Only the Creator can do this.' using errcode = '42501'; end if;
  if p_reason is null or p_reason not in ('counter_notice_restore', 'appeal_overturned', 'notice_withdrawn', 'staff_error') then
    raise exception 'Unknown reason.' using errcode = '22023';
  end if;
  update public.copyright_strikes set cleared_at = now(), cleared_by = p_staff, cleared_reason = p_reason
   where id = p_strike_id and cleared_at is null
  returning user_id into v_user;
  if v_user is null then raise exception 'No such strike, or it is already cleared.' using errcode = '22023'; end if;
  perform private.log_activity(p_staff, 'copyright-strike-cleared', 'user', v_user, v_user, null,
    jsonb_build_object('strike_id', p_strike_id, 'reason', p_reason));
end;
$$;

-- Server only: the Creator closes an account for repeated copyright infringement
-- (needs the strike limit reached) or at once for deliberate or large-scale
-- copying. The server passes the keyed hash of the email (never the email). The
-- account is disabled at once and erased after 30 days like any closed account.
create or replace function public.close_account_for_infringement(
  p_staff uuid, p_user uuid, p_reason text, p_email_hash text, p_hash_method text, p_ban_ends_at timestamptz
)
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_count integer;
  v_limit integer := private.int_setting('copyright_strike_limit', 3, 1, 100);
  v_method text := (select value #>> '{}' from public.hub_settings where key = 'ban_email_hash_method');
begin
  perform private.require_server();
  if p_staff is null or not private.has_role(p_staff, 'creator') then raise exception 'Only the Creator can do this.' using errcode = '42501'; end if;
  if p_user is null or p_user = p_staff or private.has_role(p_user, 'creator') then raise exception 'This account cannot be closed here.' using errcode = '22023'; end if;
  if p_reason is null or p_reason not in ('repeat_infringer', 'deliberate_copying') then raise exception 'Unknown reason.' using errcode = '22023'; end if;
  if p_email_hash is null or p_email_hash !~ '^[0-9a-f]{64}$' or p_hash_method is distinct from v_method then
    raise exception 'The banned-email identifier is missing or uses another method.' using errcode = '22023';
  end if;
  if p_ban_ends_at is not null and p_ban_ends_at <= now() then raise exception 'The ban must end in the future.' using errcode = '22023'; end if;
  if not exists (select 1 from public.profiles where id = p_user and account_status <> 'deleted') then
    raise exception 'No open account.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('strike:' || p_user::text, 0));
  v_count := private.active_strike_count(p_user);
  if p_reason = 'repeat_infringer' and v_count < v_limit then
    raise exception 'This member has % of % strikes in the window.', v_count, v_limit using errcode = '22023';
  end if;

  perform private.apply_account_status(p_staff, p_user, 'deleted', 'closed: ' || replace(p_reason, '_', ' '));
  insert into public.account_ban_hashes (email_hash, hash_method, user_id, reason, strike_count, closed_at, ban_ends_at, created_by)
  values (p_email_hash, p_hash_method, p_user, p_reason, v_count, now(), p_ban_ends_at, p_staff)
  on conflict (hash_method, email_hash) do update
     set user_id = excluded.user_id, reason = excluded.reason, strike_count = excluded.strike_count,
         closed_at = excluded.closed_at, ban_ends_at = excluded.ban_ends_at, created_by = excluded.created_by;
  perform private.log_activity(p_staff, 'close-for-infringement', 'user', p_user, p_user, null,
    jsonb_build_object('reason', p_reason, 'active_strikes', v_count, 'ban_ends_at', p_ban_ends_at));
  return jsonb_build_object('closed', true, 'active_strikes', v_count);
end;
$$;

-- Server only (sign-up check): is this keyed email hash banned right now?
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
                    and (ban_ends_at is null or ban_ends_at > now()));
end;
$$;

-- Server only (daily, from /api/cron/purge-trash): erases strike records and ban
-- hashes whose retention has passed (see the settings above; never under 365 days).
-- Also starts the clock for strikes of an account removed some other way.
create or replace function public.purge_closed_strike_records()
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_strike_days integer := private.int_setting('copyright_strike_retention_after_close_days', 1095, 365, 36500);
  v_ban_days integer := private.int_setting('ban_hash_retention_days', 1095, 365, 36500);
  v_stamped integer;
  v_strikes integer;
  v_bans integer;
begin
  perform private.require_server();
  update public.copyright_strikes s set account_closed_at = now()
   where s.account_closed_at is null and not exists (select 1 from public.profiles p where p.id = s.user_id);
  get diagnostics v_stamped = row_count;
  perform set_config('app.strike_purge_ok', 'on', true);
  delete from public.copyright_strikes
   where account_closed_at is not null and account_closed_at < now() - make_interval(days => v_strike_days);
  get diagnostics v_strikes = row_count;
  delete from public.account_ban_hashes
   where greatest(closed_at, coalesce(ban_ends_at, closed_at)) < now() - make_interval(days => v_ban_days);
  get diagnostics v_bans = row_count;
  perform set_config('app.strike_purge_ok', 'off', true);
  if v_stamped + v_strikes + v_bans > 0 then
    perform private.log_activity(null, 'strike-purge', null, null, null, null,
      jsonb_build_object('closed_stamped', v_stamped, 'strikes', v_strikes, 'ban_hashes', v_bans,
                         'strike_days', v_strike_days, 'ban_days', v_ban_days));
  end if;
  return jsonb_build_object('strikes_closed_stamped', v_stamped, 'strikes_purged', v_strikes, 'ban_hashes_purged', v_bans);
end;
$$;

revoke execute on function public.can_manage_copyright_strikes() from public, anon;
revoke execute on function public.copyright_strike_queue() from public, anon;
revoke execute on function public.list_copyright_strikes(uuid) from public, anon;
grant execute on function public.can_manage_copyright_strikes() to authenticated, service_role;
grant execute on function public.copyright_strike_queue() to authenticated, service_role;
grant execute on function public.list_copyright_strikes(uuid) to authenticated, service_role;
revoke execute on function public.add_copyright_strike(uuid, uuid, uuid, text, uuid, text) from public, anon, authenticated;
revoke execute on function public.clear_copyright_strike(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.close_account_for_infringement(uuid, uuid, text, text, text, timestamptz) from public, anon, authenticated;
revoke execute on function public.is_email_banned(text, text) from public, anon, authenticated;
revoke execute on function public.purge_closed_strike_records() from public, anon, authenticated;
grant execute on function public.add_copyright_strike(uuid, uuid, uuid, text, uuid, text) to service_role;
grant execute on function public.clear_copyright_strike(uuid, uuid, text) to service_role;
grant execute on function public.close_account_for_infringement(uuid, uuid, text, text, text, timestamptz) to service_role;
grant execute on function public.is_email_banned(text, text) to service_role;
grant execute on function public.purge_closed_strike_records() to service_role;

-- Checks (expect f, f, t, f, t):
--   select has_table_privilege('anon', 'public.copyright_strikes', 'select'),
--          has_column_privilege('authenticated', 'public.copyright_strikes', 'staff_note', 'select'),
--          has_column_privilege('authenticated', 'public.copyright_strikes', 'cleared_reason', 'select'),
--          has_function_privilege('authenticated', 'public.add_copyright_strike(uuid, uuid, uuid, text, uuid, text)', 'execute'),
--          has_function_privilege('service_role', 'public.close_account_for_infringement(uuid, uuid, text, text, text, timestamptz)', 'execute');
