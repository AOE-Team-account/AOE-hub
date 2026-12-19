-- AOEhub database setup, part 3 of 4. Run the parts in order (1, 2, 3 ...). Each part is safe to run again.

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
--    takedown_record_retention_days (365, never under 365) after the account
--    closed or the case ended (1 year: Carita, 27 Nov 2026).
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
  ('takedown_record_retention_days', '365'::jsonb)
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


-- ============================================================================
-- Moderation records kept 1 year after the account closes (Leo's rules section
-- 0.5; Carita's decision of 27 Nov 2026, 16:34).
--  * Reports, appeals, warnings, restrictions, item notices and the activity-log
--    entries about an account (our decisions) used to be deleted with the account
--    30 days after it was closed. Now every deleted row of these tables is first
--    copied, whole, into moderation_archive. The live tables and every feature that
--    reads them stay exactly as before (an erased account's rows still leave the
--    queues), but nothing is lost.
--  * The archive remembers whose account the record is about and is stamped with
--    the day that account closed. purge_closed_moderation_records() deletes rows
--    moderation_record_retention_after_close_days (365; 1095 if the setting is
--    missing; never under 365) after that day. Rows about nobody in particular
--    are deleted the same number of days after they were archived. Records of a
--    member whose account is still open are kept.
--  * Server and Creator only: members never read the archive.
-- ============================================================================
create table if not exists public.moderation_archive (
  id bigint generated always as identity primary key,
  source text not null check (source in ('reports', 'appeals', 'warnings', 'restrictions', 'item_notices', 'activity_log')),
  source_id text not null,
  subject_user_id uuid,
  record jsonb not null,
  archived_at timestamptz not null default now(),
  account_closed_at timestamptz
);
create index if not exists moderation_archive_subject_idx on public.moderation_archive (subject_user_id);
create index if not exists moderation_archive_closed_idx on public.moderation_archive (account_closed_at) where account_closed_at is not null;

insert into public.hub_settings (key, value) values
  ('moderation_record_retention_after_close_days', '365'::jsonb)
on conflict (key) do nothing;

-- The closing day of an account, if it is closed. While the account is being
-- erased its profile is already gone, so the profiles trigger below leaves the day
-- in a transaction-local setting for the rows deleted along with it.
create or replace function private.account_closed_day(p_user uuid)
returns timestamptz
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select case when account_status = 'deleted' then coalesce(account_status_changed_at, now()) end
       from public.profiles where id = p_user),
    nullif(current_setting('aoe.erasing_' || replace(p_user::text, '-', ''), true), '')::timestamptz);
$$;

create or replace function private.note_account_erase()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('aoe.erasing_' || replace(old.id::text, '-', ''),
    (case when old.account_status = 'deleted' and old.account_status_changed_at is not null
          then old.account_status_changed_at else now() end)::text, true);
  return old;
end;
$$;
drop trigger if exists profiles_note_erase on public.profiles;
create trigger profiles_note_erase before delete on public.profiles
  for each row execute function private.note_account_erase();

create or replace function private.archive_moderation_record()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_subject uuid;
  v_id text;
begin
  if tg_table_name = 'reports' then
    v_id := old.id::text;
    v_subject := coalesce(
      case when old.target_type in ('user', 'profile-picture') then old.target_id
           else private.item_author(case old.target_type when 'experience-post' then 'post' else old.target_type end, old.target_id) end,
      old.reported_by);
  elsif tg_table_name = 'appeals' then
    v_id := old.id::text; v_subject := old.user_id;
  elsif tg_table_name = 'warnings' then
    v_id := old.id::text; v_subject := old.user_id;
  elsif tg_table_name = 'restrictions' then
    v_id := old.id::text; v_subject := old.user_id;
  elsif tg_table_name = 'activity_log' then
    v_id := old.id::text; v_subject := old.subject_user_id;
  else -- item_notices
    v_id := old.item_kind || ':' || old.item_id::text;
    v_subject := coalesce(private.item_author(old.item_kind, old.item_id),
                          nullif(current_setting('app.archive_item_author', true), '')::uuid);
  end if;
  insert into public.moderation_archive (source, source_id, subject_user_id, record, account_closed_at)
  values (tg_table_name, v_id, v_subject, to_jsonb(old), private.account_closed_day(v_subject));
  return old;
end;
$$;

drop trigger if exists reports_archive_on_delete on public.reports;
create trigger reports_archive_on_delete after delete on public.reports
  for each row execute function private.archive_moderation_record();
drop trigger if exists appeals_archive_on_delete on public.appeals;
create trigger appeals_archive_on_delete after delete on public.appeals
  for each row execute function private.archive_moderation_record();
drop trigger if exists warnings_archive_on_delete on public.warnings;
create trigger warnings_archive_on_delete after delete on public.warnings
  for each row execute function private.archive_moderation_record();
drop trigger if exists restrictions_archive_on_delete on public.restrictions;
create trigger restrictions_archive_on_delete after delete on public.restrictions
  for each row execute function private.archive_moderation_record();
drop trigger if exists item_notices_archive_on_delete on public.item_notices;
create trigger item_notices_archive_on_delete after delete on public.item_notices
  for each row execute function private.archive_moderation_record();
drop trigger if exists activity_log_archive_on_delete on public.activity_log;
create trigger activity_log_archive_on_delete after delete on public.activity_log
  for each row when (old.subject_user_id is not null) execute function private.archive_moderation_record();

-- A notice on an item that is erased for good is archived with the item's author
-- (before, it stayed behind with nothing pointing to it).
create or replace function private.archive_notices_of_erased_item()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_kind text := case tg_table_name when 'file_posts' then 'file' when 'experience_posts' then 'post' else 'comment' end;
begin
  if exists (select 1 from public.item_notices where item_kind = v_kind and item_id = old.id) then
    perform set_config('app.archive_item_author', old.author_id::text, true);
    delete from public.item_notices where item_kind = v_kind and item_id = old.id;
    perform set_config('app.archive_item_author', '', true);
  end if;
  return old;
end;
$$;
drop trigger if exists file_posts_archive_notices on public.file_posts;
create trigger file_posts_archive_notices after delete on public.file_posts
  for each row execute function private.archive_notices_of_erased_item();
drop trigger if exists experience_posts_archive_notices on public.experience_posts;
create trigger experience_posts_archive_notices after delete on public.experience_posts
  for each row execute function private.archive_notices_of_erased_item();
drop trigger if exists comments_archive_notices on public.comments;
create trigger comments_archive_notices after delete on public.comments
  for each row execute function private.archive_notices_of_erased_item();

-- The archive is append-only: the closing day may be stamped once; rows are deleted
-- only by purge_closed_moderation_records().
create or replace function private.moderation_archive_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('app.moderation_purge_ok', true) = 'on' then return old; end if;
    raise exception 'Archived moderation records are kept for the retention period.' using errcode = '42501';
  end if;
  if old.account_closed_at is null and new.account_closed_at is not null
     and (to_jsonb(new) - 'account_closed_at') = (to_jsonb(old) - 'account_closed_at') then
    return new;
  end if;
  raise exception 'Archived moderation records cannot be changed.' using errcode = '42501';
end;
$$;
drop trigger if exists moderation_archive_guard on public.moderation_archive;
create trigger moderation_archive_guard before update or delete on public.moderation_archive
  for each row execute function private.moderation_archive_guard();

create or replace function private.stamp_moderation_archive_on_account_erase()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.moderation_archive
     set account_closed_at = case when old.account_status = 'deleted' and old.account_status_changed_at is not null
                                  then old.account_status_changed_at else now() end
   where subject_user_id = old.id and account_closed_at is null;
  return old;
end;
$$;
drop trigger if exists profiles_stamp_moderation_archive_on_erase on public.profiles;
create trigger profiles_stamp_moderation_archive_on_erase after delete on public.profiles
  for each row execute function private.stamp_moderation_archive_on_account_erase();

alter table public.moderation_archive enable row level security;
revoke all on public.moderation_archive from public, anon, authenticated, service_role;
grant select on public.moderation_archive to service_role;

-- Creator panel: the archived records about one account (for a complaint, an
-- authority's request or a returning infringer).
create or replace function public.list_moderation_archive(p_user uuid)
returns table (source text, source_id text, record jsonb, archived_at timestamptz, account_closed_at timestamptz)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if auth.uid() is null or not private.creator_unlocked(true) then
    raise exception 'Only the Creator can see archived moderation records.' using errcode = '42501';
  end if;
  return query select a.source, a.source_id, a.record, a.archived_at, a.account_closed_at
                 from public.moderation_archive a where a.subject_user_id = p_user order by a.archived_at;
end;
$$;

-- Server only (daily, from /api/cron/purge-trash).
create or replace function public.purge_closed_moderation_records()
returns jsonb
language plpgsql
security definer
volatile
set search_path = public
as $$
declare
  v_days integer := private.int_setting('moderation_record_retention_after_close_days', 1095, 365, 36500);
  v_cut timestamptz := now() - make_interval(days => v_days);
  v_stamped integer;
  v_purged integer;
begin
  perform private.require_server();
  -- Start the clock for an account removed some other way (defensive).
  update public.moderation_archive a set account_closed_at = now()
   where account_closed_at is null and subject_user_id is not null
     and not exists (select 1 from public.profiles p where p.id = a.subject_user_id);
  get diagnostics v_stamped = row_count;
  perform set_config('app.moderation_purge_ok', 'on', true);
  delete from public.moderation_archive
   where account_closed_at < v_cut or (subject_user_id is null and archived_at < v_cut);
  get diagnostics v_purged = row_count;
  perform set_config('app.moderation_purge_ok', 'off', true);
  return jsonb_build_object('moderation_days', v_days, 'moderation_closed_stamped', v_stamped, 'moderation_purged', v_purged);
end;
$$;

revoke execute on function private.account_closed_day(uuid) from public, anon, authenticated;
revoke execute on function private.note_account_erase() from public, anon, authenticated;
revoke execute on function private.archive_moderation_record() from public, anon, authenticated;
revoke execute on function private.archive_notices_of_erased_item() from public, anon, authenticated;
revoke execute on function private.moderation_archive_guard() from public, anon, authenticated;
revoke execute on function private.stamp_moderation_archive_on_account_erase() from public, anon, authenticated;
revoke execute on function public.purge_closed_moderation_records() from public, anon, authenticated;
revoke execute on function public.list_moderation_archive(uuid) from public, anon;
grant execute on function public.purge_closed_moderation_records() to service_role;
grant execute on function public.list_moderation_archive(uuid) to authenticated, service_role;


-- ============================================================================
-- Clearly baseless notices (policy item 4; Leo's rules section 4: Terms 12.3,
-- Copyright 5A, DSA art. 23) and notice-sender retention (section 0.5).
--  * The Creator marks a notice as clearly baseless with a reason (the sender's
--    own or plainly allowed material, a rejected claim repeated with nothing new,
--    harassment, a demand for money or personal information, other). The first
--    time, the sender gets a warning; after that their notices are not handled for
--    baseless_notice_suspension_days (Carita, 27 Nov 2026 5:03 PM: 90 days).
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
  ('baseless_notice_suspension_days', '90'::jsonb),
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
    v_until := now() + make_interval(days => private.int_setting('baseless_notice_suspension_days', 90, 1, 3650));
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


-- ============================================================================
-- Accounts are 18+ only by default (policy item 5; Carita's decision of 27 Nov
-- 2026; Leo's rules section 5: Terms 2.1-2.2, Privacy 11.1).
--  * minimum_signup_age (hub setting, 18; never under 18 here: allowing 13-17
--    would first need the parental-consent rules in Leo's section 5, which are
--    UNDECIDED and not built).
--  * Every new account must carry the sign-up form's age confirmation
--    (age_attested_min) at or above that age, and accepted_terms as true or the
--    exact string "true", or the database refuses to create it (AOE-SIGNUP-01).
--    The Supabase "Before User Created" hook checks the same first, so the
--    person sees a plain message (/api/auth-hooks/before-user-created).
--  * Accounts the hub's own server creates (the AOEhub system account) are marked
--    with app_metadata aoe_created_by_server = true, which only the server can set,
--    and skip the age and terms checks. An account added by hand in the Supabase
--    dashboard needs user metadata {"age_attested_min": 18, "accepted_terms": true}.
--  * Only the confirmed minimum and the time are stored (profiles.age_attested_min,
--    age_attested_at): no birth date. Existing accounts keep their old 13+ value.
-- ============================================================================
insert into public.hub_settings (key, value) values ('minimum_signup_age', '18'::jsonb)
on conflict (key) do nothing;

create or replace function public.minimum_signup_age()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select private.int_setting('minimum_signup_age', 18, 18, 120);
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_age integer;
  v_min integer := private.int_setting('minimum_signup_age', 18, 18, 120);
  v_lang text;
begin
  -- The sign-up form records an age confirmation and terms acceptance as metadata.
  v_age := case when (new.raw_user_meta_data ->> 'age_attested_min') ~ '^[0-9]{1,3}$'
                then (new.raw_user_meta_data ->> 'age_attested_min')::integer end;
  if coalesce(new.raw_app_meta_data ->> 'aoe_created_by_server', '') <> 'true'
     and (v_age is null or v_age < v_min) then
    raise exception 'Accounts are only for people aged % or older.', v_min using errcode = '22023';
  end if;
  if coalesce(new.raw_app_meta_data ->> 'aoe_created_by_server', '') <> 'true'
     and (new.raw_user_meta_data ->> 'accepted_terms') is distinct from 'true' then
    raise exception 'You must accept the Terms of Use to create an account.' using errcode = '22023';
  end if;
  if v_age is not null and v_age < 13 then v_age := null; end if;

  insert into public.profiles (id, name, age_attested_min, age_attested_at)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'name', split_part(new.email, '@', 1)),
          v_age, case when v_age is not null then now() end);

  -- One "I agree" box at sign-up covers the Terms and the Copyright and Takedown
  -- Policy (policy item 1). The CURRENT versions are recorded (never versions the
  -- browser sends), with the screen language when the form sends a valid one.
  if (new.raw_user_meta_data ->> 'accepted_terms') = 'true' then
    v_lang := new.raw_user_meta_data ->> 'ui_language';
    if v_lang is not null and (length(v_lang) > 35 or v_lang !~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$') then v_lang := null; end if;
    insert into public.consent_records (user_id, terms_version, copyright_version, method, ui_language)
    select new.id, t.v, c.v, 'signup', v_lang
      from (select private.current_policy_version('terms') as v) t,
           (select private.current_policy_version('copyright') as v) c
     where t.v is not null and c.v is not null;
  end if;
  return new;
end;
$$;

revoke execute on function public.minimum_signup_age() from public, anon, authenticated;
grant execute on function public.minimum_signup_age() to service_role;
revoke execute on function public.handle_new_user() from public, anon, authenticated;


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


-- ============================================================================
-- Erasure tombstones (policy item 10; Privacy 13 and 13.2: "If a backup is
-- restored, deletions must be applied again").
--  * Every erasure writes one tombstone: which table, the row's key (ids only, no
--    personal data) and when. Also written: an account closed by its member or the
--    Creator, an item moved to the trash, and a notice sender's details erased.
--    Re-opening an account or taking an item out of the trash removes its tombstone.
--  * Tombstones are kept erasure_tombstone_retention_days (365, never less: the
--    oldest backup is 1 year old), then the daily job deletes them.
--  * private.reapply_erasures(backup_time, dry_run) applies every tombstone written
--    after the backup again. A PERSON runs it in the SQL editor after a restore (see
--    RESTORE.md). It is not callable through the API and no job ever calls it.
-- ============================================================================
create table if not exists public.erasure_tombstones (
  id bigint generated always as identity primary key,
  action text not null check (action in ('deleted', 'account_closed', 'trashed', 'details_erased')),
  table_name text not null check (table_name ~ '^[a-z_]{1,63}$'),
  row_key jsonb not null,
  row_time timestamptz,
  erased_at timestamptz not null default now(),
  keep_until timestamptz not null
);
create unique index if not exists erasure_tombstones_one on public.erasure_tombstones (action, table_name, row_key);
create index if not exists erasure_tombstones_erased_idx on public.erasure_tombstones (erased_at);
alter table public.erasure_tombstones enable row level security;
revoke all on public.erasure_tombstones from public, anon, authenticated, service_role;

insert into public.hub_settings (key, value) values ('erasure_tombstone_retention_days', '365'::jsonb)
on conflict (key) do nothing;

create or replace function private.tombstones_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' and current_setting('app.tombstone_purge_ok', true) = 'on' then return old; end if;
  if tg_op = 'UPDATE' and current_setting('app.tombstone_write_ok', true) = 'on' then return new; end if;
  raise exception 'Erasure tombstones cannot be changed or deleted by hand.' using errcode = '42501';
end;
$$;
drop trigger if exists erasure_tombstones_guard on public.erasure_tombstones;
create trigger erasure_tombstones_guard before update or delete on public.erasure_tombstones
  for each row execute function private.tombstones_guard();

create or replace function private.write_tombstone(p_action text, p_table text, p_key jsonb, p_time timestamptz)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('app.tombstone_write_ok', 'on', true);
  insert into public.erasure_tombstones (action, table_name, row_key, row_time, keep_until)
  values (p_action, p_table, p_key, p_time,
          now() + make_interval(days => private.int_setting('erasure_tombstone_retention_days', 365, 365, 3650)))
  on conflict (action, table_name, row_key) do update
    set erased_at = now(), keep_until = excluded.keep_until, row_time = excluded.row_time;
  perform set_config('app.tombstone_write_ok', 'off', true);
end;
$$;

create or replace function private.drop_tombstone(p_action text, p_table text, p_key jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('app.tombstone_purge_ok', 'on', true);
  delete from public.erasure_tombstones where action = p_action and table_name = p_table and row_key = p_key;
  perform set_config('app.tombstone_purge_ok', 'off', true);
end;
$$;

-- AFTER DELETE on each erasable table. Arguments: the row's time column ('' for
-- none; used for tables whose ids are numbers, so a reused number is never hit),
-- then the key columns.
create or replace function private.tombstone_on_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row jsonb := to_jsonb(old);
  v_key jsonb := '{}'::jsonb;
  i integer;
begin
  for i in 1 .. tg_nargs - 1 loop
    v_key := v_key || jsonb_build_object(tg_argv[i], v_row -> tg_argv[i]);
  end loop;
  perform private.write_tombstone('deleted', tg_table_name, v_key,
    case when tg_argv[0] <> '' then (v_row ->> tg_argv[0])::timestamptz end);
  return null;
end;
$$;

do $$
declare
  t record;
begin
  for t in select * from (values
    ('profiles', '', 'id'), ('file_posts', '', 'id'), ('experience_posts', '', 'id'), ('comments', '', 'id'),
    ('consent_records', '', 'id'), ('copyright_strikes', '', 'id'), ('account_ban_hashes', '', 'id'),
    ('warnings', '', 'id'), ('restrictions', '', 'id'), ('reports', '', 'id'), ('appeals', '', 'id'),
    ('account_referrals', '', 'id'), ('item_notices', '', 'item_kind,item_id'),
    ('activity_log', 'created_at', 'id'), ('moderation_archive', 'archived_at', 'id'),
    ('counter_notices', '', 'id'), ('copyright_appeals', '', 'id'), ('content_states', '', 'target_type,target_id'),
    ('content_state_events', 'at', 'id'), ('notifier_misuse_records', '', 'id'), ('canadian_notice_records', '', 'id')
  ) as v(tbl, timecol, keycols) loop
    execute format('drop trigger if exists %I on public.%I', t.tbl || '_tombstone', t.tbl);
    execute format('create trigger %I after delete on public.%I for each row execute function private.tombstone_on_delete(%L, %s)',
      t.tbl || '_tombstone', t.tbl, t.timecol,
      (select string_agg(quote_literal(c), ', ') from unnest(string_to_array(t.keycols, ',')) c));
  end loop;
end $$;

-- An account closed (by its member or the Creator) or re-opened.
create or replace function private.tombstone_account_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.account_status = 'deleted' and old.account_status is distinct from 'deleted' then
    perform private.write_tombstone('account_closed', 'profiles', jsonb_build_object('id', new.id), new.account_status_changed_at);
  elsif old.account_status = 'deleted' and new.account_status is distinct from 'deleted' then
    perform private.drop_tombstone('account_closed', 'profiles', jsonb_build_object('id', new.id));
  end if;
  return null;
end;
$$;
drop trigger if exists profiles_tombstone_status on public.profiles;
create trigger profiles_tombstone_status after update of account_status on public.profiles
  for each row execute function private.tombstone_account_status();

-- An item moved to the trash, or taken out of it.
create or replace function private.tombstone_trash()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.deleted_at is not null and old.deleted_at is null then
    perform private.write_tombstone('trashed', tg_table_name, jsonb_build_object('id', new.id), new.deleted_at);
  elsif old.deleted_at is not null and new.deleted_at is null then
    perform private.drop_tombstone('trashed', tg_table_name, jsonb_build_object('id', new.id));
  end if;
  return null;
end;
$$;
drop trigger if exists file_posts_tombstone_trash on public.file_posts;
create trigger file_posts_tombstone_trash after update of deleted_at on public.file_posts
  for each row execute function private.tombstone_trash();
drop trigger if exists experience_posts_tombstone_trash on public.experience_posts;
create trigger experience_posts_tombstone_trash after update of deleted_at on public.experience_posts
  for each row execute function private.tombstone_trash();
drop trigger if exists comments_tombstone_trash on public.comments;
create trigger comments_tombstone_trash after update of deleted_at on public.comments
  for each row execute function private.tombstone_trash();

-- A notice sender's details erased (policy item 4).
create or replace function private.tombstone_sender_details()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.sender_details_erased_at is not null and old.sender_details_erased_at is null then
    perform private.write_tombstone('details_erased', 'takedown_notices', jsonb_build_object('id', new.id), new.sender_details_erased_at);
  end if;
  return null;
end;
$$;
drop trigger if exists takedown_notices_tombstone_details on public.takedown_notices;
create trigger takedown_notices_tombstone_details after update of sender_details_erased_at on public.takedown_notices
  for each row execute function private.tombstone_sender_details();

-- Server only (daily job): tombstones older than the oldest backup go.
create or replace function public.purge_erasure_tombstones()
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
  perform set_config('app.tombstone_purge_ok', 'on', true);
  delete from public.erasure_tombstones where keep_until < now();
  get diagnostics v_n = row_count;
  perform set_config('app.tombstone_purge_ok', 'off', true);
  return v_n;
end;
$$;

-- MANUAL, after a restore only (RESTORE.md). Saves the tombstones written after the
-- backup BEFORE the restore (it would overwrite them), as JSON to keep aside:
create or replace function private.export_erasure_tombstones(p_backup_taken_at timestamptz)
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('action', action, 'table_name', table_name, 'row_key', row_key,
           'row_time', row_time, 'erased_at', erased_at, 'keep_until', keep_until) order by id), '[]'::jsonb)
    from public.erasure_tombstones where erased_at >= p_backup_taken_at;
$$;

-- ...and puts them back into the restored database.
create or replace function private.import_erasure_tombstones(p_rows jsonb)
returns integer
language plpgsql
set search_path = public
as $$
declare
  v_n integer;
begin
  perform set_config('app.tombstone_write_ok', 'on', true);
  insert into public.erasure_tombstones (action, table_name, row_key, row_time, erased_at, keep_until)
  select r ->> 'action', r ->> 'table_name', r -> 'row_key', (r ->> 'row_time')::timestamptz,
         (r ->> 'erased_at')::timestamptz, (r ->> 'keep_until')::timestamptz
    from jsonb_array_elements(p_rows) r
  on conflict (action, table_name, row_key) do nothing;
  get diagnostics v_n = row_count;
  perform set_config('app.tombstone_write_ok', 'off', true);
  return v_n;
end;
$$;

-- Applies again, oldest first, every tombstone written at or after the backup time.
-- p_dry_run (default true) only counts what it would change.
create or replace function private.reapply_erasures(p_backup_taken_at timestamptz, p_dry_run boolean default true)
returns table (action text, table_name text, tombstones integer, rows_changed integer)
language plpgsql
set search_path = public
as $$
declare
  t record;
  v_where text;
  k text;
  v_n integer;
  v_time_col text;
begin
  if coalesce(auth.role(), '') in ('anon', 'authenticated', 'service_role') then
    raise exception 'Run this by hand in the SQL editor after a restore (RESTORE.md).' using errcode = '42501';
  end if;
  if p_backup_taken_at is null then raise exception 'Give the time the backup was taken.' using errcode = '22023'; end if;
  create temp table if not exists reapply_result (action text, table_name text, tombstones integer, rows_changed integer) on commit drop;
  truncate reapply_result;
  -- The same switches the purge jobs use, for this transaction only.
  perform set_config('app.purge_ok', 'on', true);
  perform set_config('app.consent_purge_ok', 'on', true);
  perform set_config('app.strike_purge_ok', 'on', true);
  perform set_config('app.takedown_purge_ok', 'on', true);
  perform set_config('app.moderation_purge_ok', 'on', true);
  perform set_config('app.notifier_purge_ok', 'on', true);
  perform set_config('app.canadian_purge_ok', 'on', true);
  for t in select * from public.erasure_tombstones e where e.erased_at >= p_backup_taken_at order by e.id loop
    v_where := '';
    for k in select jsonb_object_keys(t.row_key) loop
      v_where := v_where || format(' and %I::text = %L', k, t.row_key ->> k);
    end loop;
    v_where := substr(v_where, 6);
    v_time_col := case t.table_name when 'activity_log' then 'created_at' when 'moderation_archive' then 'archived_at'
                                    when 'content_state_events' then 'at' end;
    if v_time_col is not null then
      v_where := v_where || format(' and %I = %L::timestamptz', v_time_col, t.row_time);
    end if;
    v_n := 0;
    if t.action = 'deleted' and t.table_name = 'profiles' then
      if p_dry_run then select count(*) into v_n from auth.users where id = (t.row_key ->> 'id')::uuid;
      else delete from auth.users where id = (t.row_key ->> 'id')::uuid; get diagnostics v_n = row_count; end if;
    elsif t.action = 'deleted' then
      if p_dry_run then execute format('select count(*) from public.%I where %s', t.table_name, v_where) into v_n;
      else execute format('delete from public.%I where %s', t.table_name, v_where); get diagnostics v_n = row_count; end if;
    elsif t.action = 'account_closed' then
      if p_dry_run then
        select count(*) into v_n from public.profiles where id = (t.row_key ->> 'id')::uuid and account_status <> 'deleted';
      else
        update public.profiles set account_status = 'deleted', account_status_changed_at = coalesce(t.row_time, t.erased_at)
         where id = (t.row_key ->> 'id')::uuid and account_status <> 'deleted';
        get diagnostics v_n = row_count;
      end if;
    elsif t.action = 'trashed' then
      if p_dry_run then execute format('select count(*) from public.%I where %s and deleted_at is null', t.table_name, v_where) into v_n;
      else
        execute format('update public.%I set deleted_at = %L::timestamptz where %s and deleted_at is null',
          t.table_name, coalesce(t.row_time, t.erased_at), v_where);
        get diagnostics v_n = row_count;
      end if;
    elsif t.action = 'details_erased' then
      if p_dry_run then
        select count(*) into v_n from public.takedown_notices where id = (t.row_key ->> 'id')::uuid and sender_details_erased_at is null;
      else
        update public.takedown_notices
           set claimant_name = '[erased]', claimant_email = '[erased]', claimant_address = null, signature = '[erased]',
               sender_details_erased_at = coalesce(t.row_time, t.erased_at)
         where id = (t.row_key ->> 'id')::uuid and sender_details_erased_at is null;
        get diagnostics v_n = row_count;
        update public.reports set details = 'Formal copyright notice (sender details erased after the retention period).'
         where takedown_id = (t.row_key ->> 'id')::uuid;
        update public.takedown_notice_decisions set sender_appeal_token_hash = null where notice_id = (t.row_key ->> 'id')::uuid;
      end if;
    end if;
    update reapply_result r set tombstones = r.tombstones + 1, rows_changed = r.rows_changed + v_n
     where r.action = t.action and r.table_name = t.table_name;
    if not found then insert into reapply_result values (t.action, t.table_name, 1, v_n); end if;
  end loop;
  perform set_config('app.purge_ok', 'off', true);
  perform set_config('app.consent_purge_ok', 'off', true);
  perform set_config('app.strike_purge_ok', 'off', true);
  perform set_config('app.takedown_purge_ok', 'off', true);
  perform set_config('app.moderation_purge_ok', 'off', true);
  perform set_config('app.notifier_purge_ok', 'off', true);
  perform set_config('app.canadian_purge_ok', 'off', true);
  return query select * from reapply_result order by 1, 2;
end;
$$;

revoke execute on function private.tombstones_guard() from public, anon, authenticated;
revoke execute on function private.write_tombstone(text, text, jsonb, timestamptz) from public, anon, authenticated;
revoke execute on function private.drop_tombstone(text, text, jsonb) from public, anon, authenticated;
revoke execute on function private.tombstone_on_delete() from public, anon, authenticated;
revoke execute on function private.tombstone_account_status() from public, anon, authenticated;
revoke execute on function private.tombstone_trash() from public, anon, authenticated;
revoke execute on function private.tombstone_sender_details() from public, anon, authenticated;
revoke execute on function private.export_erasure_tombstones(timestamptz) from public, anon, authenticated, service_role;
revoke execute on function private.import_erasure_tombstones(jsonb) from public, anon, authenticated, service_role;
revoke execute on function private.reapply_erasures(timestamptz, boolean) from public, anon, authenticated, service_role;
revoke execute on function public.purge_erasure_tombstones() from public, anon, authenticated;
grant execute on function public.purge_erasure_tombstones() to service_role;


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



-- ============================================================================
-- Sign-up country list (migration 21). Default: 43 codes (31 EU, EEA and UK codes, plus CH, GG, JE, IM, GI, AX, GF, GP, MQ, RE, YT, MF from migration 24).
-- The live sign-up hook stays off until Carita says yes.
-- ============================================================================
insert into public.hub_settings (key, value) values ('signup_blocked_countries', '["AT","BE","BG","HR","CY","CZ","DK","EE","FI","FR","DE","GR","HU","IE","IT","LV","LT","LU","MT","NL","PL","PT","RO","SK","SI","ES","SE","IS","LI","NO","GB","CH","GG","JE","IM","GI","AX","GF","GP","MQ","RE","YT","MF"]'::jsonb)
on conflict (key) do nothing;

create or replace function public.signup_blocked_countries()
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select array_agg(code order by code)
      from (
        select distinct upper(btrim(x)) as code
        from (
          select jsonb_array_elements_text(value) as x
          from public.hub_settings
          where key = 'signup_blocked_countries'
            and jsonb_typeof(value) = 'array'
        ) elems
        where upper(btrim(x)) ~ '^[A-Z]{2}$'
      ) codes
    ),
    '{}'::text[]
  );
$$;

revoke execute on function public.signup_blocked_countries() from public, anon, authenticated;
grant execute on function public.signup_blocked_countries() to service_role;




-- ============================================================================
-- Appeal window in months, shown to signed-in members (migration 22).
-- ============================================================================
-- Appeal window in months, shown to members on copyright cases.
-- Reads the appeal_window_months setting (default 6, clamped to 6..24).
-- Safe to run more than once: create or replace only, no inserts or updates.
create or replace function public.copyright_appeal_window_months()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select private.int_setting('appeal_window_months', 6, 6, 24);
$$;
revoke execute on function public.copyright_appeal_window_months() from public, anon;
grant execute on function public.copyright_appeal_window_months() to authenticated;
-- Checks:
--   select public.copyright_appeal_window_months();
--   select has_function_privilege('authenticated', 'public.copyright_appeal_window_months()', 'execute');



-- ============================================================================
-- Private helpers (AOE-INF-08). Functions in the private schema are callable by
-- the server only, except the few that row-level-security policies use (a policy
-- runs as the visitor, so the visitor needs EXECUTE on them). The private schema
-- is not exposed by the API either; this is a second lock.
-- A NEW private helper used in a policy must be added to the grant list below.
-- Keep this block at the very end of the file.
-- ============================================================================
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on all functions in schema private to service_role;
-- Run by a person after a restore only (policy item 10, RESTORE.md); never by the server.
revoke execute on function private.reapply_erasures(timestamptz, boolean) from service_role;
revoke execute on function private.export_erasure_tombstones(timestamptz) from service_role;
revoke execute on function private.import_erasure_tombstones(jsonb) from service_role;
grant execute on function private.author_is_active(uuid) to anon, authenticated;
grant execute on function private.can_participate(uuid) to anon, authenticated;
grant execute on function private.creator_unlocked(boolean) to anon, authenticated;
grant execute on function private.is_reviewer(uuid) to anon, authenticated;
grant execute on function private.report_kind(text) to anon, authenticated;
grant execute on function private.reviewer_can(uuid, text, text) to anon, authenticated;


-- ============================================================================
-- Sign-up age screen: birth month and year, minimum age 13 (supabase/migrations/20261206_26_signup_birth_month_year.sql).
-- ============================================================================
update public.hub_settings set value = '13'::jsonb where key = 'minimum_signup_age' and value = '18'::jsonb;
insert into public.hub_settings (key, value) values ('minimum_signup_age', '13'::jsonb)
on conflict (key) do nothing;

create or replace function public.minimum_signup_age()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select private.int_setting('minimum_signup_age', 13, 13, 120);
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_age integer;
  v_min integer := private.int_setting('minimum_signup_age', 13, 13, 120);
  v_lang text;
  v_server boolean := coalesce(new.raw_app_meta_data ->> 'aoe_created_by_server', '') = 'true';
  v_m integer;
  v_y integer;
  v_now integer := extract(year from now() at time zone 'utc')::integer * 12 + extract(month from now() at time zone 'utc')::integer;
begin
  if not v_server then
    -- The sign-up form records a birth month and year, and terms acceptance, as metadata.
    v_m := case when (new.raw_user_meta_data ->> 'birth_month') ~ '^[0-9]{1,2}$' then (new.raw_user_meta_data ->> 'birth_month')::integer end;
    v_y := case when (new.raw_user_meta_data ->> 'birth_year') ~ '^[0-9]{4}$' then (new.raw_user_meta_data ->> 'birth_year')::integer end;
    if v_m is null or v_y is null or v_m < 1 or v_m > 12
       or v_y * 12 + v_m > v_now                       -- a future date
       or v_y < extract(year from now() at time zone 'utc')::integer - 120
       or v_now < (v_y + v_min) * 12 + v_m then         -- not yet at the minimum age
      raise exception 'Sorry, we can''t create an account for you right now.' using errcode = '22023';
    end if;
    if (new.raw_user_meta_data ->> 'accepted_terms') is distinct from 'true' then
      raise exception 'You must accept the Terms of Use to create an account.' using errcode = '22023';
    end if;
    v_age := v_min;
  end if;

  -- Birth month and year were only needed for the check above. Drop them so they
  -- are not kept in sign-up metadata, the access token, or later account updates.
  -- Safe here: this trigger is AFTER INSERT, so the update does not run it again.
  if new.raw_user_meta_data ? 'birth_month' or new.raw_user_meta_data ? 'birth_year' then
    update auth.users
       set raw_user_meta_data = raw_user_meta_data - 'birth_month' - 'birth_year'
     where id = new.id;
    new.raw_user_meta_data := new.raw_user_meta_data - 'birth_month' - 'birth_year';
  end if;

  insert into public.profiles (id, name, age_attested_min, age_attested_at)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'name', split_part(new.email, '@', 1)),
          v_age, case when v_age is not null then now() end);

  -- One "I agree" box at sign-up covers the Terms and the Copyright and Takedown
  -- Policy (policy item 1). The CURRENT versions are recorded (never versions the
  -- browser sends), with the screen language when the form sends a valid one.
  if (new.raw_user_meta_data ->> 'accepted_terms') = 'true' then
    v_lang := new.raw_user_meta_data ->> 'ui_language';
    if v_lang is not null and (length(v_lang) > 35 or v_lang !~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$') then v_lang := null; end if;
    insert into public.consent_records (user_id, terms_version, copyright_version, method, ui_language)
    select new.id, t.v, c.v, 'signup', v_lang
      from (select private.current_policy_version('terms') as v) t,
           (select private.current_policy_version('copyright') as v) c
     where t.v is not null and c.v is not null;
  end if;
  return new;
end;
$$;

revoke execute on function public.minimum_signup_age() from public, anon, authenticated;
grant execute on function public.minimum_signup_age() to service_role;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- ============================================================================
-- Migration 20261206_27: policy version 1.0 (not applied; mirrors supabase/migrations/20261206_27_policy_version_1_0.sql)
-- ============================================================================
-- Policy version 1.0 (Leo's final Terms of Use, Privacy Policy and Copyright and Takedown
-- Policy, effective December 6, 2026). Adds the '1.0' rows to terms_versions.
-- NOT APPLIED to any database. Needs Carita's yes. Ship it TOGETHER with migration 26 and
-- the code of this branch: the app shows version 1.0 and the sign-up records "the newest
-- version", so the rows and the pages must go live at the same time.
-- Safe to run more than once (an existing row is left as it is).
--  * material = true for the Terms and the Copyright Policy: every existing member is asked
--    to read and tick again (the "review and agree" page) before using the hub. The Privacy
--    Policy needs no agreement, so its row is only a record of the version.
--  * published_at is the moment this runs (clock_timestamp(), so it is newer than draft-1 even when
--    everything runs in one transaction), so anyone who agreed to an older version
--    (draft-1) is asked again, and anyone who signs up afterwards is recorded as 1.0.
--  * Must match POLICY_VERSION in src/lib/policies/version.ts and "version" in content/policies/*.md.
insert into public.terms_versions (kind, version, scope, summary, material, published_at) values
  ('terms',     '1.0', 'hub', 'Terms of Use, version 1.0, effective December 6, 2026', true, clock_timestamp()),
  ('copyright', '1.0', 'hub', 'Copyright and Takedown Policy, version 1.0, effective December 6, 2026', true, clock_timestamp()),
  ('privacy',   '1.0', 'hub', 'Privacy Policy, version 1.0, effective December 6, 2026', false, clock_timestamp())
on conflict (kind, version) do nothing;

-- ============================================================================
-- Migration 20261206_28: moderation reasons say Terms of Use (not applied; mirrors supabase/migrations/20261206_28_moderation_reasons_terms_of_use.sql)
-- ============================================================================
-- The Terms are now called "Terms of Use". Renames the reason labels (and the note) in
-- public.moderation_reasons that still say "Terms and Conditions".
-- NOT APPLIED to any database. Needs Carita's yes. Goes live AFTER migration 27, together
-- with the code of this branch (the app's own reason names are in src/lib/i18n/*.json).
-- Safe to run more than once: only rows that still contain the old text are changed.
-- (moderation_reasons has only label and note, both English; the Chinese names live in the app's i18n files.)
update public.moderation_reasons
   set label = replace(label, 'Terms and Conditions', 'Terms of Use'),
       note = replace(note, 'Terms and Conditions', 'Terms of Use')
 where label like '%Terms and Conditions%' or note like '%Terms and Conditions%';

-- ============================================================================
-- Migration 20261210_29: sign-up email block list (not applied; mirrors supabase/migrations/20261210_29_signup_blocked_emails.sql)
-- ============================================================================
-- NOT APPLIED to any database. Needs Carita's yes. Goes live together with the code of this branch.
-- Same default privileges as earlier policy migrations: new functions stay server-only.
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public grant execute on functions to service_role;

-- Matching (BL-23): an address is compared by a MATCH KEY, not letter for letter. The key is made by
-- public.normalize_email_for_block, the ONE place that lowercases (the app's JS twin in
-- src/lib/blocked-emails.ts only mirrors it for tests and hints; a test checks the constants below
-- are the same). Steps: Unicode NFKC, trim Unicode spaces, lowercase, fold look-alike Cyrillic and
-- Greek letters to Latin, then split at the last @: the domain loses a trailing dot and
-- googlemail.com becomes gmail.com; the local part loses everything from the first + (if something
-- is left before it); for gmail.com the dots of the local part are removed too. The Creator's
-- entry keeps the address exactly as typed (trimmed) for display in `email`.
create or replace function public.normalize_email_for_block(p_email text)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  s text;
  at_pos integer;
  loc text;
  dom text;
  plus_pos integer;
begin
  if p_email is null then return null; end if;
  s := normalize(p_email, NFKC);
  s := regexp_replace(s, '^[\t\n\v\f\r \u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]+|[\t\n\v\f\r \u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '', 'g');
  s := lower(s);
  s := translate(s, 'асеорхуіјѕһԁԛԝοναιρυκ', 'aceopxyijshdqwovaipuk');
  if position('@' in s) = 0 then return s; end if;
  at_pos := length(s) - position('@' in reverse(s)) + 1;
  loc := left(s, at_pos - 1);
  dom := regexp_replace(substr(s, at_pos + 1), '\.+$', '');
  if dom = 'googlemail.com' then dom := 'gmail.com'; end if;
  plus_pos := position('+' in loc);
  if plus_pos > 1 then loc := left(loc, plus_pos - 1); end if;
  if dom = 'gmail.com' and replace(loc, '.', '') <> '' then loc := replace(loc, '.', ''); end if;
  return loc || '@' || dom;
end;
$$;
revoke execute on function public.normalize_email_for_block(text) from public, anon, authenticated;
grant execute on function public.normalize_email_for_block(text) to service_role;

create table if not exists public.blocked_emails (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  normalized_email text not null unique,
  note text,
  added_at timestamptz not null default now(),
  added_by uuid references auth.users (id) on delete set null,
  constraint blocked_emails_email_trimmed check (email <> '' and email = regexp_replace(email, '^[\t\n\v\f\r \u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]+|[\t\n\v\f\r \u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '', 'g')),
  constraint blocked_emails_normalized_not_empty check (normalized_email <> ''),
  constraint blocked_emails_note_length check (note is null or char_length(note) <= 1000)
);

-- Sets both forms before the row is checked: `email` trimmed (display), `normalized_email` the match key.
-- A client cannot choose normalized_email: it is always overwritten here. SECURITY DEFINER because
-- the Creator's session may not call the normalizer directly.
create or replace function public.set_blocked_email_keys()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.email := regexp_replace(new.email, '^[\t\n\v\f\r \u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]+|[\t\n\v\f\r \u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '', 'g');
  new.normalized_email := public.normalize_email_for_block(new.email);
  return new;
end;
$$;
revoke execute on function public.set_blocked_email_keys() from public, anon, authenticated;
drop trigger if exists set_blocked_email_keys on public.blocked_emails;
create trigger set_blocked_email_keys
  before insert on public.blocked_emails
  for each row execute function public.set_blocked_email_keys();

alter table public.blocked_emails enable row level security;
revoke all on public.blocked_emails from anon, authenticated;
grant select, insert, delete on public.blocked_emails to authenticated;
grant all on public.blocked_emails to service_role;

drop policy if exists "only the Creator reads the email block list" on public.blocked_emails;
create policy "only the Creator reads the email block list" on public.blocked_emails
  for select to authenticated using (private.creator_unlocked(false));
drop policy if exists "only the Creator adds to the email block list" on public.blocked_emails;
create policy "only the Creator adds to the email block list" on public.blocked_emails
  for insert to authenticated with check (private.creator_unlocked(false) and added_by = auth.uid());
drop policy if exists "only the Creator removes from the email block list" on public.blocked_emails;
create policy "only the Creator removes from the email block list" on public.blocked_emails
  for delete to authenticated using (private.creator_unlocked(false));

-- Server-only yes/no for the Before-User-Created hook (matches by the match key).
create or replace function public.is_email_blocked(p_email text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.blocked_emails b where b.normalized_email = public.normalize_email_for_block(p_email));
$$;
revoke execute on function public.is_email_blocked(text) from public, anon, authenticated;
grant execute on function public.is_email_blocked(text) to service_role;

-- The unbypassable checks: every new row in auth.users, however it was made, and every change of
-- a member's email (BL-25). GoTrue keeps a requested new address in auth.users.email_change until
-- the member confirms it, then moves it to auth.users.email, so both columns are watched.
create or replace function public.refuse_blocked_signup_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email is not null and new.email <> ''
     and exists (select 1 from public.blocked_emails b where b.normalized_email = public.normalize_email_for_block(new.email)) then
    raise exception 'email_blocked' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke execute on function public.refuse_blocked_signup_email() from public, anon, authenticated;

drop trigger if exists refuse_blocked_signup_email on auth.users;
create trigger refuse_blocked_signup_email
  before insert on auth.users
  for each row execute function public.refuse_blocked_signup_email();

create or replace function public.refuse_blocked_email_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email is distinct from old.email and new.email is not null and new.email <> ''
     and exists (select 1 from public.blocked_emails b where b.normalized_email = public.normalize_email_for_block(new.email)) then
    raise exception 'email_blocked' using errcode = '22023';
  end if;
  if new.email_change is distinct from old.email_change and new.email_change is not null and new.email_change <> ''
     and exists (select 1 from public.blocked_emails b where b.normalized_email = public.normalize_email_for_block(new.email_change)) then
    raise exception 'email_blocked' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke execute on function public.refuse_blocked_email_change() from public, anon, authenticated;

drop trigger if exists refuse_blocked_email_change on auth.users;
create trigger refuse_blocked_email_change
  before update of email, email_change on auth.users
  for each row execute function public.refuse_blocked_email_change();

-- Removal record (PIPEDA Principle 4.5 retention; Leo 10 Dec 2026): blocking an email is a decision that affects
-- the person, so if the Creator removes it within a year the block ends, but a copy of the removed
-- entry is kept for ONE YEAR as a record, not as a block. The sign-up trigger, is_email_blocked,
-- the pre-check and the Before-User-Created hook never read this table.
create table if not exists public.blocked_emails_removed (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  note text,
  added_at timestamptz,
  added_by uuid,
  removed_at timestamptz not null default now(),
  removed_by uuid
);
create index if not exists blocked_emails_removed_removed_at_idx on public.blocked_emails_removed (removed_at);

alter table public.blocked_emails_removed enable row level security;
revoke all on public.blocked_emails_removed from anon, authenticated;
grant select on public.blocked_emails_removed to authenticated;
grant select, delete on public.blocked_emails_removed to service_role;

drop policy if exists "only the Creator reads the block-list removal record" on public.blocked_emails_removed;
create policy "only the Creator reads the block-list removal record" on public.blocked_emails_removed
  for select to authenticated using (private.creator_unlocked(false));

-- Copies a removed entry. SECURITY DEFINER so it can write a table no client may insert into.
-- removed_by is the signed-in person who deleted the row (null when deleted by an admin or the server).
create or replace function public.record_blocked_email_removal()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.blocked_emails_removed (email, note, added_at, added_by, removed_at, removed_by)
  values (old.email, old.note, old.added_at, old.added_by, now(), auth.uid());
  return old;
end;
$$;
revoke execute on function public.record_blocked_email_removal() from public, anon, authenticated;

drop trigger if exists record_blocked_email_removal on public.blocked_emails;
create trigger record_blocked_email_removal
  after delete on public.blocked_emails
  for each row execute function public.record_blocked_email_removal();

-- Cleanup: rows older than 1 year are deleted. Server-only. It is run once a day by the hub's own
-- scheduled job: .github/workflows/scheduled-jobs.yml calls POST /api/cron/purge-blocked-email-records
-- (Authorization: Bearer CRON_SECRET), which calls this function. The repo does not use pg_cron, so
-- nothing is scheduled inside the database. Privacy section 10 is only true once that job is running
-- (the repository secrets SITE_URL and CRON_SECRET must be set).
create or replace function public.purge_blocked_emails_removed()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  delete from public.blocked_emails_removed where removed_at < now() - interval '1 year';
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke execute on function public.purge_blocked_emails_removed() from public, anon, authenticated;
grant execute on function public.purge_blocked_emails_removed() to service_role;

-- Removal-record checks (test project only):
--   delete from public.blocked_emails where email = 'bad@example.com';
--   select email, removed_at, removed_by from public.blocked_emails_removed;   -- one row
--   insert into auth.users (id, email) values (gen_random_uuid(), 'bad@example.com');  -- now works

-- Checks (run as an admin in a test project, never live without Carita's yes):
--   select public.normalize_email_for_block(e) from (values ('  B.Ad+x@GoogleMail.com '), ('ｂａｄ@example.com'), ('bаd@example.com')) v(e);
--       -- bad@gmail.com, bad@example.com, bad@example.com  (the last one has a Cyrillic а)
--   insert into public.blocked_emails (email, note) values ('Bad@Example.com', 'test');   -- stored as typed; key bad@example.com
--   insert into public.blocked_emails (email) values (' bad+2@example.com ');            -- must fail: unique (same key)
--   insert into auth.users (id, email) values (gen_random_uuid(), E'\tBAD@Example.com ');  -- must fail: email_blocked
--   update auth.users set email = 'bad@example.com' where id = '<a test member>';        -- must fail: email_blocked
--   update auth.users set email_change = 'b.ad@example.com' where id = '<a test member>';  -- must fail: email_blocked
--   -- As a normal signed-in member: select * from public.blocked_emails;  -- returns no rows

-- ============================================================================
-- Migration 20261211_30: weekly best-posts email (not applied; mirrors supabase/migrations/20261211_30_weekly_digest.sql)
-- ============================================================================
-- NOT APPLIED to any database. Needs Carita's yes. Goes live together with the code of this branch.
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public grant execute on functions to service_role;

-- OFF by default (owner decision, 11 Dec 2026, 3:23 PM: unticked opt-in): existing members get false when the column
-- is added, and only members who tick the box (or switch it on in Settings) are emailed.
alter table public.profiles add column if not exists digest_opt_in boolean not null default false;
-- If an earlier copy of this file already added the column with default true, set it back to false.
alter table public.profiles alter column digest_opt_in set default false;
alter table public.profiles add column if not exists digest_opt_in_at timestamptz;
alter table public.profiles add column if not exists digest_countries text[] not null default '{}';
alter table public.profiles add column if not exists digest_notice_seen_at timestamptz;
alter table public.profiles add column if not exists digest_parent_off boolean not null default false;
alter table public.profiles add column if not exists digest_parent_off_at timestamptz;
alter table public.profiles add column if not exists digest_last_sent_at timestamptz;
alter table public.profiles add column if not exists digest_claimed_at timestamptz;
-- DG-2: a parent or guardian "off" from the email link is NOT permanent. The member can switch the weekly
-- email back on in Settings, which clears digest_parent_off. Remove the old constraint in case it was added.
alter table public.profiles drop constraint if exists profiles_digest_parent_off_check;

-- The countries chosen for this email (multi-select): two-letter codes from the hub's list, at most 30, no repeats.
alter table public.profiles drop constraint if exists profiles_digest_countries_check;
alter table public.profiles add constraint profiles_digest_countries_check
  check (cardinality(digest_countries) <= 30 and array_to_string(digest_countries, ',') ~ '^([A-Z]{2}(,[A-Z]{2})*)?$');

-- Sign-up never opts anyone in: the box is asked later, after the country picker. Replaces migration 26's
-- version of the function: the ONLY change is the digest lines marked "migration 30".
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_age integer;
  v_min integer := private.int_setting('minimum_signup_age', 13, 13, 120);
  v_lang text;
  v_digest boolean;
  v_server boolean := coalesce(new.raw_app_meta_data ->> 'aoe_created_by_server', '') = 'true';
  v_m integer;
  v_y integer;
  v_now integer := extract(year from now() at time zone 'utc')::integer * 12 + extract(month from now() at time zone 'utc')::integer;
begin
  if not v_server then
    -- The sign-up form records a birth month and year, and terms acceptance, as metadata.
    v_m := case when (new.raw_user_meta_data ->> 'birth_month') ~ '^[0-9]{1,2}$' then (new.raw_user_meta_data ->> 'birth_month')::integer end;
    v_y := case when (new.raw_user_meta_data ->> 'birth_year') ~ '^[0-9]{4}$' then (new.raw_user_meta_data ->> 'birth_year')::integer end;
    if v_m is null or v_y is null or v_m < 1 or v_m > 12
       or v_y * 12 + v_m > v_now                       -- a future date
       or v_y < extract(year from now() at time zone 'utc')::integer - 120
       or v_now < (v_y + v_min) * 12 + v_m then         -- not yet at the minimum age
      raise exception 'Sorry, we can''t create an account for you right now.' using errcode = '22023';
    end if;
    if (new.raw_user_meta_data ->> 'accepted_terms') is distinct from 'true' then
      raise exception 'You must accept the Terms of Use to create an account.' using errcode = '22023';
    end if;
    v_age := v_min;
  end if;

  -- Weekly best-posts email (migration 30). Owner decision (11 Dec 2026, 3:23 PM): UNTICKED opt-in, so every new
  -- account starts OFF, whatever the sign-up metadata says. The member opts in after the country picker on first
  -- sign-in (onboarding) or in Settings. Countries are chosen there too (never the IP address).
  v_digest := false;

  -- Birth month and year were only needed for the check above. Drop them so they
  -- are not kept in sign-up metadata, the access token, or later account updates.
  -- Safe here: this trigger is AFTER INSERT, so the update does not run it again.
  -- DG-7: the weekly email answers are removed from sign-up metadata too, once they are saved below.
  if new.raw_user_meta_data ? 'birth_month' or new.raw_user_meta_data ? 'birth_year'
     or new.raw_user_meta_data ? 'digest_opt_in' then
    update auth.users
       set raw_user_meta_data = raw_user_meta_data - 'birth_month' - 'birth_year' - 'digest_opt_in'
     where id = new.id;
    new.raw_user_meta_data := new.raw_user_meta_data - 'birth_month' - 'birth_year' - 'digest_opt_in';
  end if;

  insert into public.profiles (id, name, age_attested_min, age_attested_at, digest_opt_in, digest_opt_in_at, digest_notice_seen_at)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'name', split_part(new.email, '@', 1)),
          v_age, case when v_age is not null then now() end,
          v_digest, case when v_digest then now() end, case when not v_server then now() end);

  -- One "I agree" box at sign-up covers the Terms and the Copyright and Takedown
  -- Policy (policy item 1). The CURRENT versions are recorded (never versions the
  -- browser sends), with the screen language when the form sends a valid one.
  if (new.raw_user_meta_data ->> 'accepted_terms') = 'true' then
    v_lang := new.raw_user_meta_data ->> 'ui_language';
    if v_lang is not null and (length(v_lang) > 35 or v_lang !~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$') then v_lang := null; end if;
    insert into public.consent_records (user_id, terms_version, copyright_version, method, ui_language)
    select new.id, t.v, c.v, 'signup', v_lang
      from (select private.current_policy_version('terms') as v) t,
           (select private.current_policy_version('copyright') as v) c
     where t.v is not null and c.v is not null;
  end if;
  return new;
end;
$$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- The member's own choice (Settings and the policy-update page), written by the hub's server only.
-- Switching ON clears a parent or guardian "off" (DG-2: it is not permanent). Switching OFF here is the
-- member's own choice, so it also clears the "switched off by the email link" mark.
create or replace function public.set_digest_prefs(p_user uuid, p_opt_in boolean, p_countries text[], p_notice_seen boolean default false)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_countries text[];
begin
  select coalesce(array_agg(distinct c order by c), '{}') into v_countries
    from unnest(coalesce(p_countries, '{}')) c where c ~ '^[A-Z]{2}$';
  update public.profiles
     set digest_opt_in = p_opt_in,
         digest_opt_in_at = case when p_opt_in and not digest_opt_in then now() when p_opt_in then digest_opt_in_at else null end,
         digest_countries = v_countries,
         digest_parent_off = case when p_opt_in then false else digest_parent_off end,
         digest_parent_off_at = case when p_opt_in then null else digest_parent_off_at end,
         digest_notice_seen_at = case when p_notice_seen then coalesce(digest_notice_seen_at, now()) else digest_notice_seen_at end
   where id = p_user and account_status = 'active';
end;
$$;

-- Switch the weekly email off from a signed link: the member's own unsubscribe (p_parent = false) or a
-- parent or guardian's (p_parent = true: digest_parent_off and its time are kept so Settings can show
-- "Switched off by the email link on <date>"). Not permanent: the member can switch it back on. Returns whether the account exists.
create or replace function public.digest_turn_off(p_user uuid, p_parent boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer;
begin
  update public.profiles
     set digest_opt_in = false, digest_opt_in_at = null,
         digest_parent_off = case when p_parent then true else digest_parent_off and not digest_opt_in end,
         digest_parent_off_at = case when p_parent and digest_opt_in then now() when p_parent then coalesce(digest_parent_off_at, now()) else digest_parent_off_at end
   where id = p_user;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

-- Members due an email now: opted in, not switched off by a parent, active, confirmed email, and not emailed in
-- the last p_min_days days. The country is returned to the hub's server for matching; it is never sent anywhere else.
drop function if exists public.digest_due_members(integer, uuid[], integer);
create or replace function public.digest_due_members(p_limit integer, p_exclude uuid[] default '{}', p_min_days integer default 6)
returns table (user_id uuid, email text, language text, countries text[], opt_in boolean, parent_off boolean)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, u.email::text, p.language, p.digest_countries, p.digest_opt_in, p.digest_parent_off
    from public.profiles p
    join auth.users u on u.id = p.id
   where p.digest_opt_in and not p.digest_parent_off and p.account_status = 'active'
     and p.digest_notice_seen_at is not null   -- existing members: only after they saw the notice on /policies-update
     and u.email is not null and u.email_confirmed_at is not null
     and (p.digest_last_sent_at is null or p.digest_last_sent_at < now() - make_interval(days => greatest(p_min_days, 1)))
     and not (p.id = any (coalesce(p_exclude, '{}')))
   order by p.id
   limit greatest(least(p_limit, 1000), 0);
$$;

-- DG-4: claim a member for this week's email BEFORE sending, so two runs at the same time cannot both email
-- them. One UPDATE ... WHERE is atomic (the second run waits for the row and then sees the fresh claim).
-- A claim lasts 1 hour: if a run dies in the middle, the member can be tried again after that.
create or replace function public.digest_claim(p_user uuid, p_min_days integer default 6)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer;
begin
  update public.profiles p
     set digest_claimed_at = now()
   where p.id = p_user and p.digest_opt_in and not p.digest_parent_off and p.account_status = 'active'
     and p.digest_notice_seen_at is not null
     and (p.digest_last_sent_at is null or p.digest_last_sent_at < now() - make_interval(days => greatest(p_min_days, 1)))
     and (p.digest_claimed_at is null or p.digest_claimed_at < now() - interval '1 hour');
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

-- Record that a member was handled this week (emailed, or nothing to send, or a rejected address) and release the claim.
create or replace function public.digest_mark_sent(p_user uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer;
begin
  update public.profiles set digest_last_sent_at = now(), digest_claimed_at = null where id = p_user;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

-- Give a claimed member back without marking them (a send that failed for a temporary reason: try again next run).
create or replace function public.digest_release(p_user uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.profiles set digest_claimed_at = null where id = p_user;
$$;

drop function if exists public.set_digest_prefs(uuid, boolean, text);
revoke execute on function public.set_digest_prefs(uuid, boolean, text[], boolean) from public, anon, authenticated;
revoke execute on function public.digest_turn_off(uuid, boolean) from public, anon, authenticated;
revoke execute on function public.digest_due_members(integer, uuid[], integer) from public, anon, authenticated;
revoke execute on function public.digest_mark_sent(uuid) from public, anon, authenticated;
revoke execute on function public.digest_claim(uuid, integer) from public, anon, authenticated;
revoke execute on function public.digest_release(uuid) from public, anon, authenticated;
grant execute on function public.set_digest_prefs(uuid, boolean, text[], boolean) to service_role;
grant execute on function public.digest_turn_off(uuid, boolean) to service_role;
grant execute on function public.digest_due_members(integer, uuid[], integer) to service_role;
grant execute on function public.digest_mark_sent(uuid) to service_role;
grant execute on function public.digest_claim(uuid, integer) to service_role;
grant execute on function public.digest_release(uuid) to service_role;

-- Column privacy: nothing to add. Since migration 02 members and visitors can read only the listed
-- public profile columns and update only the listed ones, so the new columns are private and can be
-- changed only through the functions above (service role). The owner still sees their own through my_profile().


-- ============================================================================
-- Migration 33: Watchers see reports about accounts
-- ============================================================================

-- Watchers can see reports about accounts (owner's choice, Dec 14 2026).
--
-- Reports about an account (target_type 'user') were readable only by the Creator.
-- The reports policy already reads private.reviewer_can(auth.uid(), report_kind(target_type), 'view'),
-- so adding the two permission rows is enough: a Watcher (after two-step sign-in, like every
-- reviewer action) can now read account reports and dismiss them. Deacons are unchanged.
-- Suspending was already allowed for Watchers; lifting is migration 36.
-- Safe to run twice.

insert into public.reviewer_permissions (role, kind, action) values
  ('watcher', 'user', 'view'),
  ('watcher', 'user', 'dismiss')
on conflict do nothing;


-- ============================================================================
-- Migration 34: Watchers handle copyright cases about files and posts
-- ============================================================================

-- Watchers can handle formal copyright cases about FILES and POSTS (owner's choice, Dec 14 2026).
--
-- Before: every takedown case action was Creator-only (private.require_creator_staff).
-- Now a Watcher may also, for a notice whose target is a file or an experience post:
--   see the case queue and the open copyright appeals (takedown_case_queue, list_copyright_appeals),
--   decide the notice (set_takedown_decision), tell the notice sender (record_notice_sender_told),
--   forward a counter-notice, report a court action, restore after a counter-notice, end a counter-notice,
--   and decide a copyright appeal.
-- Still Creator-only:
--   * cases about comments (and anything about accounts),
--   * any case that has an active copyright strike (giving and clearing strikes stays with the Creator,
--     so a restore or an overturned appeal that would clear a strike must be done by the Creator),
--   * strikes themselves, Canadian notices, baseless-notice / notifier-misuse records, blocked emails.
-- The server route checks the signed-in person with public.can_handle_takedown_cases() (Creator panel
-- unlocked, or a Watcher who finished two-step sign-in); the server-only functions then check the role again.
-- The function bodies below are the live ones (read Dec 14 2026) with only the role check changed.
-- Safe to run twice.

-- A Watcher who may act right now: holds the role and, while the hub setting require_2fa_staff is on,
-- finished two-step sign-in (same rule as private.reviewer_can).
create or replace function private.watcher_ready(p_user uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if p_user is null or not private.has_role(p_user, 'watcher') then return false; end if;
  if private.setting_true('require_2fa_staff') then
    return p_user = auth.uid() and private.is_aal2();
  end if;
  return true;
end;
$$;

-- For the server route: may the signed-in person handle takedown cases?
create or replace function public.can_handle_takedown_cases()
returns boolean
language sql
security definer
set search_path = public
as $$
  select auth.uid() is not null and (private.creator_unlocked(true) or private.watcher_ready(auth.uid()));
$$;
revoke execute on function public.can_handle_takedown_cases() from public, anon;
grant execute on function public.can_handle_takedown_cases() to authenticated;

-- The role check for case actions (called by the server-only functions with the staff id).
create or replace function private.require_takedown_staff(p_staff uuid, p_notice uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_type text;
begin
  if p_staff is not null and private.has_role(p_staff, 'creator') then return; end if;
  if p_staff is null or not private.has_role(p_staff, 'watcher') then
    raise exception 'Only the Creator can do this.' using errcode = '42501';
  end if;
  select target_type into v_type from public.takedown_notices where id = p_notice;
  if v_type is null or v_type not in ('file', 'experience-post') then
    raise exception 'Only the Creator can handle this case.' using errcode = '42501';
  end if;
  if exists (select 1 from public.copyright_strikes where notice_id = p_notice and cleared_at is null) then
    raise exception 'This case has a copyright strike, so only the Creator can handle it.' using errcode = '22023';
  end if;
end;
$$;
revoke execute on function private.require_takedown_staff(uuid, uuid) from public, anon, authenticated;
revoke execute on function private.watcher_ready(uuid) from public, anon;

create or replace function public.takedown_case_queue()
 RETURNS TABLE(notice_id uuid, notice_status text, notice_received_at timestamp with time zone, target_type text, target_id uuid, content_state text, state_changed_at timestamp with time zone, decided_at timestamp with time zone, sender_told_at timestamp with time zone, sender_appeal_ends_at timestamp with time zone, counter_notice_id uuid, counter_notice_status text, counter_notice_received_at timestamp with time zone, restore_earliest_at timestamp with time zone, restore_latest_at timestamp with time zone, sent_to_claimant_at timestamp with time zone, suit_reported_at timestamp with time zone, open_appeals integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_all boolean := private.creator_unlocked(true);
begin
  -- The Creator sees every case. A Watcher (after two-step sign-in) sees cases about files and posts.
  if auth.uid() is null or not (v_all or private.watcher_ready(auth.uid())) then
    raise exception 'Only the Creator or a Watcher can see takedown cases.' using errcode = '42501';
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
     where (v_all or n.target_type in ('file', 'experience-post'))
       and (n.status = 'open' or c.status in ('received', 'forwarded', 'suit_reported')
        or exists (select 1 from public.copyright_appeals a where a.notice_id = n.id and a.status = 'open'))
     order by coalesce(c.restore_latest_at, n.created_at);
end;
$function$;

create or replace function public.list_copyright_appeals()
 RETURNS TABLE(id uuid, appellant text, subject text, notice_id uuid, strike_id uuid, message text, created_at timestamp with time zone, window_ends_at timestamp with time zone, reply_due_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_all boolean := private.creator_unlocked(true);
begin
  -- The Creator sees every appeal. A Watcher sees appeals about notices on files and posts.
  if auth.uid() is null or not (v_all or private.watcher_ready(auth.uid())) then
    raise exception 'Only the Creator or a Watcher can see copyright appeals.' using errcode = '42501';
  end if;
  return query
    select a.id, a.appellant, a.subject, a.notice_id, a.strike_id, a.message, a.created_at, a.window_ends_at,
           (private.business_day_bounds(private.business_date_after(a.created_at,
              private.int_setting('sla_appeal_reply_business_days', 14, 1, 60)))).ends_at
      from public.copyright_appeals a
     where a.status = 'open'
       and (v_all or exists (select 1 from public.takedown_notices n0
                              where n0.id = a.notice_id and n0.target_type in ('file', 'experience-post')))
     order by a.created_at;
end;
$function$;

create or replace function public.set_takedown_decision(p_staff uuid, p_notice uuid, p_decision text, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_n public.takedown_notices%rowtype;
  v_old text;
  v_author uuid;
  v_kind text;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, p_notice);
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
$function$;

create or replace function public.record_notice_sender_told(p_staff uuid, p_notice uuid, p_token_hash text)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_end timestamptz := private.appeal_window_end(now());
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, p_notice);
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then raise exception 'Bad link hash.' using errcode = '22023'; end if;
  update public.takedown_notice_decisions
     set sender_told_at = now(), sender_appeal_token_hash = p_token_hash, sender_appeal_ends_at = v_end
   where notice_id = p_notice;
  if not found then raise exception 'Decide the notice first.' using errcode = '22023'; end if;
  return v_end;
end;
$function$;

create or replace function public.counter_notice_for_forwarding(p_staff uuid, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v jsonb;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select c0.notice_id from public.counter_notices c0 where c0.id = p_id));
  select to_jsonb(c) - 'handled_by' - 'reminded_unsent_at' - 'reminded_open_at' - 'reminded_last_call_at' - 'account_closed_at'
         || jsonb_build_object('claimant_email', n.claimant_email, 'claimant_name', n.claimant_name, 'infringing_url', n.infringing_url)
    into v
    from public.counter_notices c join public.takedown_notices n on n.id = c.notice_id
   where c.id = p_id and c.status in ('received', 'forwarded');
  if v is null then raise exception 'No counter-notice waiting to be forwarded.' using errcode = '22023'; end if;
  return v;
end;
$function$;

create or replace function public.mark_counter_notice_forwarded(p_staff uuid, p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_user uuid;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select c0.notice_id from public.counter_notices c0 where c0.id = p_id));
  update public.counter_notices set status = 'forwarded', sent_to_claimant_at = coalesce(sent_to_claimant_at, now()), handled_by = p_staff
   where id = p_id and status in ('received', 'forwarded') returning user_id into v_user;
  if v_user is null then raise exception 'No counter-notice waiting to be forwarded.' using errcode = '22023'; end if;
  insert into public.notifications (user_id, body, kind, data)
  values (v_user, 'Your counter-notice was sent on. The timer to put your item back is running.', 'counter-notice-forwarded',
          jsonb_build_object('counter_notice_id', p_id));
end;
$function$;

create or replace function public.report_counter_notice_suit(p_staff uuid, p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_user uuid;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select c0.notice_id from public.counter_notices c0 where c0.id = p_id));
  update public.counter_notices set status = 'suit_reported', suit_reported_at = now(), handled_by = p_staff
   where id = p_id and status in ('received', 'forwarded') and restored_at is null returning user_id into v_user;
  if v_user is null then raise exception 'This counter-notice is not waiting for its timer.' using errcode = '22023'; end if;
  insert into public.notifications (user_id, body, kind, data)
  values (v_user, 'The notice sender reported a court action, so your item stays hidden for now.', 'counter-notice-suit',
          jsonb_build_object('counter_notice_id', p_id));
  perform private.log_activity(p_staff, 'counter-notice-suit-reported', 'user', v_user, v_user, null, jsonb_build_object('counter_notice_id', p_id));
end;
$function$;

create or replace function public.restore_after_counter_notice(p_staff uuid, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c public.counter_notices%rowtype;
  v_cleared boolean;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select c0.notice_id from public.counter_notices c0 where c0.id = p_id));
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
$function$;

create or replace function public.end_counter_notice(p_staff uuid, p_id uuid, p_status text, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_user uuid;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select c0.notice_id from public.counter_notices c0 where c0.id = p_id));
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
$function$;

create or replace function public.decide_copyright_appeal(p_staff uuid, p_id uuid, p_outcome text, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  a public.copyright_appeals%rowtype;
  n public.takedown_notices%rowtype;
  v_state text;
  v_cleared boolean := false;
  v_restored boolean := false;
  v_removed boolean := false;
begin
  perform private.require_server();
  perform private.require_takedown_staff(p_staff, (select a0.notice_id from public.copyright_appeals a0 where a0.id = p_id));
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
$function$;



