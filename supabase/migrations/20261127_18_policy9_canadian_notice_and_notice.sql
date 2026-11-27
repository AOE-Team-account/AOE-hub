-- Policy item 9: Canadian notice and notice (forwarding + identifying records).
-- Must run AFTER 03, 08, 12 and 13 (int_setting, item_author, log_activity,
-- notify_creators, business-day helpers, sla_canadian_forward_business_days).
-- Safe to run more than once; never overwrites a setting Carita changed.
-- Mirrors supabase/schema.sql (the "Canadian notice and notice" section near the end).

alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public grant execute on functions to service_role;
alter default privileges for role postgres in schema private revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema private grant execute on functions to service_role;

-- ============================================================================
-- Canadian notice and notice (policy item 9; Leo's rules section 6; Copyright
-- Act s.41.25-41.26; Copyright Policy section 3A).
--  * The Creator marks a Canadian-only notice for forwarding, confirming it has no
--    settlement offer and no demand for money or personal information (such a
--    notice is not a valid Canadian notice and is refused here).
--  * The server emails the notice to the member who posted the item ("as soon as
--    feasible": reminder after sla_canadian_forward_business_days, item 3), then
--    tells the sender it was forwarded, or why it could not be. No fee. Removal is
--    NOT required: the item stays as it is unless the Creator decides otherwise
--    through the normal notice decision.
--  * The identifying record (who the member was: account id and the email the notice
--    was sent to) is kept canadian_notice_retention_months from receipt: 12 by
--    default (Carita, 27 Nov 2026 5:15 PM: kept as proof), never under the legal 6.
--    If the sender reports a court action within 6 months of receipt (s.41.26), it is
--    kept canadian_notice_suit_retention_months (12, never under 12) from receipt,
--    or the normal period if that is longer. The record has no link to the account: erasing the
--    account after 30 days does not erase it. purge_canadian_notice_records()
--    (daily job) deletes it when its time is up.
-- ============================================================================
create table if not exists public.canadian_notice_records (
  id uuid primary key default gen_random_uuid(),
  notice_id uuid not null,
  user_id uuid,
  target_type text not null check (target_type in ('file', 'experience-post', 'comment')),
  target_id uuid not null,
  received_at timestamptz not null,
  started_at timestamptz not null default now(),
  started_by uuid,
  status text not null default 'to_forward' check (status in ('to_forward', 'forwarded', 'not_forwarded')),
  uploader_email text check (uploader_email is null or char_length(uploader_email) <= 320),
  forwarded_at timestamptz,
  not_forwarded_reason text check (not_forwarded_reason is null or char_length(not_forwarded_reason) <= 1000),
  claimant_told_at timestamptz,
  suit_reported_at timestamptz,
  retain_until timestamptz not null,
  hold_reason text not null default 'notice_and_notice' check (hold_reason in ('notice_and_notice', 'court_action_reported')),
  reminded_at timestamptz,
  staff_note text check (staff_note is null or char_length(staff_note) <= 1000)
);
create unique index if not exists canadian_notice_one_per_notice on public.canadian_notice_records (notice_id);
create index if not exists canadian_notice_retain_idx on public.canadian_notice_records (retain_until);

insert into public.hub_settings (key, value) values
  ('canadian_notice_retention_months', '12'::jsonb),
  ('canadian_notice_suit_retention_months', '12'::jsonb)
on conflict (key) do nothing;

-- Rows change only forward (forwarded / not forwarded, sender told, court action);
-- deleted only by purge_canadian_notice_records().
create or replace function private.canadian_notice_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('app.canadian_purge_ok', true) = 'on' then return old; end if;
    raise exception 'Canadian notice records are kept for the legal period.' using errcode = '42501';
  end if;
  if (new.notice_id, new.user_id, new.target_type, new.target_id, new.received_at, new.started_at, new.started_by)
     is distinct from (old.notice_id, old.user_id, old.target_type, old.target_id, old.received_at, old.started_at, old.started_by)
     or (old.status <> 'to_forward' and new.status is distinct from old.status)
     or (old.uploader_email is not null and new.uploader_email is distinct from old.uploader_email)
     or (old.forwarded_at is not null and new.forwarded_at is distinct from old.forwarded_at)
     or (old.suit_reported_at is not null and new.suit_reported_at is distinct from old.suit_reported_at)
     or new.retain_until < old.retain_until then
    raise exception 'A Canadian notice record cannot be changed that way.' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists canadian_notice_guard on public.canadian_notice_records;
create trigger canadian_notice_guard before update or delete on public.canadian_notice_records
  for each row execute function private.canadian_notice_guard();

alter table public.canadian_notice_records enable row level security;
revoke all on public.canadian_notice_records from public, anon, authenticated, service_role;
grant select on public.canadian_notice_records to service_role;
-- The member reads their own records (not who handled it or the staff note).
grant select (id, notice_id, user_id, target_type, target_id, received_at, status, uploader_email, forwarded_at,
              not_forwarded_reason, suit_reported_at, retain_until) on public.canadian_notice_records to authenticated;
drop policy if exists "members read their own canadian notice records" on public.canadian_notice_records;
create policy "members read their own canadian notice records" on public.canadian_notice_records
  for select to authenticated using (user_id is not null and user_id = (select auth.uid()));

create or replace function private.canadian_retain_until(p_received timestamptz, p_suit boolean)
returns timestamptz
language sql
stable
set search_path = public
as $$
  select p_received + make_interval(months => case when p_suit
    then greatest(private.int_setting('canadian_notice_suit_retention_months', 12, 12, 36),
                  private.int_setting('canadian_notice_retention_months', 12, 6, 24))
    else private.int_setting('canadian_notice_retention_months', 12, 6, 24) end);
$$;

-- Server only: the Creator starts Canadian forwarding for a notice.
create or replace function public.start_canadian_forwarding(p_staff uuid, p_notice uuid, p_no_demand boolean, p_note text)
returns uuid
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_n public.takedown_notices%rowtype;
  v_id uuid;
begin
  perform private.require_server();
  perform private.require_creator_staff(p_staff);
  if p_no_demand is not true then
    raise exception 'A notice with a settlement offer or a demand for money or personal information is not a valid Canadian notice. Do not forward it.' using errcode = '22023';
  end if;
  select * into v_n from public.takedown_notices where id = p_notice;
  if not found then raise exception 'No such notice.' using errcode = '22023'; end if;
  if v_n.target_type is null or v_n.target_id is null then
    raise exception 'The notice does not point to an item on AOEhub.' using errcode = '22023';
  end if;
  if exists (select 1 from public.canadian_notice_records where notice_id = p_notice) then
    raise exception 'This notice is already being handled as a Canadian notice.' using errcode = '22023';
  end if;
  insert into public.canadian_notice_records (notice_id, user_id, target_type, target_id, received_at, started_by, retain_until, staff_note)
  values (p_notice,
          private.item_author(case v_n.target_type when 'experience-post' then 'post' else v_n.target_type end, v_n.target_id),
          v_n.target_type, v_n.target_id, v_n.created_at, p_staff,
          private.canadian_retain_until(v_n.created_at, false), nullif(left(p_note, 1000), ''))
  returning id into v_id;
  perform private.log_activity(p_staff, 'canadian-notice-start', null, null, null, null, jsonb_build_object('record_id', v_id, 'notice_id', p_notice));
  return v_id;
end;
$$;

-- Server only: what the server needs to email the notice to the member. The email
-- comes from the account at that moment (null if the account is gone).
create or replace function public.canadian_notice_for_forwarding(p_staff uuid, p_record uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_r public.canadian_notice_records%rowtype;
  v_n public.takedown_notices%rowtype;
  v_email text;
begin
  perform private.require_server();
  perform private.require_creator_staff(p_staff);
  select * into v_r from public.canadian_notice_records where id = p_record;
  if not found then raise exception 'No such record.' using errcode = '22023'; end if;
  if v_r.status <> 'to_forward' then raise exception 'This notice was already handled.' using errcode = '22023'; end if;
  select * into v_n from public.takedown_notices where id = v_r.notice_id;
  if v_r.user_id is not null then select email into v_email from auth.users where id = v_r.user_id; end if;
  return jsonb_build_object(
    'record_id', v_r.id, 'notice_id', v_r.notice_id, 'received_at', v_r.received_at,
    'uploader_email', v_email, 'claimant_name', v_n.claimant_name, 'claimant_email', v_n.claimant_email,
    'claimant_address', v_n.claimant_address, 'rights_holder', v_n.rights_holder, 'original_work', v_n.original_work,
    'infringing_url', v_n.infringing_url, 'signature', v_n.signature);
end;
$$;

-- Server only: after the email to the member went out. Keeps the identifying record.
create or replace function public.mark_canadian_notice_forwarded(p_staff uuid, p_record uuid, p_uploader_email text)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  perform private.require_server();
  perform private.require_creator_staff(p_staff);
  if p_uploader_email is null or p_uploader_email !~ '^[^@\s]+@[^@\s]+$' then raise exception 'Bad email.' using errcode = '22023'; end if;
  update public.canadian_notice_records
     set status = 'forwarded', forwarded_at = now(), uploader_email = left(p_uploader_email, 320)
   where id = p_record and status = 'to_forward';
  if not found then raise exception 'This notice was already handled.' using errcode = '22023'; end if;
  perform private.log_activity(p_staff, 'canadian-notice-forwarded', null, null, null, null, jsonb_build_object('record_id', p_record));
end;
$$;

-- Server only: forwarding was not possible (the sender must be told why).
create or replace function public.mark_canadian_notice_not_forwarded(p_staff uuid, p_record uuid, p_reason text)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  perform private.require_server();
  perform private.require_creator_staff(p_staff);
  if p_reason is null or char_length(trim(p_reason)) < 3 then raise exception 'Say why it could not be forwarded.' using errcode = '22023'; end if;
  update public.canadian_notice_records
     set status = 'not_forwarded', not_forwarded_reason = left(trim(p_reason), 1000)
   where id = p_record and status = 'to_forward';
  if not found then raise exception 'This notice was already handled.' using errcode = '22023'; end if;
  perform private.log_activity(p_staff, 'canadian-notice-not-forwarded', null, null, null, null, jsonb_build_object('record_id', p_record));
end;
$$;

-- Server only: the sender was emailed (forwarded, or why not).
create or replace function public.mark_canadian_claimant_told(p_staff uuid, p_record uuid)
returns void
language plpgsql
security definer
volatile
set search_path = public
as $$
begin
  perform private.require_server();
  perform private.require_creator_staff(p_staff);
  update public.canadian_notice_records set claimant_told_at = now()
   where id = p_record and status in ('forwarded', 'not_forwarded');
  if not found then raise exception 'Forward the notice (or record why not) first.' using errcode = '22023'; end if;
end;
$$;

-- Server only: the sender reports a court action about the notice. Within 6 months
-- of receipt (the legal window) this keeps the record to the court-action period.
create or replace function public.report_canadian_notice_suit(p_staff uuid, p_record uuid)
returns timestamptz
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_r public.canadian_notice_records%rowtype;
  v_until timestamptz;
begin
  perform private.require_server();
  perform private.require_creator_staff(p_staff);
  select * into v_r from public.canadian_notice_records where id = p_record for update;
  if not found then raise exception 'No such record.' using errcode = '22023'; end if;
  if v_r.suit_reported_at is not null then raise exception 'A court action was already recorded.' using errcode = '22023'; end if;
  if now() > v_r.received_at + interval '6 months' then
    raise exception 'The court action was reported more than 6 months after the notice, so the record is not kept longer (use a legal hold if a lawyer says so).' using errcode = '22023';
  end if;
  v_until := greatest(v_r.retain_until, private.canadian_retain_until(v_r.received_at, true));
  update public.canadian_notice_records
     set suit_reported_at = now(), retain_until = v_until, hold_reason = 'court_action_reported'
   where id = p_record;
  perform private.log_activity(p_staff, 'canadian-notice-suit', null, null, null, null, jsonb_build_object('record_id', p_record));
  return v_until;
end;
$$;

-- Creator panel: the Canadian notice records (no emails).
create or replace function public.list_canadian_notices()
returns table (id uuid, notice_id uuid, user_id uuid, target_type text, target_id uuid, received_at timestamptz,
               status text, forward_due_at timestamptz, forwarded_at timestamptz, not_forwarded_reason text,
               claimant_told_at timestamptz, suit_reported_at timestamptz, retain_until timestamptz, hold_reason text)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can see Canadian notices.' using errcode = '42501';
  end if;
  return query
    select r.id, r.notice_id, r.user_id, r.target_type, r.target_id, r.received_at, r.status,
           (private.business_day_bounds(private.business_date_after(r.received_at,
              private.int_setting('sla_canadian_forward_business_days', 2, 0, 30)))).ends_at,
           r.forwarded_at, r.not_forwarded_reason, r.claimant_told_at, r.suit_reported_at, r.retain_until, r.hold_reason
      from public.canadian_notice_records r
     order by (r.status = 'to_forward') desc, r.received_at;
end;
$$;

-- Server only (daily job): remind the Creator once about a notice not yet forwarded.
create or replace function public.canadian_notice_reminders()
returns integer
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  r record;
  v_n integer := 0;
  v_days integer := private.int_setting('sla_canadian_forward_business_days', 2, 0, 30);
begin
  perform private.require_server();
  for r in select id, notice_id from public.canadian_notice_records
            where status = 'to_forward' and reminded_at is null
              and now() > (private.business_day_bounds(private.business_date_after(received_at, v_days))).ends_at loop
    perform private.notify_creators('A Canadian notice is still waiting to be forwarded to the member.', 'canadian-notice-unsent',
      jsonb_build_object('record_id', r.id, 'notice_id', r.notice_id));
    update public.canadian_notice_records set reminded_at = now() where id = r.id;
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

-- Server only (daily job): delete records whose legal period is over.
create or replace function public.purge_canadian_notice_records()
returns integer
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_n integer;
begin
  perform private.require_server();
  perform set_config('app.canadian_purge_ok', 'on', true);
  delete from public.canadian_notice_records where retain_until < now();
  get diagnostics v_n = row_count;
  perform set_config('app.canadian_purge_ok', 'off', true);
  return v_n;
end;
$$;

revoke execute on function private.canadian_notice_guard() from public, anon, authenticated;
revoke execute on function private.canadian_retain_until(timestamptz, boolean) from public, anon, authenticated;
revoke execute on function public.start_canadian_forwarding(uuid, uuid, boolean, text) from public, anon, authenticated;
revoke execute on function public.canadian_notice_for_forwarding(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.mark_canadian_notice_forwarded(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.mark_canadian_notice_not_forwarded(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.mark_canadian_claimant_told(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.report_canadian_notice_suit(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.canadian_notice_reminders() from public, anon, authenticated;
revoke execute on function public.purge_canadian_notice_records() from public, anon, authenticated;
grant execute on function public.start_canadian_forwarding(uuid, uuid, boolean, text) to service_role;
grant execute on function public.canadian_notice_for_forwarding(uuid, uuid) to service_role;
grant execute on function public.mark_canadian_notice_forwarded(uuid, uuid, text) to service_role;
grant execute on function public.mark_canadian_notice_not_forwarded(uuid, uuid, text) to service_role;
grant execute on function public.mark_canadian_claimant_told(uuid, uuid) to service_role;
grant execute on function public.report_canadian_notice_suit(uuid, uuid) to service_role;
grant execute on function public.canadian_notice_reminders() to service_role;
grant execute on function public.purge_canadian_notice_records() to service_role;
revoke execute on function public.list_canadian_notices() from public, anon;
grant execute on function public.list_canadian_notices() to authenticated;


-- Checks (expect 12, 12, f, f):
--   select value from public.hub_settings where key in ('canadian_notice_retention_months', 'canadian_notice_suit_retention_months');
--   select has_table_privilege('anon', 'public.canadian_notice_records', 'select'),
--          has_function_privilege('authenticated', 'public.start_canadian_forwarding(uuid, uuid, boolean, text)', 'execute');
