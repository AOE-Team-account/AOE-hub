-- Policy item 3 (Leo's rules, 27 Nov 2026): appeal and counter-notice windows,
-- content states and timers. See the section comment below for the rules.
-- Can run before or after the code deploy (the new code only calls these
-- functions from its own routes and the daily cron job). Does not need 02, 05 or
-- 07. Must run AFTER 03 and 08 (require_server, private default privileges), 11
-- and 12 (int_setting, clear_copyright_strike). Safe to run more than once; never
-- overwrites a setting Carita changed.
-- Mirrors supabase/schema.sql (the "Appeal and counter-notice windows" section
-- near the end). It also replaces public.file_appeal (adds the 6-month window).

-- Same default privileges as migrations 03 and 08: new functions are server-only.
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public grant execute on functions to service_role;
alter default privileges for role postgres in schema private revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema private grant execute on functions to service_role;

-- ============================================================================
-- Appeal and counter-notice windows, content states and timers (policy item 3;
-- Leo's rules of 27 Nov 2026: Terms 12-13, Copyright Policy 4-6, DSA art. 20).
--  * Appeals are open for appeal_window_months (6, never under 6) from the day the
--    person was told about the decision. That covers community appeals about a
--    warning (file_appeal below), copyright appeals by the member (about a strike
--    or a removal) and by the person who sent the notice (about our decision on
--    it). Late appeals are refused by the database, not just the page.
--  * Content touched by a copyright notice has a state: live (no row), under_review,
--    removed or restored, with an append-only history (content_state_events).
--    "removed" hides the item the normal way (deleted_at, reason copyright-notice)
--    and puts a hold on it so the 30-day trash purge cannot destroy what may have
--    to be put back (takedown_hold_guard). Restoring clears the related strike
--    with the item 2 rules (clear_copyright_strike).
--  * Counter-notices (17 U.S.C. 512(g)(3)): the restore window is
--    counter_notice_restore_min_business_days (10) to ..._max_business_days (14)
--    business days after we receive it, unless the claimant tells us they filed a
--    court action. Business days follow business_day_rule / business_day_holidays /
--    business_day_timezone (UNDECIDED: lawyer; the holiday list is a starting
--    list to check).
--  * Restoring is a Creator action, never automatic: the law asks us to restore
--    unless a court action was reported, and only a person can check the inbox for
--    that report. The daily job (process_takedown_timers) reminds the Creator when
--    the window opens and again on the last day; it never restores by itself.
--  * The SLA reply targets are hub settings (sla_*; UNDECIDED: Carita/lawyer).
--  * Personal details in a counter-notice (name, address, phone, email) are
--    forwarded only to the person who sent the notice, because 512(g)(2)(B)
--    requires it. Inside the hub only the member who wrote it can read them (RLS),
--    and the Creator through counter_notice_detail(). Notifications never carry
--    personal details, only ids and dates.
--  * Records outlive the 30-day erase (no foreign keys) and are purged
--    takedown_record_retention_days (1095, never under 365) after the account
--    closed or the case ended (UNDECIDED: lawyer may choose 1 year).
-- ============================================================================
create table if not exists public.content_states (
  target_type text not null check (target_type in ('file', 'experience-post', 'comment')),
  target_id uuid not null,
  state text not null check (state in ('under_review', 'removed', 'restored')),
  author_id uuid not null,
  notice_id uuid,
  changed_at timestamptz not null default now(),
  primary key (target_type, target_id)
);

create table if not exists public.content_state_events (
  id bigint generated always as identity primary key,
  target_type text not null check (target_type in ('file', 'experience-post', 'comment')),
  target_id uuid not null,
  author_id uuid not null,
  notice_id uuid,
  from_state text not null check (from_state in ('live', 'under_review', 'removed', 'restored')),
  to_state text not null check (to_state in ('live', 'under_review', 'removed', 'restored')),
  reason text not null check (reason in ('notice_review', 'notice_removed', 'notice_rejected', 'counter_notice_restore', 'appeal_overturned', 'staff')),
  at timestamptz not null default now(),
  changed_by uuid,
  note text check (note is null or char_length(note) <= 1000)
);
create index if not exists content_state_events_target_idx on public.content_state_events (target_type, target_id, at);
create index if not exists content_states_author_idx on public.content_states (author_id);
create index if not exists content_state_events_author_idx on public.content_state_events (author_id);

-- Our decision on a notice and the notice sender's appeal window. Server only:
-- holds the hash of the one-time appeal link (never the link itself).
create table if not exists public.takedown_notice_decisions (
  notice_id uuid primary key,
  decision text not null check (decision in ('removed', 'rejected')),
  decided_at timestamptz not null default now(),
  decided_by uuid,
  sender_told_at timestamptz,
  sender_appeal_token_hash text check (sender_appeal_token_hash is null or sender_appeal_token_hash ~ '^[0-9a-f]{64}$'),
  sender_appeal_ends_at timestamptz
);

create table if not exists public.counter_notices (
  id uuid primary key default gen_random_uuid(),
  notice_id uuid not null,
  user_id uuid not null,
  target_type text not null check (target_type in ('file', 'experience-post', 'comment')),
  target_id uuid not null,
  -- Personal details required by 512(g)(3). Forwarded to the notice sender only.
  full_name text not null check (char_length(full_name) between 2 and 200),
  postal_address text not null check (char_length(postal_address) between 5 and 500),
  phone text not null check (char_length(phone) between 5 and 40),
  email text not null check (char_length(email) between 5 and 200),
  material_description text not null check (char_length(material_description) between 10 and 2000),
  explanation text check (explanation is null or char_length(explanation) <= 3000),
  good_faith_statement boolean not null check (good_faith_statement),
  jurisdiction_consent boolean not null check (jurisdiction_consent),
  accepts_service boolean not null check (accepts_service),
  signature text not null check (char_length(signature) between 2 and 200),
  status text not null default 'received' check (status in ('received', 'forwarded', 'suit_reported', 'restored', 'rejected', 'closed')),
  received_at timestamptz not null default now(),
  restore_earliest_at timestamptz not null,
  restore_latest_at timestamptz not null,
  sent_to_claimant_at timestamptz,
  suit_reported_at timestamptz,
  restored_at timestamptz,
  ended_at timestamptz,
  rejected_reason text check (rejected_reason is null or rejected_reason in ('incomplete', 'not_the_member', 'duplicate', 'other')),
  handled_by uuid,
  reminded_unsent_at timestamptz,
  reminded_open_at timestamptz,
  reminded_last_call_at timestamptz,
  account_closed_at timestamptz,
  check (restore_latest_at >= restore_earliest_at)
);
create unique index if not exists counter_notices_one_open_per_notice on public.counter_notices (notice_id)
  where status in ('received', 'forwarded', 'suit_reported');
create index if not exists counter_notices_user_idx on public.counter_notices (user_id, received_at desc);

create table if not exists public.copyright_appeals (
  id uuid primary key default gen_random_uuid(),
  appellant text not null check (appellant in ('member', 'notice_sender')),
  user_id uuid,
  subject text not null check (subject in ('strike', 'removal', 'notice_decision')),
  notice_id uuid,
  strike_id uuid,
  message text not null check (char_length(message) between 10 and 3000),
  status text not null default 'open' check (status in ('open', 'upheld', 'overturned')),
  created_at timestamptz not null default now(),
  window_ends_at timestamptz not null,
  decided_at timestamptz,
  decided_by uuid,
  decision_note text check (decision_note is null or char_length(decision_note) <= 2000),
  reminded_at timestamptz,
  account_closed_at timestamptz,
  check ((appellant = 'member') = (user_id is not null)),
  check (appellant = 'member' or subject = 'notice_decision'),
  check ((status = 'open') = (decided_at is null))
);
create unique index if not exists copyright_appeals_one_open on public.copyright_appeals
  (appellant, subject, coalesce(strike_id, notice_id)) where status = 'open';
create index if not exists copyright_appeals_user_idx on public.copyright_appeals (user_id, created_at desc);

alter table public.appeals add column if not exists sla_reminded_at timestamptz;

insert into public.hub_settings (key, value) values
  ('appeal_window_months', '6'::jsonb),
  ('counter_notice_restore_min_business_days', '10'::jsonb),
  ('counter_notice_restore_max_business_days', '14'::jsonb),
  ('business_day_rule', '"mon-fri-minus-holidays"'::jsonb),
  ('business_day_timezone', '"America/New_York"'::jsonb),
  ('business_day_holidays', '["2026-01-01","2026-01-19","2026-02-16","2026-05-25","2026-06-19","2026-07-03","2026-09-07","2026-10-12","2026-11-11","2026-11-26","2026-12-25","2027-01-01","2027-01-18","2027-02-15","2027-05-31","2027-06-18","2027-07-05","2027-09-06","2027-10-11","2027-11-11","2027-11-25","2027-12-24"]'::jsonb),
  ('sla_receipt_business_days', '1'::jsonb),
  ('sla_clear_notice_action_business_days', '2'::jsonb),
  ('sla_review_decision_business_days', '7'::jsonb),
  ('sla_appeal_reply_business_days', '14'::jsonb),
  ('sla_canadian_forward_business_days', '2'::jsonb),
  ('takedown_record_retention_days', '1095'::jsonb)
on conflict (key) do nothing;

-- ---- Business days --------------------------------------------------------
-- The date p_days business days after the (local) date of p_from. Weekends never
-- count; with rule mon-fri-minus-holidays the dates in business_day_holidays do
-- not count either. Bad settings fall back to the defaults instead of failing.
create or replace function private.business_date_after(p_from timestamptz, p_days integer)
returns date
language plpgsql
stable
set search_path = public
as $$
declare
  v_tz text := coalesce((select value #>> '{}' from public.hub_settings where key = 'business_day_timezone'), 'America/New_York');
  v_rule text := coalesce((select value #>> '{}' from public.hub_settings where key = 'business_day_rule'), 'mon-fri-minus-holidays');
  v_raw jsonb := (select value from public.hub_settings where key = 'business_day_holidays');
  v_hol date[] := '{}';
  v_txt text;
  v_d date;
  v_n integer := 0;
begin
  if not exists (select 1 from pg_timezone_names where name = v_tz) then v_tz := 'America/New_York'; end if;
  if v_rule <> 'mon-fri' and jsonb_typeof(v_raw) = 'array' then
    for v_txt in select jsonb_array_elements_text(v_raw) loop
      begin
        v_hol := v_hol || v_txt::date;
      exception when others then null;  -- skip a mistyped date
      end;
    end loop;
  end if;
  v_d := (p_from at time zone v_tz)::date;
  while v_n < greatest(coalesce(p_days, 0), 0) loop
    v_d := v_d + 1;
    if extract(isodow from v_d) < 6 and not (v_d = any (v_hol)) then v_n := v_n + 1; end if;
  end loop;
  return v_d;
end;
$$;

-- Start (00:00) and end (23:59:59) of a business date, in the business time zone.
create or replace function private.business_day_bounds(p_day date, out starts_at timestamptz, out ends_at timestamptz)
language plpgsql
stable
set search_path = public
as $$
declare
  v_tz text := coalesce((select value #>> '{}' from public.hub_settings where key = 'business_day_timezone'), 'America/New_York');
begin
  if not exists (select 1 from pg_timezone_names where name = v_tz) then v_tz := 'America/New_York'; end if;
  starts_at := p_day::timestamp at time zone v_tz;
  ends_at := (p_day + 1)::timestamp at time zone v_tz - interval '1 second';
end;
$$;

create or replace function private.appeal_window_end(p_from timestamptz)
returns timestamptz
language sql
stable
set search_path = public
as $$
  select p_from + make_interval(months => private.int_setting('appeal_window_months', 6, 6, 24));
$$;

-- Removed content that may still have to be put back: inside the appeal window,
-- or with an open counter-notice or appeal about the same notice.
create or replace function private.takedown_hold_active(p_type text, p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.content_states s
     where s.target_type = p_type and s.target_id = p_id and s.state = 'removed'
       and (s.changed_at > now() - make_interval(months => private.int_setting('appeal_window_months', 6, 6, 24))
            or exists (select 1 from public.counter_notices c
                        where c.notice_id = s.notice_id and c.status in ('received', 'forwarded', 'suit_reported'))
            or exists (select 1 from public.copyright_appeals a
                        where a.notice_id = s.notice_id and a.status = 'open')));
$$;

-- The trash purge skips held items (the delete is quietly left out). Erasing the
-- author's account still removes them: by then the author's profile is gone.
create or replace function private.takedown_hold_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text := case tg_table_name when 'file_posts' then 'file' when 'experience_posts' then 'experience-post' else 'comment' end;
begin
  if old.deleted_at is not null
     and exists (select 1 from public.profiles where id = old.author_id)
     and private.takedown_hold_active(v_type, old.id) then
    return null;
  end if;
  return old;
end;
$$;
drop trigger if exists file_posts_takedown_hold on public.file_posts;
create trigger file_posts_takedown_hold before delete on public.file_posts
  for each row execute function private.takedown_hold_guard();
drop trigger if exists experience_posts_takedown_hold on public.experience_posts;
create trigger experience_posts_takedown_hold before delete on public.experience_posts
  for each row execute function private.takedown_hold_guard();
drop trigger if exists comments_takedown_hold on public.comments;
create trigger comments_takedown_hold before delete on public.comments
  for each row execute function private.takedown_hold_guard();

-- History is append-only; case records keep what was filed. Rows are deleted only
-- by purge_closed_takedown_records().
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
drop trigger if exists content_state_events_guard on public.content_state_events;
create trigger content_state_events_guard before update or delete on public.content_state_events
  for each row execute function private.takedown_records_guard();
drop trigger if exists counter_notices_guard on public.counter_notices;
create trigger counter_notices_guard before update or delete on public.counter_notices
  for each row execute function private.takedown_records_guard();
drop trigger if exists copyright_appeals_guard on public.copyright_appeals;
create trigger copyright_appeals_guard before update or delete on public.copyright_appeals
  for each row execute function private.takedown_records_guard();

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
  return old;
end;
$$;
drop trigger if exists profiles_stamp_takedown_on_erase on public.profiles;
create trigger profiles_stamp_takedown_on_erase after delete on public.profiles
  for each row execute function private.stamp_takedown_records_on_account_erase();

-- ---- Access ---------------------------------------------------------------
alter table public.content_states enable row level security;
alter table public.content_state_events enable row level security;
alter table public.takedown_notice_decisions enable row level security;
alter table public.counter_notices enable row level security;
alter table public.copyright_appeals enable row level security;
revoke all on public.content_states, public.content_state_events, public.takedown_notice_decisions,
  public.counter_notices, public.copyright_appeals from public, anon, authenticated, service_role;
grant select on public.content_states, public.content_state_events, public.takedown_notice_decisions,
  public.counter_notices, public.copyright_appeals to service_role;

-- The author of an item (stored on the row, so the policy needs no function) sees its state and history (not which staff member acted
-- or their note).
grant select on public.content_states to authenticated;
grant select (id, target_type, target_id, author_id, notice_id, from_state, to_state, reason, at) on public.content_state_events to authenticated;
drop policy if exists "authors read the state of their content" on public.content_states;
create policy "authors read the state of their content" on public.content_states
  for select to authenticated using (author_id = (select auth.uid()));
drop policy if exists "authors read the state history of their content" on public.content_state_events;
create policy "authors read the state history of their content" on public.content_state_events
  for select to authenticated using (author_id = (select auth.uid()));

-- Only the member who wrote a counter-notice reads it (it is their own personal
-- data). The notice sender gets it by email from the server; nobody else in the
-- hub can read it, so a reviewer who can see the report never sees the address.
grant select (id, notice_id, user_id, target_type, target_id, full_name, postal_address, phone, email,
  material_description, explanation, good_faith_statement, jurisdiction_consent, accepts_service, signature,
  status, received_at, restore_earliest_at, restore_latest_at, sent_to_claimant_at, suit_reported_at,
  restored_at, ended_at, rejected_reason) on public.counter_notices to authenticated;
drop policy if exists "members read their own counter-notices" on public.counter_notices;
create policy "members read their own counter-notices" on public.counter_notices
  for select to authenticated using (user_id = (select auth.uid()));

grant select (id, appellant, user_id, subject, notice_id, strike_id, message, status, created_at, window_ends_at,
  decided_at, decision_note) on public.copyright_appeals to authenticated;
drop policy if exists "members read their own copyright appeals" on public.copyright_appeals;
create policy "members read their own copyright appeals" on public.copyright_appeals
  for select to authenticated using (user_id = (select auth.uid()));

-- ---- Community appeals: the 6-month window ---------------------------------
-- Same as before, plus: a warning can be appealed only within appeal_window_months
-- of the day it was given (a restriction only while it is in force, as before).
create or replace function public.file_appeal(p_kind text, p_subject uuid, p_message text)
returns uuid
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
  v_given timestamptz;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;
  if p_kind not in ('warning', 'restriction', 'other') then raise exception 'Unknown kind of appeal.'; end if;
  if p_message is null or char_length(btrim(p_message)) not between 10 and 1500 then raise exception 'Please explain in 10 to 1,500 characters.'; end if;
  if (select count(*) from public.appeals where user_id = v_uid and created_at > now() - interval '1 day') >= 3 then
    raise exception 'You have sent several appeals today. Please wait a day.';
  end if;
  if p_kind = 'warning' then
    select created_at into v_given from public.warnings where id = p_subject and user_id = v_uid and undone_at is null;
    if v_given is null then raise exception 'That warning is not on your record.'; end if;
    if now() > private.appeal_window_end(v_given) then
      raise exception 'The time to appeal this warning has ended.' using errcode = '22023';
    end if;
  end if;
  if p_kind = 'restriction' and not exists (select 1 from public.restrictions where id = p_subject and user_id = v_uid and lifted_at is null and ends_at > now()) then
    raise exception 'That restriction is not in force.';
  end if;
  if p_kind = 'other' then p_subject := null; end if;
  begin
    insert into public.appeals (user_id, kind, subject_id, message) values (v_uid, p_kind, p_subject, btrim(p_message)) returning id into v_id;
  exception when unique_violation then
    raise exception 'You already have an appeal open for this.';
  end;
  return v_id;
end;
$$;

-- ---- Content state changes (server only) -----------------------------------
create or replace function private.apply_content_state(
  p_type text, p_id uuid, p_state text, p_notice uuid, p_by uuid, p_reason text, p_note text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old text;
  v_kind text := case p_type when 'experience-post' then 'post' else p_type end;
  v_author uuid;
begin
  if p_type not in ('file', 'experience-post', 'comment') or p_id is null then
    raise exception 'This notice is not linked to an item in the hub.' using errcode = '22023';
  end if;
  if p_state not in ('under_review', 'removed', 'restored') then raise exception 'Unknown state.' using errcode = '22023'; end if;
  v_author := private.item_author(v_kind, p_id);
  if v_author is null then raise exception 'That item no longer exists.' using errcode = '22023'; end if;
  select state into v_old from public.content_states where target_type = p_type and target_id = p_id for update;
  v_old := coalesce(v_old, 'live');
  if v_old = p_state then return v_old; end if;
  insert into public.content_states (target_type, target_id, state, author_id, notice_id, changed_at)
  values (p_type, p_id, p_state, v_author, p_notice, now())
  on conflict (target_type, target_id) do update
    set state = excluded.state, notice_id = coalesce(excluded.notice_id, public.content_states.notice_id), changed_at = now();
  insert into public.content_state_events (target_type, target_id, author_id, notice_id, from_state, to_state, reason, changed_by, note)
  values (p_type, p_id, v_author, p_notice, v_old, p_state, p_reason, p_by, nullif(btrim(coalesce(p_note, '')), ''));
  if p_state = 'removed' then
    if v_kind = 'file' then
      update public.file_posts set deleted_at = now(), deleted_by = p_by, deleted_reason = 'copyright-notice' where id = p_id and deleted_at is null;
      delete from public.kb_documents where source_type = 'file-post' and source_id = p_id;
    elsif v_kind = 'post' then
      update public.experience_posts set deleted_at = now(), deleted_by = p_by, deleted_reason = 'copyright-notice' where id = p_id and deleted_at is null;
      delete from public.kb_documents where source_type = 'experience-post' and source_id = p_id;
    else
      update public.comments set deleted_at = now(), deleted_by = p_by, deleted_reason = 'copyright-notice' where id = p_id and deleted_at is null;
      perform private.drop_kb_for_comment(p_id);
    end if;
    perform private.clear_pins_for_item(v_kind, p_id);
  elsif p_state = 'restored' then
    update public.file_posts set deleted_at = null, deleted_by = null, deleted_reason = null where v_kind = 'file' and id = p_id and deleted_reason = 'copyright-notice';
    update public.experience_posts set deleted_at = null, deleted_by = null, deleted_reason = null where v_kind = 'post' and id = p_id and deleted_reason = 'copyright-notice';
    update public.comments set deleted_at = null, deleted_by = null, deleted_reason = null where v_kind = 'comment' and id = p_id and deleted_reason = 'copyright-notice';
  end if;
  return v_old;
end;
$$;

-- Clears the uncleared strike that came from this notice, if any (item 2 rules).
create or replace function private.clear_strike_for_notice(p_staff uuid, p_notice uuid, p_reason text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_strike uuid;
begin
  select id into v_strike from public.copyright_strikes where notice_id = p_notice and cleared_at is null;
  if v_strike is null then return false; end if;
  perform public.clear_copyright_strike(p_staff, v_strike, p_reason);
  return true;
end;
$$;

create or replace function private.require_creator_staff(p_staff uuid)
returns void
language plpgsql
stable
set search_path = public
as $$
begin
  if p_staff is null or not private.has_role(p_staff, 'creator') then
    raise exception 'Only the Creator can do this.' using errcode = '42501';
  end if;
end;
$$;

revoke execute on function private.business_date_after(timestamptz, integer) from public, anon, authenticated;
revoke execute on function private.business_day_bounds(date) from public, anon, authenticated;
revoke execute on function private.appeal_window_end(timestamptz) from public, anon, authenticated;
revoke execute on function private.takedown_hold_active(text, uuid) from public, anon, authenticated;
revoke execute on function private.takedown_hold_guard() from public, anon, authenticated;
revoke execute on function private.takedown_records_guard() from public, anon, authenticated;
revoke execute on function private.stamp_takedown_records_on_account_erase() from public, anon, authenticated;
revoke execute on function private.apply_content_state(text, uuid, text, uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function private.clear_strike_for_notice(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function private.require_creator_staff(uuid) from public, anon, authenticated;

-- Server only: the Creator puts a notice's item under review, removes it, or
-- rejects the notice (the item goes back to live/restored if it was hidden).
-- Removing or rejecting records the decision; the member is told in the hub
-- (no details about the notice sender).
create or replace function public.set_takedown_decision(p_staff uuid, p_notice uuid, p_decision text, p_note text)
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_n public.takedown_notices%rowtype;
  v_old text;
  v_author uuid;
  v_kind text;
begin
  perform private.require_server();
  perform private.require_creator_staff(p_staff);
  if p_decision not in ('under_review', 'removed', 'rejected') then raise exception 'Unknown decision.' using errcode = '22023'; end if;
  select * into v_n from public.takedown_notices where id = p_notice for update;
  if not found then raise exception 'No such notice.' using errcode = '22023'; end if;
  v_kind := case v_n.target_type when 'experience-post' then 'post' else v_n.target_type end;
  v_author := private.item_author(v_kind, v_n.target_id);
  if p_decision = 'under_review' then
    if exists (select 1 from public.content_states where target_type = v_n.target_type and target_id = v_n.target_id and state = 'removed') then
      raise exception 'This item is already removed.' using errcode = '22023';
    end if;
    v_old := private.apply_content_state(v_n.target_type, v_n.target_id, 'under_review', p_notice, p_staff, 'notice_review', p_note);
  elsif p_decision = 'removed' then
    v_old := private.apply_content_state(v_n.target_type, v_n.target_id, 'removed', p_notice, p_staff, 'notice_removed', p_note);
    update public.takedown_notices set status = 'removed' where id = p_notice;
  else
    select state into v_old from public.content_states where target_type = v_n.target_type and target_id = v_n.target_id;
    if v_old in ('under_review', 'removed') then
      perform private.apply_content_state(v_n.target_type, v_n.target_id, 'restored', p_notice, p_staff, 'notice_rejected', p_note);
    end if;
    update public.takedown_notices set status = 'rejected' where id = p_notice;
  end if;
  if p_decision in ('removed', 'rejected') then
    insert into public.takedown_notice_decisions (notice_id, decision, decided_at, decided_by)
    values (p_notice, p_decision, now(), p_staff)
    on conflict (notice_id) do update set decision = excluded.decision, decided_at = now(), decided_by = p_staff,
      sender_told_at = null, sender_appeal_token_hash = null, sender_appeal_ends_at = null;
  end if;
  if p_decision = 'removed' and v_author is not null then
    insert into public.notifications (user_id, body, kind, data)
    values (v_author, 'Something you shared was hidden after a copyright notice. You can send a counter-notice or an appeal.',
            'copyright-removed', jsonb_build_object('notice_id', p_notice, 'target_type', v_n.target_type, 'target_id', v_n.target_id,
              'appeal_until', private.appeal_window_end(now())));
  end if;
  perform private.log_activity(p_staff, 'takedown-' || p_decision, 'user', v_author, v_author, null,
    jsonb_build_object('notice_id', p_notice, 'from_state', coalesce(v_old, 'live')));
  return jsonb_build_object('notice_id', p_notice, 'decision', p_decision, 'previous_state', coalesce(v_old, 'live'));
end;
$$;

-- Server only: after emailing the notice sender our decision (with a one-time
-- appeal link), the server records when and stores the link's hash. Their
-- appeal window starts now.
create or replace function public.record_notice_sender_told(p_staff uuid, p_notice uuid, p_token_hash text)
returns timestamptz
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_end timestamptz := private.appeal_window_end(now());
begin
  perform private.require_server();
  perform private.require_creator_staff(p_staff);
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then raise exception 'Bad link hash.' using errcode = '22023'; end if;
  update public.takedown_notice_decisions
     set sender_told_at = now(), sender_appeal_token_hash = p_token_hash, sender_appeal_ends_at = v_end
   where notice_id = p_notice;
  if not found then raise exception 'Decide the notice first.' using errcode = '22023'; end if;
  return v_end;
end;
$$;

-- Server only: a member sends a counter-notice about their own removed item.
-- The restore window is fixed when we receive it.
create or replace function public.file_counter_notice(
  p_user uuid, p_notice uuid, p_full_name text, p_postal_address text, p_phone text, p_email text,
  p_material_description text, p_explanation text, p_good_faith boolean, p_jurisdiction boolean,
  p_accepts_service boolean, p_signature text
)
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_n public.takedown_notices%rowtype;
  v_min integer := private.int_setting('counter_notice_restore_min_business_days', 10, 10, 14);
  v_max integer;
  v_earliest timestamptz;
  v_latest timestamptz;
  v_removed_at timestamptz;
  v_id uuid;
begin
  perform private.require_server();
  v_max := greatest(v_min, private.int_setting('counter_notice_restore_max_business_days', 14, 10, 14));
  select * into v_n from public.takedown_notices where id = p_notice;
  if not found or p_user is null
     or private.item_author(case v_n.target_type when 'experience-post' then 'post' else v_n.target_type end, v_n.target_id) is distinct from p_user then
    raise exception 'You can only send a counter-notice about your own item.' using errcode = '42501';
  end if;
  select changed_at into v_removed_at from public.content_states
   where target_type = v_n.target_type and target_id = v_n.target_id and state = 'removed' and notice_id = p_notice;
  if v_removed_at is null then raise exception 'This item is not removed because of this notice.' using errcode = '22023'; end if;
  if coalesce(p_good_faith, false) is false or coalesce(p_jurisdiction, false) is false or coalesce(p_accepts_service, false) is false then
    raise exception 'Please confirm all three statements.' using errcode = '22023';
  end if;
  select starts_at into v_earliest from private.business_day_bounds(private.business_date_after(now(), v_min));
  select ends_at into v_latest from private.business_day_bounds(private.business_date_after(now(), v_max));
  begin
    insert into public.counter_notices (notice_id, user_id, target_type, target_id, full_name, postal_address, phone, email,
      material_description, explanation, good_faith_statement, jurisdiction_consent, accepts_service, signature,
      restore_earliest_at, restore_latest_at)
    values (p_notice, p_user, v_n.target_type, v_n.target_id, btrim(p_full_name), btrim(p_postal_address), btrim(p_phone),
      lower(btrim(p_email)), btrim(p_material_description), nullif(btrim(coalesce(p_explanation, '')), ''), true, true, true,
      btrim(p_signature), v_earliest, v_latest)
    returning id into v_id;
  exception when unique_violation then
    raise exception 'A counter-notice for this item is already being handled.' using errcode = '23505';
  end;
  perform private.notify_creators('A counter-notice arrived. Forward it to the notice sender.', 'counter-notice-received',
    jsonb_build_object('counter_notice_id', v_id, 'notice_id', p_notice, 'restore_earliest_at', v_earliest, 'restore_latest_at', v_latest));
  return jsonb_build_object('id', v_id, 'restore_earliest_at', v_earliest, 'restore_latest_at', v_latest);
end;
$$;

-- Server only, Creator: the full counter-notice and the notice sender's email, so
-- the server can forward it (512(g)(2)(B)). Used only by the forwarding route.
create or replace function public.counter_notice_for_forwarding(p_staff uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v jsonb;
begin
  perform private.require_server();
  perform private.require_creator_staff(p_staff);
  select to_jsonb(c) - 'handled_by' - 'reminded_unsent_at' - 'reminded_open_at' - 'reminded_last_call_at' - 'account_closed_at'
         || jsonb_build_object('claimant_email', n.claimant_email, 'claimant_name', n.claimant_name, 'infringing_url', n.infringing_url)
    into v
    from public.counter_notices c join public.takedown_notices n on n.id = c.notice_id
   where c.id = p_id and c.status in ('received', 'forwarded');
  if v is null then raise exception 'No counter-notice waiting to be forwarded.' using errcode = '22023'; end if;
  return v;
end;
$$;

-- Server only: the email to the notice sender went out.
create or replace function public.mark_counter_notice_forwarded(p_staff uuid, p_id uuid)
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
  perform private.require_creator_staff(p_staff);
  update public.counter_notices set status = 'forwarded', sent_to_claimant_at = coalesce(sent_to_claimant_at, now()), handled_by = p_staff
   where id = p_id and status in ('received', 'forwarded') returning user_id into v_user;
  if v_user is null then raise exception 'No counter-notice waiting to be forwarded.' using errcode = '22023'; end if;
  insert into public.notifications (user_id, body, kind, data)
  values (v_user, 'Your counter-notice was sent on. The timer to put your item back is running.', 'counter-notice-forwarded',
          jsonb_build_object('counter_notice_id', p_id));
end;
$$;

-- Server only: the notice sender told us they filed a court action. The item
-- stays down; the member is told (without the sender's details).
create or replace function public.report_counter_notice_suit(p_staff uuid, p_id uuid)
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
  perform private.require_creator_staff(p_staff);
  update public.counter_notices set status = 'suit_reported', suit_reported_at = now(), handled_by = p_staff
   where id = p_id and status in ('received', 'forwarded') and restored_at is null returning user_id into v_user;
  if v_user is null then raise exception 'This counter-notice is not waiting for its timer.' using errcode = '22023'; end if;
  insert into public.notifications (user_id, body, kind, data)
  values (v_user, 'The notice sender reported a court action, so your item stays hidden for now.', 'counter-notice-suit',
          jsonb_build_object('counter_notice_id', p_id));
  perform private.log_activity(p_staff, 'counter-notice-suit-reported', 'user', v_user, v_user, null, jsonb_build_object('counter_notice_id', p_id));
end;
$$;

-- Server only: the Creator puts the item back once the window has opened and no
-- court action was reported. Clears the strike from that notice.
create or replace function public.restore_after_counter_notice(p_staff uuid, p_id uuid)
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  c public.counter_notices%rowtype;
  v_cleared boolean;
begin
  perform private.require_server();
  perform private.require_creator_staff(p_staff);
  select * into c from public.counter_notices where id = p_id for update;
  if not found then raise exception 'No such counter-notice.' using errcode = '22023'; end if;
  if c.status <> 'forwarded' then raise exception 'Only a forwarded counter-notice without a reported court action can lead to a restore.' using errcode = '22023'; end if;
  if now() < c.restore_earliest_at then raise exception 'Too early: the item can be put back from %.', c.restore_earliest_at using errcode = '22023'; end if;
  perform private.apply_content_state(c.target_type, c.target_id, 'restored', c.notice_id, p_staff, 'counter_notice_restore', null);
  update public.counter_notices set status = 'restored', restored_at = now(), ended_at = now(), handled_by = p_staff where id = p_id;
  v_cleared := private.clear_strike_for_notice(p_staff, c.notice_id, 'counter_notice_restore');
  insert into public.notifications (user_id, body, kind, data)
  values (c.user_id, 'Your item is back after your counter-notice.', 'counter-notice-restored', jsonb_build_object('counter_notice_id', p_id));
  return jsonb_build_object('restored', true, 'strike_cleared', v_cleared, 'late', now() > c.restore_latest_at);
end;
$$;

-- Server only: refuse an incomplete or invalid counter-notice, or close a case
-- that ended another way (for example after the court action).
create or replace function public.end_counter_notice(p_staff uuid, p_id uuid, p_status text, p_reason text)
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
  perform private.require_creator_staff(p_staff);
  if p_status not in ('rejected', 'closed') then raise exception 'Unknown status.' using errcode = '22023'; end if;
  if p_status = 'rejected' and (p_reason is null or p_reason not in ('incomplete', 'not_the_member', 'duplicate', 'other')) then
    raise exception 'Pick a reason.' using errcode = '22023';
  end if;
  update public.counter_notices
     set status = p_status, ended_at = now(), handled_by = p_staff,
         rejected_reason = case when p_status = 'rejected' then p_reason end
   where id = p_id and status in ('received', 'forwarded', 'suit_reported')
         and (p_status = 'closed' or status = 'received')
  returning user_id into v_user;
  if v_user is null then raise exception 'This counter-notice cannot be ended that way now.' using errcode = '22023'; end if;
  insert into public.notifications (user_id, body, kind, data)
  values (v_user, case p_status when 'rejected' then 'Your counter-notice could not be accepted. Check the reason and try again.'
                  else 'Your counter-notice case is closed.' end,
          'counter-notice-' || p_status, jsonb_build_object('counter_notice_id', p_id, 'reason', p_reason));
end;
$$;

-- Server only: a member appeals a strike or a removal, within the window from
-- the day they were told (strike given / item removed).
create or replace function public.file_copyright_appeal(p_user uuid, p_subject text, p_subject_id uuid, p_message text)
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_from timestamptz;
  v_notice uuid;
  v_strike uuid;
  v_end timestamptz;
  v_id uuid;
begin
  perform private.require_server();
  if p_user is null then raise exception 'Sign in required.' using errcode = '42501'; end if;
  if p_message is null or char_length(btrim(p_message)) not between 10 and 3000 then
    raise exception 'Please explain in 10 to 3,000 characters.' using errcode = '22023';
  end if;
  if (select count(*) from public.copyright_appeals where user_id = p_user and created_at > now() - interval '1 day') >= 3 then
    raise exception 'You have sent several appeals today. Please wait a day.' using errcode = '22023';
  end if;
  if p_subject = 'strike' then
    select created_at, notice_id, id into v_from, v_notice, v_strike from public.copyright_strikes
     where id = p_subject_id and user_id = p_user and cleared_at is null;
    if v_from is null then raise exception 'That strike is not on your record.' using errcode = '22023'; end if;
  elsif p_subject = 'removal' then
    select s.changed_at, s.notice_id into v_from, v_notice from public.content_states s
      join public.takedown_notices n on n.id = s.notice_id
     where s.notice_id = p_subject_id and s.state = 'removed' and s.target_type = n.target_type and s.target_id = n.target_id
       and private.item_author(case n.target_type when 'experience-post' then 'post' else n.target_type end, n.target_id) = p_user;
    if v_from is null then raise exception 'That item is not removed.' using errcode = '22023'; end if;
  else
    raise exception 'Unknown kind of appeal.' using errcode = '22023';
  end if;
  v_end := private.appeal_window_end(v_from);
  if now() > v_end then raise exception 'The time to appeal this decision has ended.' using errcode = '22023'; end if;
  begin
    insert into public.copyright_appeals (appellant, user_id, subject, notice_id, strike_id, message, window_ends_at)
    values ('member', p_user, p_subject, v_notice, v_strike, btrim(p_message), v_end) returning id into v_id;
  exception when unique_violation then
    raise exception 'You already have an appeal open for this.' using errcode = '23505';
  end;
  perform private.notify_creators('A copyright appeal arrived.', 'copyright-appeal', jsonb_build_object('appeal_id', v_id));
  return jsonb_build_object('id', v_id, 'window_ends_at', v_end);
end;
$$;

-- Server only: the notice sender appeals our decision on their notice using the
-- one-time link from the decision email (the server passes the link's hash).
create or replace function public.file_notice_sender_appeal(p_notice uuid, p_token_hash text, p_message text)
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  d public.takedown_notice_decisions%rowtype;
  v_id uuid;
begin
  perform private.require_server();
  select * into d from public.takedown_notice_decisions where notice_id = p_notice;
  if not found or d.sender_appeal_token_hash is null or p_token_hash is null or d.sender_appeal_token_hash <> p_token_hash then
    raise exception 'This appeal link is not valid.' using errcode = '42501';
  end if;
  if now() > d.sender_appeal_ends_at then raise exception 'The time to appeal this decision has ended.' using errcode = '22023'; end if;
  if p_message is null or char_length(btrim(p_message)) not between 10 and 3000 then
    raise exception 'Please explain in 10 to 3,000 characters.' using errcode = '22023';
  end if;
  begin
    insert into public.copyright_appeals (appellant, subject, notice_id, message, window_ends_at)
    values ('notice_sender', 'notice_decision', p_notice, btrim(p_message), d.sender_appeal_ends_at) returning id into v_id;
  exception when unique_violation then
    raise exception 'An appeal about this notice is already open.' using errcode = '23505';
  end;
  perform private.notify_creators('A notice sender appealed a decision.', 'copyright-appeal', jsonb_build_object('appeal_id', v_id));
  return jsonb_build_object('id', v_id);
end;
$$;

-- Server only: the Creator decides a copyright appeal. A member who wins gets the
-- strike cleared and the item back; a notice sender who wins gets the item
-- removed (a strike, if any, is a separate Creator action under item 2).
create or replace function public.decide_copyright_appeal(p_staff uuid, p_id uuid, p_outcome text, p_note text)
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  a public.copyright_appeals%rowtype;
  n public.takedown_notices%rowtype;
  v_state text;
  v_cleared boolean := false;
  v_restored boolean := false;
  v_removed boolean := false;
begin
  perform private.require_server();
  perform private.require_creator_staff(p_staff);
  if p_outcome not in ('upheld', 'overturned') then raise exception 'Unknown outcome.' using errcode = '22023'; end if;
  select * into a from public.copyright_appeals where id = p_id for update;
  if not found or a.status <> 'open' then raise exception 'No open appeal with that id.' using errcode = '22023'; end if;
  if a.user_id = p_staff then raise exception 'You cannot decide your own appeal.' using errcode = '42501'; end if;
  update public.copyright_appeals set status = p_outcome, decided_at = now(), decided_by = p_staff,
         decision_note = nullif(btrim(coalesce(p_note, '')), '') where id = p_id;
  if p_outcome = 'overturned' then
    select * into n from public.takedown_notices where id = a.notice_id;
    if a.appellant = 'member' then
      if a.strike_id is not null then
        if exists (select 1 from public.copyright_strikes where id = a.strike_id and cleared_at is null) then
          perform public.clear_copyright_strike(p_staff, a.strike_id, 'appeal_overturned');
          v_cleared := true;
        end if;
      elsif a.notice_id is not null then
        v_cleared := private.clear_strike_for_notice(p_staff, a.notice_id, 'appeal_overturned');
      end if;
      if n.id is not null then
        select state into v_state from public.content_states where target_type = n.target_type and target_id = n.target_id;
        if v_state = 'removed' then
          perform private.apply_content_state(n.target_type, n.target_id, 'restored', n.id, p_staff, 'appeal_overturned', p_note);
          v_restored := true;
        end if;
      end if;
    elsif n.id is not null and n.target_id is not null then
      perform private.apply_content_state(n.target_type, n.target_id, 'removed', n.id, p_staff, 'appeal_overturned', p_note);
      update public.takedown_notices set status = 'removed' where id = n.id;
      v_removed := true;
    end if;
  end if;
  if a.user_id is not null then
    insert into public.notifications (user_id, body, kind, data)
    values (a.user_id, 'Your copyright appeal has a decision.', 'copyright-appeal-decided',
            jsonb_build_object('appeal_id', p_id, 'outcome', p_outcome));
  end if;
  return jsonb_build_object('outcome', p_outcome, 'strike_cleared', v_cleared, 'restored', v_restored, 'removed', v_removed,
    'notice_sender_appeal', a.appellant = 'notice_sender');
end;
$$;

-- Creator panel (signed-in Creator): the takedown case queue, one row per notice
-- with its timers. No personal details of either side.
create or replace function public.takedown_case_queue()
returns table (
  notice_id uuid, notice_status text, notice_received_at timestamptz, target_type text, target_id uuid,
  content_state text, state_changed_at timestamptz, decided_at timestamptz, sender_told_at timestamptz,
  sender_appeal_ends_at timestamptz, counter_notice_id uuid, counter_notice_status text,
  counter_notice_received_at timestamptz, restore_earliest_at timestamptz, restore_latest_at timestamptz,
  sent_to_claimant_at timestamptz, suit_reported_at timestamptz, open_appeals integer
)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can see takedown cases.' using errcode = '42501';
  end if;
  return query
    select n.id, n.status, n.created_at, n.target_type, n.target_id,
           coalesce(s.state, 'live'), s.changed_at, d.decided_at, d.sender_told_at, d.sender_appeal_ends_at,
           c.id, c.status, c.received_at, c.restore_earliest_at, c.restore_latest_at, c.sent_to_claimant_at, c.suit_reported_at,
           (select count(*)::integer from public.copyright_appeals a where a.notice_id = n.id and a.status = 'open')
      from public.takedown_notices n
      left join public.content_states s on s.target_type = n.target_type and s.target_id = n.target_id
      left join public.takedown_notice_decisions d on d.notice_id = n.id
      left join lateral (select * from public.counter_notices c0 where c0.notice_id = n.id
                          order by c0.received_at desc limit 1) c on true
     where n.status = 'open' or c.status in ('received', 'forwarded', 'suit_reported')
        or exists (select 1 from public.copyright_appeals a where a.notice_id = n.id and a.status = 'open')
     order by coalesce(c.restore_latest_at, n.created_at);
end;
$$;

-- Creator panel: open copyright appeals (the message, never contact details).
create or replace function public.list_copyright_appeals()
returns table (id uuid, appellant text, subject text, notice_id uuid, strike_id uuid, message text,
               created_at timestamptz, window_ends_at timestamptz, reply_due_at timestamptz)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can see copyright appeals.' using errcode = '42501';
  end if;
  return query
    select a.id, a.appellant, a.subject, a.notice_id, a.strike_id, a.message, a.created_at, a.window_ends_at,
           (private.business_day_bounds(private.business_date_after(a.created_at,
              private.int_setting('sla_appeal_reply_business_days', 14, 1, 60)))).ends_at
      from public.copyright_appeals a where a.status = 'open' order by a.created_at;
end;
$$;

-- Server only (daily job): reminders to the Creator. Never restores anything and
-- never puts personal details in a notification.
create or replace function public.process_takedown_timers()
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  r record;
  v_unsent integer := 0;
  v_open integer := 0;
  v_last integer := 0;
  v_appeals integer := 0;
  v_receipt integer := private.int_setting('sla_receipt_business_days', 1, 0, 30);
  v_reply integer := private.int_setting('sla_appeal_reply_business_days', 14, 1, 60);
begin
  perform private.require_server();
  for r in select id, notice_id, received_at from public.counter_notices
            where status = 'received' and reminded_unsent_at is null
              and now() > (private.business_day_bounds(private.business_date_after(received_at, v_receipt))).ends_at loop
    perform private.notify_creators('A counter-notice is still waiting to be forwarded to the notice sender.', 'counter-notice-unsent',
      jsonb_build_object('counter_notice_id', r.id, 'notice_id', r.notice_id));
    update public.counter_notices set reminded_unsent_at = now() where id = r.id;
    v_unsent := v_unsent + 1;
  end loop;
  for r in select id, notice_id, restore_latest_at from public.counter_notices
            where status = 'forwarded' and reminded_open_at is null and now() >= restore_earliest_at loop
    perform private.notify_creators('A counter-notice restore window is open. Check the inbox for a court action, then put the item back.',
      'counter-notice-restore-open', jsonb_build_object('counter_notice_id', r.id, 'notice_id', r.notice_id, 'restore_latest_at', r.restore_latest_at));
    update public.counter_notices set reminded_open_at = now() where id = r.id;
    v_open := v_open + 1;
  end loop;
  for r in select id, notice_id, restore_latest_at from public.counter_notices
            where status = 'forwarded' and reminded_last_call_at is null and now() >= restore_latest_at - interval '1 day' loop
    perform private.notify_creators('Last day: a counter-notice item must be put back unless a court action was reported.',
      'counter-notice-restore-last-day', jsonb_build_object('counter_notice_id', r.id, 'notice_id', r.notice_id, 'restore_latest_at', r.restore_latest_at));
    update public.counter_notices set reminded_last_call_at = now() where id = r.id;
    v_last := v_last + 1;
  end loop;
  for r in select id from public.copyright_appeals
            where status = 'open' and reminded_at is null
              and now() > (private.business_day_bounds(private.business_date_after(created_at, v_reply))).ends_at loop
    perform private.notify_creators('A copyright appeal has passed its reply target.', 'copyright-appeal-overdue', jsonb_build_object('appeal_id', r.id));
    update public.copyright_appeals set reminded_at = now() where id = r.id;
    v_appeals := v_appeals + 1;
  end loop;
  for r in select id from public.appeals
            where status = 'open' and sla_reminded_at is null
              and now() > (private.business_day_bounds(private.business_date_after(created_at, v_reply))).ends_at loop
    perform private.notify_creators('An appeal has passed its reply target.', 'appeal-overdue', jsonb_build_object('appeal_id', r.id));
    update public.appeals set sla_reminded_at = now() where id = r.id;
    v_appeals := v_appeals + 1;
  end loop;
  return jsonb_build_object('unsent', v_unsent, 'restore_open', v_open, 'restore_last_day', v_last, 'appeals_overdue', v_appeals);
end;
$$;

-- Server only (daily job): delete case records after the retention period.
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
  -- Catch any account that was erased without the trigger (defensive).
  update public.counter_notices c set account_closed_at = now()
   where account_closed_at is null and not exists (select 1 from public.profiles p where p.id = c.user_id);
  get diagnostics v_stamped = row_count;
  update public.copyright_appeals a set account_closed_at = now()
   where user_id is not null and account_closed_at is null and not exists (select 1 from public.profiles p where p.id = a.user_id);
  perform set_config('app.takedown_purge_ok', 'on', true);
  delete from public.counter_notices
   where (account_closed_at is not null and account_closed_at < v_cut)
      or (ended_at is not null and ended_at < v_cut);
  get diagnostics v_cn = row_count;
  delete from public.copyright_appeals
   where (account_closed_at is not null and account_closed_at < v_cut)
      or (decided_at is not null and decided_at < v_cut);
  get diagnostics v_ap = row_count;
  delete from public.content_state_events e
   where e.at < v_cut
     and private.item_author(case e.target_type when 'experience-post' then 'post' else e.target_type end, e.target_id) is null;
  get diagnostics v_ev = row_count;
  perform set_config('app.takedown_purge_ok', 'off', true);
  delete from public.content_states s
   where s.changed_at < v_cut
     and private.item_author(case s.target_type when 'experience-post' then 'post' else s.target_type end, s.target_id) is null;
  get diagnostics v_st = row_count;
  return jsonb_build_object('closed_stamped', v_stamped, 'counter_notices', v_cn, 'appeals', v_ap, 'events', v_ev, 'states', v_st);
end;
$$;

-- Server only: stored files (file_assets / post_media ids, as list_expired_storage
-- returns them) the trash purge must not delete yet, because their item is held.
-- Items of a closed account are not held (the case ends with the account).
create or replace function public.takedown_held_storage_ids()
returns setof uuid
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  perform private.require_server();
  return query
    with held as (
      select s.target_type, s.target_id from public.content_states s
       where s.state = 'removed' and s.target_type in ('file', 'experience-post')
         and private.takedown_hold_active(s.target_type, s.target_id)
         and exists (select 1 from public.profiles pr where pr.id = s.author_id and pr.account_status <> 'deleted'))
    select a.id from public.file_assets a join held h on h.target_type = 'file' and h.target_id = a.file_post_id
    union all
    select m.id from public.post_media m join held h
      on (m.owner_type = 'file' and h.target_type = 'file' and h.target_id = m.owner_id)
      or (m.owner_type = 'experience' and h.target_type = 'experience-post' and h.target_id = m.owner_id);
end;
$$;

revoke execute on function public.set_takedown_decision(uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function public.record_notice_sender_told(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.file_counter_notice(uuid, uuid, text, text, text, text, text, text, boolean, boolean, boolean, text) from public, anon, authenticated;
revoke execute on function public.counter_notice_for_forwarding(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.mark_counter_notice_forwarded(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.report_counter_notice_suit(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.restore_after_counter_notice(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.end_counter_notice(uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function public.file_copyright_appeal(uuid, text, uuid, text) from public, anon, authenticated;
revoke execute on function public.file_notice_sender_appeal(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.decide_copyright_appeal(uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function public.process_takedown_timers() from public, anon, authenticated;
revoke execute on function public.purge_closed_takedown_records() from public, anon, authenticated;
revoke execute on function public.takedown_held_storage_ids() from public, anon, authenticated;
revoke execute on function public.takedown_case_queue() from public, anon;
revoke execute on function public.list_copyright_appeals() from public, anon;
revoke execute on function public.file_appeal(text, uuid, text) from public, anon;
grant execute on function public.set_takedown_decision(uuid, uuid, text, text) to service_role;
grant execute on function public.record_notice_sender_told(uuid, uuid, text) to service_role;
grant execute on function public.file_counter_notice(uuid, uuid, text, text, text, text, text, text, boolean, boolean, boolean, text) to service_role;
grant execute on function public.counter_notice_for_forwarding(uuid, uuid) to service_role;
grant execute on function public.mark_counter_notice_forwarded(uuid, uuid) to service_role;
grant execute on function public.report_counter_notice_suit(uuid, uuid) to service_role;
grant execute on function public.restore_after_counter_notice(uuid, uuid) to service_role;
grant execute on function public.end_counter_notice(uuid, uuid, text, text) to service_role;
grant execute on function public.file_copyright_appeal(uuid, text, uuid, text) to service_role;
grant execute on function public.file_notice_sender_appeal(uuid, text, text) to service_role;
grant execute on function public.decide_copyright_appeal(uuid, uuid, text, text) to service_role;
grant execute on function public.process_takedown_timers() to service_role;
grant execute on function public.purge_closed_takedown_records() to service_role;
grant execute on function public.takedown_held_storage_ids() to service_role;
grant execute on function public.takedown_case_queue() to authenticated, service_role;
grant execute on function public.list_copyright_appeals() to authenticated, service_role;
grant execute on function public.file_appeal(text, uuid, text) to authenticated;


-- Checks (expect f, f, t, f, t, 6):
--   select has_table_privilege('anon', 'public.counter_notices', 'select'),
--          has_column_privilege('authenticated', 'public.counter_notices', 'handled_by', 'select'),
--          has_column_privilege('authenticated', 'public.counter_notices', 'restore_latest_at', 'select'),
--          has_function_privilege('authenticated', 'public.restore_after_counter_notice(uuid, uuid)', 'execute'),
--          has_function_privilege('service_role', 'public.process_takedown_timers()', 'execute'),
--          (select value from public.hub_settings where key = 'appeal_window_months');
