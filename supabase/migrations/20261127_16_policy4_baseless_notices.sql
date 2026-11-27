-- Policy item 4 (Leo's rules section 4; retention per section 0.5 and Carita,
-- 27 Nov 2026): clearly baseless notices (warning, then suspension of the
-- sender) and erasing notice senders' personal details 1 year after our decision.
-- Can run before or after the code deploy. Must run AFTER 03, 08, 12 and 13
-- (int_setting, ban_email_hash_method, set_takedown_decision, counter_notices).
-- Safe to run more than once; never overwrites a setting Carita changed.
-- Mirrors supabase/schema.sql (the "Clearly baseless notices" section).
-- The server needs BAN_HASH_SECRET (set for item 2) to recognise a sender.

-- Same default privileges as migrations 03 and 08: new functions are server-only.
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public grant execute on functions to service_role;
alter default privileges for role postgres in schema private revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema private grant execute on functions to service_role;

-- ============================================================================
-- Clearly baseless notices (policy item 4; Leo's rules section 4: Terms 12.3,
-- Copyright 5A, DSA art. 23) and notice-sender retention (section 0.5).
--  * The Creator marks a notice as clearly baseless with a reason (the sender's
--    own or plainly allowed material, a rejected claim repeated with nothing new,
--    harassment, a demand for money or personal information, other). The first
--    time, the sender gets a warning; after that their notices are not handled for
--    baseless_notice_suspension_days (UNDECIDED: Carita; 180 is a placeholder).
--    Decided case by case: the database only records the Creator's decision.
--  * The sender is recognised by a keyed hash (HMAC) of their email, made by the
--    hub's server with BAN_HASH_SECRET (same method setting as item 2); the
--    database never sees the secret or stores the email here.
--  * Notices from a suspended sender are still stored (a complete US copyright
--    notice may still be acted on; urgent safety reports are still handled), but
--    they are flagged and do not open a report for reviewers.
--  * For members who send baseless reports or appeals, the existing warnings and
--    restrictions are the account action (Terms 16.2); nothing new here.
--  * Retention (Carita: 1 year after our decision): misuse records are deleted
--    baseless_notice_record_retention_days (365) after the decision, or after
--    the suspension ends if that is later. The notice sender's personal details
--    in a decided notice (name, email, address, signature, and the name in its
--    report) are erased notice_sender_record_retention_days (365) after our
--    decision, unless a counter-notice or appeal about it is still open. The rest
--    of the notice stays as part of the member's case record. Both settings fall
--    back to 1095 if missing and are never under 365.
-- ============================================================================
create table if not exists public.notifier_misuse_records (
  id uuid primary key default gen_random_uuid(),
  sender_email_hash text not null check (sender_email_hash ~ '^[0-9a-f]{64}$'),
  hash_method text not null check (hash_method ~ '^[a-z0-9-]{1,40}$'),
  user_id uuid,
  notice_id uuid not null,
  reason text not null check (reason in ('own_or_allowed_material', 'repeated_rejected_claim', 'harassment', 'demand_for_money_or_data', 'other')),
  action text not null check (action in ('warning', 'suspension')),
  decided_at timestamptz not null default now(),
  decided_by uuid,
  suspended_until timestamptz,
  lifted_at timestamptz,
  lifted_by uuid,
  staff_note text check (staff_note is null or char_length(staff_note) <= 1000),
  check ((action = 'suspension') = (suspended_until is not null))
);
create unique index if not exists notifier_misuse_one_per_notice on public.notifier_misuse_records (notice_id);
create index if not exists notifier_misuse_sender_idx on public.notifier_misuse_records (hash_method, sender_email_hash, decided_at desc);

alter table public.takedown_notices
  add column if not exists sender_suspended boolean not null default false,
  add column if not exists sender_details_erased_at timestamptz;

insert into public.hub_settings (key, value) values
  ('baseless_notice_suspension_days', '180'::jsonb),
  ('baseless_notice_record_retention_days', '365'::jsonb),
  ('notice_sender_record_retention_days', '365'::jsonb)
on conflict (key) do nothing;

-- Records are evidence: only a suspension may be lifted (once); rows are deleted
-- only by purge_notice_sender_records().
create or replace function private.notifier_misuse_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('app.notifier_purge_ok', true) = 'on' then return old; end if;
    raise exception 'Misuse records are kept for the retention period.' using errcode = '42501';
  end if;
  if old.lifted_at is null and new.lifted_at is not null and old.action = 'suspension'
     and (to_jsonb(new) - 'lifted_at' - 'lifted_by') = (to_jsonb(old) - 'lifted_at' - 'lifted_by') then
    return new;
  end if;
  raise exception 'A misuse record cannot be changed.' using errcode = '42501';
end;
$$;
drop trigger if exists notifier_misuse_guard on public.notifier_misuse_records;
create trigger notifier_misuse_guard before update or delete on public.notifier_misuse_records
  for each row execute function private.notifier_misuse_guard();

alter table public.notifier_misuse_records enable row level security;
revoke all on public.notifier_misuse_records from public, anon, authenticated, service_role;
grant select on public.notifier_misuse_records to service_role;
-- A member who was warned or suspended as a notice sender reads their own records
-- (not the email hash, who decided, or the staff note).
grant select (id, user_id, notice_id, reason, action, decided_at, suspended_until, lifted_at) on public.notifier_misuse_records to authenticated;
drop policy if exists "members read their own notifier records" on public.notifier_misuse_records;
create policy "members read their own notifier records" on public.notifier_misuse_records
  for select to authenticated using (user_id is not null and user_id = (select auth.uid()));

-- Server only: is this sender suspended now? (Used by the takedown form.)
create or replace function public.notice_sender_status(p_email_hash text, p_hash_method text)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_until timestamptz;
  v_count integer;
begin
  perform private.require_server();
  select max(suspended_until) filter (where action = 'suspension' and lifted_at is null and suspended_until > now()), count(*)
    into v_until, v_count
    from public.notifier_misuse_records where sender_email_hash = p_email_hash and hash_method = p_hash_method;
  return jsonb_build_object('suspended', v_until is not null, 'suspended_until', v_until, 'records', v_count);
end;
$$;

-- Server only: the Creator marks a notice as clearly baseless. Warning the first
-- time, then a suspension. An open notice is rejected at the same time (item 3);
-- a notice we acted on cannot be marked baseless.
create or replace function public.record_baseless_notice(
  p_staff uuid, p_notice uuid, p_reason text, p_email_hash text, p_hash_method text, p_member uuid, p_note text
)
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_status text;
  v_method text := (select value #>> '{}' from public.hub_settings where key = 'ban_email_hash_method');
  v_prior integer;
  v_action text;
  v_until timestamptz;
  v_id uuid;
begin
  perform private.require_server();
  perform private.require_creator_staff(p_staff);
  if p_reason is null or p_reason not in ('own_or_allowed_material', 'repeated_rejected_claim', 'harassment', 'demand_for_money_or_data', 'other') then
    raise exception 'Pick a reason.' using errcode = '22023';
  end if;
  if p_email_hash is null or p_email_hash !~ '^[0-9a-f]{64}$' or p_hash_method is distinct from v_method then
    raise exception 'Bad sender identifier.' using errcode = '22023';
  end if;
  select status into v_status from public.takedown_notices where id = p_notice for update;
  if v_status is null then raise exception 'No such notice.' using errcode = '22023'; end if;
  if v_status = 'removed' then raise exception 'We acted on this notice, so it cannot be marked baseless.' using errcode = '22023'; end if;
  if v_status = 'open' then
    perform public.set_takedown_decision(p_staff, p_notice, 'rejected', 'clearly baseless: ' || p_reason);
  end if;
  select count(*) into v_prior from public.notifier_misuse_records
   where sender_email_hash = p_email_hash and hash_method = p_hash_method;
  if v_prior = 0 then
    v_action := 'warning';
  else
    v_action := 'suspension';
    v_until := now() + make_interval(days => private.int_setting('baseless_notice_suspension_days', 180, 1, 3650));
  end if;
  begin
    insert into public.notifier_misuse_records (sender_email_hash, hash_method, user_id, notice_id, reason, action, decided_by, suspended_until, staff_note)
    values (p_email_hash, p_hash_method, p_member, p_notice, p_reason, v_action, p_staff, v_until, nullif(btrim(coalesce(p_note, '')), ''))
    returning id into v_id;
  exception when unique_violation then
    raise exception 'This notice is already marked as baseless.' using errcode = '23505';
  end;
  perform private.log_activity(p_staff, 'notifier-' || v_action, 'user', p_member, p_member, null,
    jsonb_build_object('notice_id', p_notice, 'reason', p_reason, 'suspended_until', v_until));
  return jsonb_build_object('id', v_id, 'action', v_action, 'suspended_until', v_until, 'prior_records', v_prior);
end;
$$;

-- Server only: the Creator ends a suspension early.
create or replace function public.lift_notifier_suspension(p_staff uuid, p_record uuid)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  perform private.require_server();
  perform private.require_creator_staff(p_staff);
  update public.notifier_misuse_records set lifted_at = now(), lifted_by = p_staff
   where id = p_record and action = 'suspension' and lifted_at is null and suspended_until > now();
  if not found then raise exception 'No suspension in force with that id.' using errcode = '22023'; end if;
end;
$$;

-- Creator panel: the misuse records (no email or hash).
create or replace function public.list_notifier_misuse()
returns table (id uuid, notice_id uuid, user_id uuid, reason text, action text, decided_at timestamptz,
               suspended_until timestamptz, lifted_at timestamptz, staff_note text, sender_records integer)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can see notice-sender records.' using errcode = '42501';
  end if;
  return query
    select r.id, r.notice_id, r.user_id, r.reason, r.action, r.decided_at, r.suspended_until, r.lifted_at, r.staff_note,
           (select count(*)::integer from public.notifier_misuse_records o
             where o.sender_email_hash = r.sender_email_hash and o.hash_method = r.hash_method)
      from public.notifier_misuse_records r order by r.decided_at desc;
end;
$$;

-- Server only (daily, from /api/cron/purge-trash): misuse records and notice
-- senders' personal details, 1 year after our decision (see the section comment).
create or replace function public.purge_notice_sender_records()
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_misuse_days integer := private.int_setting('baseless_notice_record_retention_days', 1095, 365, 36500);
  v_sender_days integer := private.int_setting('notice_sender_record_retention_days', 1095, 365, 36500);
  v_misuse integer;
  v_notices uuid[];
begin
  perform private.require_server();
  perform set_config('app.notifier_purge_ok', 'on', true);
  delete from public.notifier_misuse_records
   where greatest(decided_at, coalesce(suspended_until, decided_at)) < now() - make_interval(days => v_misuse_days);
  get diagnostics v_misuse = row_count;
  perform set_config('app.notifier_purge_ok', 'off', true);

  select coalesce(array_agg(n.id), '{}') into v_notices
    from public.takedown_notices n
    left join public.takedown_notice_decisions d on d.notice_id = n.id
   where n.sender_details_erased_at is null and n.status <> 'open'
     and coalesce(d.decided_at, n.created_at) < now() - make_interval(days => v_sender_days)
     and not exists (select 1 from public.counter_notices c where c.notice_id = n.id and c.status in ('received', 'forwarded', 'suit_reported'))
     and not exists (select 1 from public.copyright_appeals a where a.notice_id = n.id and a.status = 'open');
  update public.takedown_notices
     set claimant_name = '[erased]', claimant_email = '[erased]', claimant_address = null, signature = '[erased]',
         sender_details_erased_at = now()
   where id = any (v_notices);
  update public.reports set details = 'Formal copyright notice (sender details erased after the retention period).'
   where takedown_id = any (v_notices);
  update public.takedown_notice_decisions set sender_appeal_token_hash = null where notice_id = any (v_notices);
  return jsonb_build_object('misuse_records_purged', v_misuse, 'notice_senders_erased', cardinality(v_notices));
end;
$$;

revoke execute on function private.notifier_misuse_guard() from public, anon, authenticated;
revoke execute on function public.notice_sender_status(text, text) from public, anon, authenticated;
revoke execute on function public.record_baseless_notice(uuid, uuid, text, text, text, uuid, text) from public, anon, authenticated;
revoke execute on function public.lift_notifier_suspension(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.purge_notice_sender_records() from public, anon, authenticated;
revoke execute on function public.list_notifier_misuse() from public, anon;
grant execute on function public.notice_sender_status(text, text) to service_role;
grant execute on function public.record_baseless_notice(uuid, uuid, text, text, text, uuid, text) to service_role;
grant execute on function public.lift_notifier_suspension(uuid, uuid) to service_role;
grant execute on function public.purge_notice_sender_records() to service_role;
grant execute on function public.list_notifier_misuse() to authenticated, service_role;


-- Checks (expect f, f, t, 3):
--   select has_table_privilege('anon', 'public.notifier_misuse_records', 'select'),
--          has_column_privilege('authenticated', 'public.notifier_misuse_records', 'sender_email_hash', 'select'),
--          has_function_privilege('service_role', 'public.record_baseless_notice(uuid, uuid, text, text, text, uuid, text)', 'execute'),
--          (select count(*) from public.hub_settings where key in ('baseless_notice_suspension_days',
--             'baseless_notice_record_retention_days', 'notice_sender_record_retention_days'));
